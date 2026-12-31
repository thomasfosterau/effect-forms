/** `runFormAction`, driven with a fake command rather than an API client. */
import { Errors, FileField, Form, FormBuilder, State } from "@thomasfosterau/effect-forms";
import * as Array from "effect/Array";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import { afterEach, assert, describe, expect, it, vi } from "vite-plus/test";
import { CommandFailure } from "../../src/kit/index.ts";
import { runFormAction } from "../../src/kit/FormAction.ts";
import { redactSensitive } from "../../src/kit/Redact.ts";
import {
  ApiError,
  conflict409,
  ErrorResponse,
  JsonapiError,
  post,
  testFailure,
} from "./fixtures.ts";
import { captureLogs, expectErrorLog, expectRejectedLog } from "./log-capture.ts";

// A stand-in for an entity command schema: a single trimmed, required field.
const Org = Schema.Struct({ name: Schema.Trim.check(Schema.isMinLength(1)) });
const form = Form.make(Org, { defaults: { name: "" } });

// A stand-in for a client-id create command schema: an optional
// client-generated `id` alongside the trimmed required field.
const OrgWithClientId = Schema.Struct({
  id: Schema.optional(Schema.String),
  name: Schema.Trim.check(Schema.isMinLength(1)),
});
const formWithClientId = Form.make(OrgWithClientId, { defaults: { id: "", name: "" } });

afterEach(() => vi.restoreAllMocks());

describe("runFormAction", () => {
  it("redirects to the resource on a valid submission", async () => {
    const result = await runFormAction(
      form,
      post({ name: "Acme" }),
      async (input) => {
        expect(input).toEqual({ name: "Acme" });
        return "org-1";
      },
      (id) => `/organisations/${id}`,
    );
    expect(result).toEqual({ _tag: "Redirect", status: 303, location: "/organisations/org-1" });
  });

  it("hands the command the decoded submission", async () => {
    let seen: unknown;
    await runFormAction(
      form,
      post({ name: "  Acme  " }),
      async (input) => {
        seen = input;
        return "org-1";
      },
      (id: string) => `/${id}`,
    );
    // Trimmed by the schema, so the command never sees the stray spaces.
    expect(seen).toEqual({ name: "Acme" });
  });

  it("hands locationFor the command's output and the decoded input", async () => {
    const result = await runFormAction(
      form,
      post({ name: "Acme" }),
      async () => ({ slug: "acme" }),
      (out, input) => `/organisations/${out.slug}?name=${input.name}`,
    );
    expect(result).toMatchObject({ location: "/organisations/acme?name=Acme" });
  });

  it("returns a Failure carrying field errors on invalid input", async () => {
    const ran = { called: false };
    const result = await runFormAction(
      form,
      post({ name: "  " }),
      async () => {
        ran.called = true;
        return "x";
      },
      (id: string) => `/${id}`,
    );
    expect(ran.called).toBe(false); // the command never runs on invalid input
    expect(result).toMatchObject({ _tag: "Failure" });
    assert(Predicate.isTagged(result, "Failure"));
    expect(result.status).toBe(400);
    expect(result.state.errors.name).toEqual(["Expected a value with a length of at least 1"]);
  });

  it("maps a thrown command into an Error result that hides its message", async () => {
    const failure = testFailure('relation "organisation" violates constraint "org_name_key"');
    const logs = captureLogs();
    const result = await runFormAction(
      form,
      post({ name: "Acme" }),
      async () => {
        throw failure;
      },
      (id: string) => `/${id}`,
    );
    expect(result).toEqual({
      _tag: "Error",
      status: 500,
      message: "Request could not be completed",
    });
    expectRejectedLog(logs, failure);
  });

  it("exposes a thrown command's message under unrecognised: expose-message", async () => {
    const result = await runFormAction(
      form,
      post({ name: "Acme" }),
      async () => {
        throw testFailure("boom");
      },
      (id: string) => `/${id}`,
      { unrecognised: "expose-message" },
    );
    expect(result).toEqual({ _tag: "Error", status: 500, message: "boom" });
  });

  it("maps a non-Error rejection into an Error result with the default message", async () => {
    const logs = captureLogs();
    const result = await runFormAction(
      form,
      post({ name: "Acme" }),
      () => Promise.reject("nope"),
      (id: string) => `/${id}`,
    );
    expect(result).toEqual({
      _tag: "Error",
      status: 500,
      message: "Request could not be completed",
    });
    expectRejectedLog(logs, "nope");
  });

  it("rethrows an unrecognised failure when asked to", async () => {
    const cause = testFailure("the database is on fire");
    await expect(
      runFormAction(
        form,
        post({ name: "Acme" }),
        async () => {
          throw cause;
        },
        (id: string) => `/${id}`,
        { unrecognised: "throw" },
      ),
    ).rejects.toBe(cause);
  });

  // ── JSON:API error routing ─────────────────────────────────────────────

  it("routes a 422 JsonapiError with a source.pointer to its field, preserving status", async () => {
    const result = await runFormAction(
      form,
      post({ name: "Acme" }),
      async () => {
        throw new JsonapiError({
          status: 422,
          errors: [
            {
              status: "422",
              code: "invalid-value",
              detail: "Name is already taken by another organisation.",
              source: { pointer: "/data/attributes/name" },
            },
          ],
        });
      },
      (id: string) => `/${id}`,
    );
    expect(result).toMatchObject({ _tag: "Failure" });
    assert(Predicate.isTagged(result, "Failure"));
    expect(result.status).toBe(422);
    expect(result.state.errors.name).toEqual(["Name is already taken by another organisation."]);
    // The posted value survives the failure so the form re-renders what was typed.
    expect(result.state.data).toEqual({ name: "Acme" });
  });

  it("routes a nested attribute pointer to the nested field's path", async () => {
    const result = await runFormAction(
      form,
      post({ name: "Acme" }),
      async () => {
        throw new JsonapiError({
          status: 422,
          errors: [
            {
              detail: "Street is required.",
              source: { pointer: "/data/attributes/address/street" },
            },
          ],
        });
      },
      (id: string) => `/${id}`,
    );
    assert(Predicate.isTagged(result, "Failure"));
    expect(result.state.errors).toEqual({ address: { street: ["Street is required."] } });
  });

  it("routes a 409 JsonapiError with no source.pointer to the root message surface", async () => {
    const result = await runFormAction(
      form,
      post({ name: "Acme" }),
      async () => {
        throw new JsonapiError({
          status: 409,
          errors: [
            {
              status: "409",
              code: "conflict",
              title: "Conflict",
              detail: "That value is already in use.",
            },
          ],
        });
      },
      (id: string) => `/${id}`,
    );
    expect(result).toMatchObject({ _tag: "Failure" });
    assert(Predicate.isTagged(result, "Failure"));
    expect(result.status).toBe(409);
    expect(Errors.getError(result.state.errors, [])).toEqual(
      Option.some(["That value is already in use."]),
    );
    expect(result.state.errors.name).toBeUndefined();
  });

  it("routes a 413 ApiError (an oversize upload) to the root message surface, preserving status", async () => {
    const result = await runFormAction(
      form,
      post({ name: "Acme" }),
      async () => {
        throw new ApiError(413, "The uploaded file exceeds the 10 MiB limit.");
      },
      (id: string) => `/${id}`,
    );
    expect(result).toMatchObject({ _tag: "Failure" });
    assert(Predicate.isTagged(result, "Failure"));
    expect(result.status).toBe(413);
    expect(Errors.getError(result.state.errors, [])).toEqual(
      Option.some(["The uploaded file exceeds the 10 MiB limit."]),
    );
  });

  it("routes an ErrorResponse's document errors, and its message when it has none", async () => {
    const withDocument = await runFormAction(
      form,
      post({ name: "Acme" }),
      async () => {
        throw new ErrorResponse({
          status: 422,
          message: "Name taken",
          document: Option.some({
            errors: [{ detail: "Name taken", source: { pointer: "/data/attributes/name" } }],
          }),
        });
      },
      (id: string) => `/${id}`,
    );
    expect(withDocument).toMatchObject({ _tag: "Failure", status: 422 });
    assert(Predicate.isTagged(withDocument, "Failure"));
    expect(withDocument.state.errors.name).toEqual(["Name taken"]);

    const bare = await runFormAction(
      form,
      post({ name: "Acme" }),
      async () => {
        throw new ErrorResponse({
          status: 502,
          message: "Request failed (502)",
          document: Option.none(),
        });
      },
      (id: string) => `/${id}`,
    );
    expect(bare).toMatchObject({ _tag: "Failure", status: 502 });
    assert(Predicate.isTagged(bare, "Failure"));
    expect(Errors.getError(bare.state.errors, [])).toEqual(Option.some(["Request failed (502)"]));
  });

  // ── Effect commands ────────────────────────────────────────────────────

  it("runs an Effect command, routing its typed failure like a thrown one", async () => {
    const ok = await runFormAction(
      form,
      post({ name: "Acme" }),
      (input) => Effect.succeed(`org-${input.name}`),
      (id) => `/organisations/${id}`,
    );
    expect(ok).toEqual({ _tag: "Redirect", status: 303, location: "/organisations/org-Acme" });

    const failed = await runFormAction(
      form,
      post({ name: "Acme" }),
      () =>
        Effect.fail(
          new JsonapiError({
            status: 422,
            errors: [{ detail: "Taken", source: { pointer: "/data/attributes/name" } }],
          }),
        ),
      (id: string) => `/${id}`,
    );
    expect(failed).toMatchObject({ _tag: "Failure", status: 422 });
    assert(Predicate.isTagged(failed, "Failure"));
    expect(failed.state.errors.name).toEqual(["Taken"]);
  });

  it("maps a defect in an Effect command into an Error result", async () => {
    const defect = testFailure("invariant broken");
    const logs = captureLogs();
    const result = await runFormAction(
      form,
      post({ name: "Acme" }),
      () => Effect.die(defect),
      (id: string) => `/${id}`,
    );
    expect(result).toEqual({
      _tag: "Error",
      status: 500,
      message: "Request could not be completed",
    });
    expect(Cause.squash(expectErrorLog(logs))).toBe(defect);
  });

  it("rethrows an Effect command's defect as-is under unrecognised: throw", async () => {
    const defect = testFailure("invariant broken");
    await expect(
      runFormAction(form, post({ name: "Acme" }), () => Effect.die(defect), String, {
        unrecognised: "throw",
      }),
    ).rejects.toBe(defect);
  });

  it("interrupts an Effect command when the request aborts", async () => {
    const controller = new AbortController();
    const reason = new DOMException("Abandoned", "AbortError");
    let resolveStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      resolveStarted = resolve;
    });
    let finalised = false;
    const logs = captureLogs();
    const pending = runFormAction(
      form,
      new Request(post({ name: "Acme" }), { signal: controller.signal }),
      () =>
        Effect.sync(resolveStarted).pipe(
          Effect.flatMap(() => Effect.never),
          Effect.ensuring(
            Effect.sync(() => {
              finalised = true;
            }),
          ),
        ),
      String,
    );
    await started;
    controller.abort(reason);
    await expect(pending).rejects.toBe(reason);
    expect(finalised).toBe(true);
    expect(logs).toEqual([]);
  });

  it("aborts a Promise command's signal when the request aborts", async () => {
    const controller = new AbortController();
    const reason = new DOMException("Abandoned", "AbortError");
    let resolveStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      resolveStarted = resolve;
    });
    let commandSignal!: AbortSignal;
    let abortObserved = false;
    const logs = captureLogs();
    const pending = runFormAction(
      form,
      new Request(post({ name: "Acme" }), { signal: controller.signal }),
      (_input, signal) => {
        commandSignal = signal;
        return new Promise<string>((_resolve, reject) => {
          resolveStarted();
          signal.addEventListener(
            "abort",
            () => {
              abortObserved = true;
              reject(signal.reason);
            },
            { once: true },
          );
        });
      },
      String,
    );
    await started;
    controller.abort(reason);
    await expect(pending).rejects.toBe(reason);
    expect(commandSignal.aborted).toBe(true);
    expect(abortObserved).toBe(true);
    expect(logs).toEqual([]);
  });

  it("does not run the command for an already-aborted request", async () => {
    const controller = new AbortController();
    const reason = new DOMException("Abandoned", "AbortError");
    controller.abort(reason);
    const command = vi.fn<(input: { readonly name: string }) => Promise<string>>(async () => "x");
    await expect(
      runFormAction(
        form,
        new Request(post({ name: "Acme" }), { signal: controller.signal }),
        command,
        String,
      ),
    ).rejects.toBe(reason);
    expect(command).not.toHaveBeenCalled();
  });

  it("routes a synchronous throw like a rejection", async () => {
    const result = await runFormAction(
      form,
      post({ name: "Acme" }),
      (): Promise<string> => {
        throw conflict409("Taken");
      },
      String,
    );
    expect(result).toMatchObject({ _tag: "Failure", status: 409 });
  });

  // ── Options: classify, redact ──────────────────────────────────────────

  it("hands a classifier a rejection as a CommandRejected carrying the original cause", async () => {
    const rejection = testFailure("boom");
    const seen: Array<unknown> = [];
    const logs = captureLogs();
    await runFormAction(
      form,
      post({ name: "Acme" }),
      async () => {
        throw rejection;
      },
      String,
      {
        classify: (error) => {
          seen.push(error);
          return Option.none();
        },
      },
    );
    expect(seen).toHaveLength(1);
    const [error] = seen;
    assert.instanceOf(error, CommandFailure.CommandRejected);
    expect(error.cause).toBe(rejection);
    expectRejectedLog(logs, rejection);
  });

  it("hands a classifier an Effect command's typed failure as itself", async () => {
    class Taken extends Schema.TaggedError<Taken, { readonly brand: unique symbol }>()("Taken", {
      field: Schema.String,
    }) {}
    const result = await runFormAction(
      form,
      post({ name: "Acme" }),
      () => Effect.fail(new Taken({ field: "name" })),
      String,
      {
        classify: (error) =>
          error instanceof Taken
            ? Option.some(
                CommandFailure.routed(422, [
                  { detail: "Taken", source: { pointer: `/data/attributes/${error.field}` } },
                ]),
              )
            : CommandFailure.jsonapiFailure(error),
      },
    );
    expect(result).toMatchObject({ _tag: "Failure", status: 422 });
    assert(Predicate.isTagged(result, "Failure"));
    expect(result.state.errors.name).toEqual(["Taken"]);
  });

  it("uses a caller's classifier, composed with the default", async () => {
    class SessionCallError extends Error {
      constructor(readonly code: number) {
        super(`session call failed (${code})`);
      }
    }
    const classify: CommandFailure.Classify = (error) =>
      error instanceof CommandFailure.CommandRejected &&
      error.cause instanceof SessionCallError &&
      error.cause.code === 401
        ? Option.some(CommandFailure.message(401, "Invalid email or password"))
        : CommandFailure.jsonapiFailure(error);
    const result = await runFormAction(
      form,
      post({ name: "Acme" }),
      async () => {
        throw new SessionCallError(401);
      },
      (id: string) => `/${id}`,
      { classify },
    );
    expect(result).toMatchObject({ _tag: "Failure", status: 401 });
    assert(Predicate.isTagged(result, "Failure"));
    expect(Errors.getError(result.state.errors, [])).toEqual(
      Option.some(["Invalid email or password"]),
    );
  });

  it("redacts every echoed state: an invalid submission and a routed failure", async () => {
    type NameState = State.FormState<{ readonly name: string }>;
    const redact = vi.fn<(state: NameState) => NameState>((state) => ({
      ...state,
      data: { name: "" },
    }));
    const invalid = await runFormAction(form, post({ name: " " }), async () => "x", String, {
      redact,
    });
    const routed = await runFormAction(
      form,
      post({ name: "Acme" }),
      async () => {
        throw conflict409("Taken");
      },
      String,
      { redact },
    );
    expect(redact).toHaveBeenCalledTimes(2);
    Array.forEach([invalid, routed], (result) => {
      expect(result).toMatchObject({ _tag: "Failure" });
      assert(Predicate.isTagged(result, "Failure"));
      expect(result.state.data).toEqual({ name: "" });
    });
  });

  // ── Idempotent client-id create retry, driven by `idempotent.clientId` ──

  it("re-fetches and redirects on a 409 conflict when clientId is true (a double-submit retry)", async () => {
    const fetchExisting = vi.fn<(id: string) => Promise<string>>(async (id) => id);
    const result = await runFormAction(
      formWithClientId,
      post({ id: "org-1", name: "Acme" }),
      async (): Promise<string> => {
        throw conflict409();
      },
      (id) => `/organisations/${id}`,
      { idempotent: { clientId: true, fetchExisting } },
    );
    expect(fetchExisting).toHaveBeenCalledWith("org-1", expect.any(AbortSignal));
    expect(result).toEqual({ _tag: "Redirect", status: 303, location: "/organisations/org-1" });
  });

  it("re-fetches a custom typed conflict recognised by classify", async () => {
    class OwnConflict extends Schema.TaggedError<OwnConflict, { readonly brand: unique symbol }>()(
      "OwnConflict",
      { message: Schema.String },
    ) {}
    const fetchExisting = vi.fn<(id: string) => Promise<string>>(async (id) => id);
    const result = await runFormAction(
      formWithClientId,
      post({ id: "org-1", name: "Acme" }),
      () => Effect.as(Effect.fail(new OwnConflict({ message: "Already created" })), "org-1"),
      (id) => `/organisations/${id}`,
      {
        classify: (error) =>
          error instanceof OwnConflict
            ? Option.some(CommandFailure.message(409, error.message))
            : CommandFailure.jsonapiFailure(error),
        idempotent: { clientId: true, fetchExisting },
      },
    );
    expect(fetchExisting).toHaveBeenCalledWith("org-1", expect.any(AbortSignal));
    expect(result).toEqual({ _tag: "Redirect", status: 303, location: "/organisations/org-1" });
  });

  it("surfaces the original 409 when the re-fetch can't confirm the retry (an unrelated conflict)", async () => {
    const fetchExisting = vi.fn<(id: string) => Promise<string>>(async () => {
      throw testFailure("not found");
    });
    const result = await runFormAction(
      formWithClientId,
      post({ id: "org-1", name: "Acme" }),
      async (): Promise<string> => {
        throw conflict409("Position collision.");
      },
      (id) => `/organisations/${id}`,
      { idempotent: { clientId: true, fetchExisting } },
    );
    expect(result).toMatchObject({ _tag: "Failure" });
    assert(Predicate.isTagged(result, "Failure"));
    expect(result.status).toBe(409);
    expect(Errors.getError(result.state.errors, [])).toEqual(Option.some(["Position collision."]));
  });

  it("does not wrap the command when clientId is false, even with fetchExisting supplied", async () => {
    const fetchExisting = vi.fn<(id: string) => Promise<string>>(async (id) => id);
    const result = await runFormAction(
      formWithClientId,
      post({ id: "org-1", name: "Acme" }),
      async (): Promise<string> => {
        throw conflict409();
      },
      (id) => `/organisations/${id}`,
      { idempotent: { clientId: false, fetchExisting } },
    );
    expect(fetchExisting).not.toHaveBeenCalled();
    expect(result).toMatchObject({ _tag: "Failure" });
    assert(Predicate.isTagged(result, "Failure"));
    expect(result.status).toBe(409);
  });

  it("runs the command directly when no idempotent option is passed", async () => {
    const result = await runFormAction(
      formWithClientId,
      post({ id: "org-1", name: "Acme" }),
      async (input) => {
        expect(input).toEqual({ id: "org-1", name: "Acme" });
        return "org-1";
      },
      (id) => `/organisations/${id}`,
    );
    expect(result).toEqual({ _tag: "Redirect", status: 303, location: "/organisations/org-1" });
  });
});

describe("runFormAction with a Form.fromBuilder form", () => {
  const builderForm = Form.fromBuilder(FormBuilder.empty.addField("age", Schema.FiniteFromString));

  it("hands the command the decoded value from the valid branch", async () => {
    const seen: Array<number> = [];
    const result = await runFormAction(
      builderForm,
      post({ age: "42" }),
      async (input) => {
        seen.push(input.age);
        return "person-1";
      },
      (id) => `/people/${id}`,
    );
    expect(seen).toEqual([42]);
    expect(result).toEqual({ _tag: "Redirect", status: 303, location: "/people/person-1" });
  });

  it("interrupts an async refineEffect check when the request aborts", async () => {
    const controller = new AbortController();
    const reason = new DOMException("Abandoned", "AbortError");
    let resolveStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      resolveStarted = resolve;
    });
    let finalised = false;
    const refiningForm = Form.fromBuilder(
      FormBuilder.empty.addField("age", Schema.FiniteFromString).refineEffect(() =>
        Effect.sync(resolveStarted).pipe(
          Effect.flatMap(() => Effect.never),
          Effect.ensuring(
            Effect.sync(() => {
              finalised = true;
            }),
          ),
        ),
      ),
    );
    const command = vi.fn<(input: { readonly age: number }) => Promise<string>>(async () => "x");
    const pending = runFormAction(
      refiningForm,
      new Request(post({ age: "42" }), { signal: controller.signal }),
      command,
      String,
    );
    await started;
    controller.abort(reason);
    await expect(pending).rejects.toBe(reason);
    expect(finalised).toBe(true);
    expect(command).not.toHaveBeenCalled();
  });

  it("answers an invalid submission with the posted values, never running the command", async () => {
    const command = vi.fn<(input: { readonly age: number }) => Promise<string>>(
      async () => "person-1",
    );
    const result = await runFormAction(builderForm, post({ age: "x" }), command, (id) => id);
    expect(command).not.toHaveBeenCalled();
    assert(Predicate.isTagged(result, "Failure"));
    expect(result.state.data).toEqual({ age: "x" });
  });
});

describe("redactSensitive", () => {
  it("blanks password-like fields at any depth and in any case style", () => {
    const state = State.make({
      email: "ada@example.com",
      password: "hunter2",
      account: { newPassword: "a", password_confirmation: "b", "client-secret": "c" },
      cards: [{ cvc: "123", label: "work" }],
      spin: "kept",
    });
    expect(redactSensitive(state).data).toEqual({
      email: "ada@example.com",
      password: "",
      account: { newPassword: "", password_confirmation: "", "client-secret": "" },
      cards: [{ cvc: "", label: "work" }],
      spin: "kept",
    });
  });

  it("describes posted files, dropping secret ones, and keeps class instances whole", () => {
    class Money {
      constructor(readonly cents: number) {}
    }
    const price = new Money(100);
    const state = State.make({
      avatar: new File(["x"], "a.png"),
      attachments: [new File(["y"], "b.txt"), "kept"],
      secret: new File(["z"], "key.pem"),
      pin: price,
    });
    const { data } = redactSensitive(state);
    expect(data).toEqual({
      avatar: { name: "a.png", size: 1, type: "" },
      attachments: [{ name: "b.txt", size: 1, type: "" }, "kept"],
      pin: price,
    });
    expect(data.pin).toBe(price);
  });
});

describe("runFormAction's default redaction", () => {
  const SignIn = Schema.Struct({
    email: Schema.String.check(Schema.isMinLength(3)),
    password: Schema.String,
  });
  const signIn = Form.make(SignIn, { defaults: { email: "", password: "" } });

  it("never echoes a password back on an invalid submission or a routed failure", async () => {
    const invalid = await runFormAction(
      signIn,
      post({ email: "a", password: "hunter2" }),
      async () => "x",
      String,
    );
    const routed = await runFormAction(
      signIn,
      post({ email: "ada@example.com", password: "hunter2" }),
      async () => {
        throw conflict409("Taken");
      },
      String,
    );
    Array.forEach([invalid, routed], (result) => {
      assert(Predicate.isTagged(result, "Failure"));
      expect(result.state.data).toMatchObject({ password: "" });
    });
  });
});

const Json = Schema.fromJsonString(Schema.Unknown);

const postCv = () => {
  const body = new FormData();
  body.append("title", "");
  body.append("cv", new File(["%PDF"], "cv.pdf", { type: "application/pdf" }));
  return new Request("https://example.test/upload", { method: "POST", body });
};

describe("runFormAction with a posted file", () => {
  const upload = Form.fromBuilder(
    FormBuilder.empty
      .addField("title", Schema.NonEmptyString)
      .addField("cv", FileField.make({ accept: [".pdf"] })),
  );
  it("answers state that serialises, whatever redact is given", async () => {
    const results = [
      await runFormAction(upload, postCv(), async () => "x", String),
      await runFormAction(upload, postCv(), async () => "x", String, { redact: (state) => state }),
    ];
    Array.forEach(results, (result) => {
      assert(Predicate.isTagged(result, "Failure"));
      const { data } = result.state;
      expect(data).toEqual({
        title: "",
        cv: { name: "cv.pdf", size: 4, type: "application/pdf" },
      });
      expect(Schema.decodeSync(Json)(Schema.encodeSync(Json)(data))).toEqual(data);
    });
  });
});
