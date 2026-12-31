// @vitest-environment happy-dom
/**
 * `remoteForm`'s server half and the store's names for what it can't see in
 * the example: failures, runtimes, numbers and steps. Integration tests over
 * SvelteKit's own remote form code (`app-server.stub.ts`).
 */
import { error, type RequestEvent } from "@sveltejs/kit";
import { FormBuilder } from "@thomasfosterau/effect-forms";
import * as Array from "effect/Array";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Option from "effect/Option";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";
import { flushSync } from "svelte";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { createForm, type RemoteForm } from "../../src/FormStore.svelte.ts";
import { message } from "../../src/kit/CommandFailure.ts";
import { remoteForm } from "../../src/kit/RemoteForm.ts";
import { inBrowser, requestStore, serve, submitTo } from "./app-server.stub.ts";
import { ApiError, testFailure } from "./fixtures.ts";

const id = "1a2b3c/order";

/** Post `fields` to `remote`, each under the name SvelteKit gives it. */
const post = (remote: RemoteForm, fields: Readonly<Record<string, string>>) => {
  serve(id, remote);
  const body = new URLSearchParams(
    Array.map(Record.toEntries(fields), ([name, value]) => [`${name}/${id}`, value]),
  );
  return submitTo(
    requestStore(new Request("https://example.test/", { method: "POST", body })),
    remote,
  );
};

const order = FormBuilder.empty
  .addField("item", Schema.String)
  .addField("quantity", Schema.FiniteFromString)
  .addField("isGift", Schema.Boolean);

const valid = { item: "Loom", "n:quantity": "2" };

describe("remoteForm", () => {
  it("hands the command the decoded values, an unticked checkbox included", async () => {
    const remote = remoteForm(order, async (values) => values);
    expect(await post(remote, valid)).toMatchObject({
      result: { item: "Loom", quantity: 2, isGift: false },
    });
    expect(await post(remote, { ...valid, "b:isGift": "on" })).toMatchObject({
      result: { isGift: true },
    });
  });

  it("reports a recognised failure on the form", async () => {
    const remote = remoteForm(order, () => Promise.reject(new ApiError(413, "Too large")));
    expect((await post(remote, valid)).issues).toMatchObject([{ path: [], message: "Too large" }]);
  });

  it("leaves SvelteKit's own errors to SvelteKit, whatever `classify` says", async () => {
    const remote = remoteForm(order, async () => error(403, "Not yours"), {
      classify: () => Option.some(message(400, "Recognised")),
    });
    await expect(post(remote, valid)).rejects.toMatchObject({ status: 403 });
  });

  it("throws an unrecognised failure as it is, or as `translateError` has it", async () => {
    const failure = testFailure("disk full");
    await expect(
      post(
        remoteForm(order, () => Effect.fail(failure)),
        valid,
      ),
    ).rejects.toBe(failure);
    const translated = remoteForm(order, () => Effect.fail(failure), {
      translateError: () => error(503, "Try later"),
    });
    await expect(post(translated, valid)).rejects.toMatchObject({ status: 503 });
  });

  it("runs on the runtime of its request, and disposes it whatever happens", async () => {
    class Stock extends Context.Service<Stock, { readonly left: number }>()("test/Stock") {}
    const stock = ManagedRuntime.make(Layer.succeed(Stock)({ left: 1 }));
    const run = vi.fn<(event: RequestEvent) => typeof stock>(() => stock);
    const disposeAfterResponse = vi.fn<(event: RequestEvent) => void>();
    const remote = remoteForm(
      order.refineEffect(["quantity"], ({ quantity }) =>
        Effect.map(Stock, ({ left }) =>
          quantity > left ? { path: ["quantity"], issue: "Not enough left" } : undefined,
        ),
      ),
      ({ quantity }, event) =>
        Effect.map(Stock, ({ left }) => [left - quantity, event.url.pathname]),
      { runtime: { run, disposeAfterResponse } },
    );
    expect(await post(remote, { ...valid, "n:quantity": "1" })).toMatchObject({ result: [0, "/"] });
    expect((await post(remote, valid)).issues).toMatchObject([
      { path: ["quantity"], message: "Not enough left" },
    ]);
    expect(run).toHaveBeenCalledTimes(2);
    expect(disposeAfterResponse).toHaveBeenCalledTimes(2);
  });
});

describe("a store over a remote form with steps", () => {
  afterEach(() => document.body.replaceChildren());

  it("posts the fields of every step as what they hold", async () => {
    const run = vi.fn<
      (values: FormBuilder.Values<(typeof stepped)["structFields"]>) => Promise<void>
    >(async () => {});
    const stepped = order.steps([
      { id: "what", fields: ["quantity", "isGift"] },
      { id: "which", fields: ["item"] },
    ]);
    const remote = remoteForm(stepped, run);
    serve(id, remote);
    const store = createForm(stepped, {
      remote: inBrowser(id, remote),
      defaults: { item: "", quantity: "2", isGift: true },
    });
    const form = document.createElement("form");
    form.method = "post";
    form.action = store.props.action ?? "";
    document.body.append(form);
    const { destroy } = store.enhance(form);
    const submit = () => {
      flushSync();
      form.replaceChildren(
        ...Array.map(store.stepInputs, (attributes) =>
          Object.assign(document.createElement("input"), attributes),
        ),
        ...(store.step === "which"
          ? [
              Object.assign(document.createElement("input"), {
                name: store.nameAt((lens) => lens.key("item")),
                value: "Loom",
              }),
            ]
          : []),
      );
      form.dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true }));
    };
    submit();
    await vi.waitFor(() => expect(store.step).toBe("which"));
    expect(run).not.toHaveBeenCalled();
    store.set((lens) => lens.key("item"), "Loom");
    submit();
    await vi.waitFor(() => expect(run).toHaveBeenCalledOnce());
    expect(run.mock.calls[0]?.[0]).toEqual({ item: "Loom", quantity: 2, isGift: true });
    destroy();
  });
});
