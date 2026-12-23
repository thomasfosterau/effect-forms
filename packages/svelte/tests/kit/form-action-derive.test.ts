/**
 * `formAction` (the derived SvelteKit page action) — ported from the
 * applications' `form-action-derive.test.ts`, against the real
 * `@sveltejs/kit` `redirect()` / `fail()`.
 */
import { isRedirect, type RequestEvent } from "@sveltejs/kit";
import { Form, FormBuilder } from "@thomasfosterau/effect-forms";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Schema from "effect/Schema";
import { afterEach, assert, describe, expect, it, vi } from "vite-plus/test";
import { formAction, runFormAction } from "../../src/kit/FormAction.ts";
import { post, requestEvent, testFailure } from "./fixtures.ts";
import { captureLogs, expectRejectedLog } from "./log-capture.ts";

// A stand-in entity command schema: one trimmed, required field.
const Org = Schema.Struct({ name: Schema.Trim.check(Schema.isMinLength(1)) });
const form = Form.make(Org, { defaults: { name: "" } });

// formAction reads `request` and hands the whole event to the command.
const session = { signIn: async () => {} };
const event = (body: Record<string, string>) => requestEvent(post(body), { session });

afterEach(() => vi.restoreAllMocks());

describe("formAction (derived SvelteKit page action)", () => {
  it("redirects (throws) to the resource on a valid submission", async () => {
    const action = formAction(
      form,
      async () => "org-1",
      (id) => `/organisations/${id}`,
    );
    await expect(action(event({ name: "Acme" }))).rejects.toMatchObject({
      status: 303,
      location: "/organisations/org-1",
    });
  });

  it("hands the command the RequestEvent", async () => {
    let seen: unknown;
    const action = formAction(
      form,
      async (_input, { locals }) => {
        seen = locals.session;
        return "org-1";
      },
      (id) => `/organisations/${id}`,
    );
    await expect(action(event({ name: "Acme" }))).rejects.toMatchObject({ status: 303 });
    expect(seen).toBe(session);
  });

  it("returns fail({ form }) with field errors on invalid input", async () => {
    let ran = false;
    const action = formAction(
      form,
      async () => {
        ran = true;
        return "x";
      },
      (id: string) => `/${id}`,
    );
    const result = await action(event({ name: "  " }));
    expect(ran).toBe(false); // command never runs on invalid input
    expect(result).toMatchObject({
      status: 400,
      data: {
        form: {
          isValid: false,
          errors: { name: ["Expected a value with a length of at least 1"] },
        },
      },
    });
  });

  it("returns fail({ message }) when the command throws", async () => {
    const failure = testFailure("boom");
    const logs = captureLogs();
    const action = formAction(
      form,
      async () => {
        throw failure;
      },
      (id: string) => `/${id}`,
    );
    const result = await action(event({ name: "Acme" }));
    expect(result).toMatchObject({
      status: 500,
      data: { message: "Request could not be completed" },
    });
    expectRejectedLog(logs, failure);
  });
});

describe("a runtime of the application's own", () => {
  class Names extends Context.Service<Names, { readonly taken: string }>()("test/Names") {}
  const logged = vi.fn<() => void>();
  const app = ManagedRuntime.make(
    Layer.mergeAll(
      Layer.succeed(Names)({ taken: "Acme" }),
      Logger.layer([Logger.make(() => logged())]),
    ),
  );
  const checked = Form.fromBuilder(
    FormBuilder.empty
      .addField("name", Schema.NonEmptyString)
      .refineEffect(["name"], ({ name }) =>
        Effect.map(Names, ({ taken }) =>
          name === taken ? { path: ["name"], issue: "Taken" } : undefined,
        ),
      ),
  );
  const greet = ({ name }: { readonly name: string }) =>
    Effect.map(Names, ({ taken }) => `${name}-not-${taken}`);

  it("runs the refinements and the command, and disposes it whatever happens", async () => {
    const run = vi.fn<(event: RequestEvent) => typeof app>(() => app);
    const disposeAfterResponse = vi.fn<(event: RequestEvent) => void>();
    const action = formAction(checked, greet, (slug) => `/${slug}`, {
      runtime: { run, disposeAfterResponse },
    });
    expect(await action(event({ name: "Acme" }))).toMatchObject({
      status: 400,
      data: { form: { errors: { name: ["Taken"] } } },
    });
    await expect(action(event({ name: "Umbrella" }))).rejects.toMatchObject({
      location: "/Umbrella-not-Acme",
    });
    expect(run).toHaveBeenCalledTimes(2);
    expect(disposeAfterResponse).toHaveBeenCalledTimes(2);
  });

  it("logs an unrecognised failure with its loggers", async () => {
    const result = await runFormAction(
      checked,
      post({ name: "Umbrella" }),
      () => Effect.andThen(Names, Effect.fail("boom")),
      () => "/",
      { runtime: app },
    );
    expect(result).toMatchObject({ _tag: "Error", status: 500 });
    expect(logged).toHaveBeenCalledTimes(1);
  });
});

// SvelteKit 3's `redirect` refuses an external location unless it is passed
// `{ external }`; `formAction` passes none, so `locationFor` must answer a
// same-origin path. Outside a request there is no origin to compare
// against, so here every absolute URL counts as external.
describe("formAction: locationFor must return a same-origin path", () => {
  it("redirects to a same-origin path, query included", async () => {
    const action = formAction(
      form,
      async () => "org-1",
      (id) => `/organisations/${id}?tab=members`,
    );
    const thrown = await action(event({ name: "Acme" })).then(
      () => undefined,
      (cause: unknown) => cause,
    );
    expect(isRedirect(thrown)).toBe(true);
    expect(thrown).toMatchObject({ status: 303, location: "/organisations/org-1?tab=members" });
  });

  it.each([
    ["an absolute URL on another origin", "https://elsewhere.test/organisations/org-1"],
    ["a protocol-relative URL", "//elsewhere.test/organisations/org-1"],
  ])("throws an Error, not a redirect, for %s, after the command ran", async (_, location) => {
    let ran = false;
    const action = formAction(
      form,
      async () => {
        ran = true;
        return "org-1";
      },
      () => location,
    );
    const thrown = await action(event({ name: "Acme" })).then(
      () => undefined,
      (cause: unknown) => cause,
    );
    expect(ran).toBe(true);
    expect(isRedirect(thrown)).toBe(false);
    assert.instanceOf(thrown, Error);
    expect(thrown.message).toMatch(/redirect_external_not_allowed/);
  });

  it("leaves the location unchecked in runFormAction's framework-neutral result", async () => {
    const result = await runFormAction(
      form,
      post({ name: "Acme" }),
      async () => "org-1",
      () => "https://elsewhere.test/organisations/org-1",
    );
    expect(result).toEqual({
      _tag: "Redirect",
      status: 303,
      location: "https://elsewhere.test/organisations/org-1",
    });
  });
});
