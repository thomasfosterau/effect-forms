// @vitest-environment happy-dom
/**
 * `enhanceForm` against a stand-in `$app/forms` (see `app-forms.stub.ts`).
 */
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import { assert, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { createForm } from "../../src/FormStore.svelte.ts";
import { applyAction, enhanced } from "./app-forms.stub.ts";
import { enhanceForm, type EnhanceFormOptions } from "../../src/kit/Enhance.ts";
import type { ActionFormState } from "../../src/kit/FormStateReaders.ts";

const Named = Schema.Struct({ name: Schema.String });

// A real rune store; `setServerState` is spied (and still runs) so a test can
// see what `applyActionResult` handed it.
const realStore = () => {
  const store = createForm({ schema: Named, defaults: { name: "" } });
  return { store, setServerState: vi.spyOn(store, "setServerState") };
};

/** The submit callback `enhanceForm` hands the stubbed `enhance`. */
type RecordedSubmit = (typeof enhanced)[number]["submit"];

/** The callback SvelteKit runs after the action returns (see `Enhance.ts`). */
type AfterSubmit = Exclude<Awaited<ReturnType<RecordedSubmit>>, void>;

type ActionOutcome = Parameters<AfterSubmit>[0]["result"];

/** The slice of SvelteKit's `page` state the default `update` writes: `page.form`. */
interface PageForm {
  form: unknown;
}

const attach = (store: ReturnType<typeof realStore>["store"], options: EnhanceFormOptions = {}) => {
  const props = enhanceForm(store, options);
  const [key] = Object.getOwnPropertySymbols(props);
  assert.isDefined(key, "enhanceForm returns one attachment key");
  const attachment = props[key];
  assert.isDefined(attachment);
  const node = document.createElement("form");
  const destroy = attachment(node);
  const last = enhanced.at(-1);
  assert.isDefined(last, "the attachment calls the stubbed enhance");
  return { props, node, destroy, submit: last.submit };
};

/** Runs the recorded submit callback, returning the after-submit handler it hands back. */
const submitWith = async (submit: RecordedSubmit, node: HTMLFormElement): Promise<AfterSubmit> => {
  const after = await submit({
    action: new URL("https://example.test/"),
    formData: new FormData(node),
    formElement: node,
    controller: new AbortController(),
    submitter: null,
    cancel: () => {},
  });
  assert(
    Predicate.isFunction(after),
    "enhanceForm's submit callback returns its after-submit handler",
  );
  return after;
};

/** Runs the after-submit handler with `result` and a spied `update`. */
const finish = (
  after: AfterSubmit,
  node: HTMLFormElement,
  result: ActionOutcome,
  update: (options?: { reset?: boolean }) => Promise<void> = async () => {},
) =>
  after({
    formData: new FormData(node),
    formElement: node,
    action: new URL("https://example.test/"),
    result,
    update,
  });

beforeEach(() => {
  enhanced.length = 0;
  applyAction.mockClear();
});

describe("enhanceForm", () => {
  it("is a POST form whose attachment enhances the node", () => {
    const { store } = realStore();
    const { props, node, destroy } = attach(store);
    expect(props.method).toBe("post");
    expect(enhanced).toHaveLength(1);
    expect(enhanced[0]?.node).toBe(node);
    expect(destroy).toBeTypeOf("function");
  });

  it("flips submitting and applies a validation failure back to the store", async () => {
    const { store, setServerState } = realStore();
    const { submit, node } = attach(store);
    const after = await submitWith(submit, node);
    expect(store.submitting).toBe(true);

    const update = vi.fn<(options?: { reset?: boolean }) => Promise<void>>(async () => {});
    await finish(
      after,
      node,
      {
        type: "failure",
        status: 422,
        location: "/",
        data: { form: { data: { name: "" }, errors: { name: ["Required"] } } },
      },
      update,
    );
    expect(store.submitting).toBe(false);
    expect(setServerState).toHaveBeenCalledWith({ name: "" }, { name: ["Required"] });
    // `update` still runs, so SvelteKit replaces `page.form` with this result.
    expect(update).toHaveBeenCalledWith({ reset: false });
    expect(applyAction).not.toHaveBeenCalled();
  });

  it("replaces a stale page.form message when a later submit fails validation", async () => {
    const { store, setServerState } = realStore();
    const { submit, node } = attach(store);
    // SvelteKit's default `update` applies the result: `page.form` becomes its `data`.
    const page: PageForm = { form: undefined };
    const updateFor = (result: ActionOutcome) => async () => {
      page.form = "data" in result ? result.data : undefined;
    };

    const fault: ActionOutcome = {
      type: "failure",
      status: 500,
      location: "/",
      data: { message: "boom" },
    };
    await finish(await submitWith(submit, node), node, fault, updateFor(fault));
    expect(page.form).toEqual({ message: "boom" });
    expect(setServerState).not.toHaveBeenCalled();

    const invalid: ActionOutcome = {
      type: "failure",
      status: 400,
      location: "/",
      data: { form: { data: { name: "" }, errors: { name: ["Required"] } } },
    };
    await finish(await submitWith(submit, node), node, invalid, updateFor(invalid));
    expect(setServerState).toHaveBeenCalledWith({ name: "" }, { name: ["Required"] });
    expect(page.form).toEqual(invalid.data);
    expect(page.form).not.toHaveProperty("message");
  });

  it("defers to SvelteKit for anything else, without resetting the form", async () => {
    const { store, setServerState } = realStore();
    const { submit, node } = attach(store);
    const after = await submitWith(submit, node);
    const update = vi.fn<(options?: { reset?: boolean }) => Promise<void>>(async () => {});
    await finish(
      after,
      node,
      { type: "redirect", status: 303, location: "/organisations/org-1" },
      update,
    );
    expect(store.submitting).toBe(false);
    expect(update).toHaveBeenCalledWith({ reset: false });
    // `update` already applies the result; a second `applyAction` would apply it twice.
    expect(applyAction).not.toHaveBeenCalled();
    expect(setServerState).not.toHaveBeenCalled();
  });

  it("moves to the first invalid field once a validation failure is applied", async () => {
    const { store } = realStore();
    const { submit, node } = attach(store);
    const input = document.createElement("input");
    input.name = "name";
    node.append(input);
    document.body.append(node);
    const applied = vi.fn<() => Promise<void>>(async () => {
      expect(document.activeElement).not.toBe(input);
    });
    await finish(
      await submitWith(submit, node),
      node,
      {
        type: "failure",
        status: 422,
        location: "/",
        data: { form: { data: { name: "" }, errors: { name: ["Required"] } } },
      },
      applied,
    );
    expect(applied).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(input);
    node.remove();
  });
});

/** Runs the submit callback of a submission that should never reach the network. */
const submitLocally = async (submit: RecordedSubmit, node: HTMLFormElement) => {
  const cancel = vi.fn<() => void>();
  await submit({
    action: new URL("https://example.test/"),
    formData: new FormData(node),
    formElement: node,
    controller: new AbortController(),
    submitter: null,
    cancel,
  });
  return cancel;
};

/** What SvelteKit makes of a failure outside the action: no status but the error's own. */
const thrown = (status: number): ActionOutcome => ({
  type: "error",
  error: { status, message: "Internal Error" },
});

class StorageFull extends Schema.TaggedError<StorageFull, { readonly brand: unique symbol }>()(
  "StorageFull",
  { message: Schema.String },
) {}

describe("enhanceForm with keep", () => {
  type Store = (data: FormData) => Promise<Option.Option<ActionFormState>>;

  /** A mounted store whose submissions go to `store`, with one box named `name`. */
  const keeping = (store: Store, isOffline: boolean) => {
    const { store: form } = realStore();
    const kept = vi.fn<Store>(store);
    const { submit, node } = attach(form, { keep: { when: () => isOffline, store: kept } });
    const input = document.createElement("input");
    input.name = "name";
    node.append(input);
    /** Type into the box and the store, as a bound input does. */
    const type = (value: string) => {
      input.value = value;
      form.set((root) => root.key("name"), value);
    };
    return { form, kept, submit, node, type };
  };

  const update = vi.fn<(options?: { reset?: boolean }) => Promise<void>>(async () => {});
  beforeEach(() => update.mockClear());

  it("stores the submission instead of posting it, and says so until the next", async () => {
    const { form, kept, submit, node, type } = keeping(async () => Option.none(), true);
    type("Ada");
    const cancel = await submitLocally(submit, node);
    expect(cancel).toHaveBeenCalledOnce();
    expect(kept.mock.calls[0]?.[0].get("name")).toBe("Ada");
    expect(form.submitting).toBe(false);
    expect(form.sent).toEqual(Option.some("kept"));
    // Without `resetForm`, what was typed stays.
    expect(form.data).toEqual({ name: "Ada" });
    // An earlier submission's `page.form` doesn't stay beside the message.
    expect(applyAction.mock.calls[0]?.[0]).not.toHaveProperty("data");
  });

  it("clears the last outcome as the next submission starts", async () => {
    const seen: Array<[boolean, Option.Option<"accepted" | "kept">]> = [];
    const { form, submit, node } = keeping(async () => {
      seen.push([form.submitting, form.sent]);
      return Option.none();
    }, true);
    form.markSent("kept");
    await submitLocally(submit, node);
    expect(seen).toEqual([[true, Option.none()]]);
    expect(form.sent).toEqual(Option.some("kept"));
  });

  it("shows a refusal's errors beside what is typed, as a server's", async () => {
    const { form, submit, node, type } = keeping(
      async () => Option.some({ errors: { name: { _errors: ["Too short"] } } }),
      true,
    );
    type("A");
    await submitLocally(submit, node);
    expect(form.sent).toEqual(Option.none());
    expect(form.data).toEqual({ name: "A" });
    expect(form.visibleErrorsAt((root) => root.key("name"))).toEqual(["Too short"]);
  });

  it("stores a request that got no answer", async () => {
    const { form, kept, submit, node, type } = keeping(async () => Option.none(), false);
    type("Ada");
    const after = await submitWith(submit, node);
    expect(kept).not.toHaveBeenCalled();
    await finish(after, node, thrown(500), update);
    expect(kept).toHaveBeenCalledOnce();
    expect(update).not.toHaveBeenCalled();
    expect(form.sent).toEqual(Option.some("kept"));
  });

  it.each<[string, ActionOutcome]>([
    ["a 500 from the action", { ...thrown(500), status: 500 }],
    ["a gateway's 502", thrown(502)],
    ["a request the CSRF check refused", thrown(403)],
  ])("leaves %s to SvelteKit", async (_, result) => {
    const { form, kept, submit, node } = keeping(async () => Option.none(), false);
    await finish(await submitWith(submit, node), node, result, update);
    expect(kept).not.toHaveBeenCalled();
    expect(update).toHaveBeenCalledWith({ reset: false });
    expect(form.submitting).toBe(false);
    expect(form.sent).toEqual(Option.none());
  });

  it("shows the error page when storing itself fails, and still rejects", async () => {
    const { form, submit, node } = keeping(
      () => Promise.reject(new StorageFull({ message: "full" })),
      true,
    );
    await expect(submitLocally(submit, node)).rejects.toThrow("full");
    expect(applyAction).toHaveBeenCalledWith(expect.objectContaining({ type: "error" }));
    expect(form.submitting).toBe(false);
    expect(form.sent).toEqual(Option.none());
  });

  it("applies resetForm and calls onSent before the page refreshes", async () => {
    const outcomes: Array<string> = [];
    const form = createForm(
      { schema: Named, defaults: { name: "Seed" } },
      {
        resetForm: true,
        onSent: (outcome) => outcomes.push(`${outcome}: ${form.data.name}`),
      },
    );
    const { submit, node } = attach(form);
    form.set((root) => root.key("name"), "Ada");
    await finish(
      await submitWith(submit, node),
      node,
      { type: "success", status: 200, location: "/" },
      async () => {
        expect(form.data).toEqual({ name: "Seed" });
      },
    );
    expect(outcomes).toEqual(["accepted: Seed"]);
    expect(form.sent).toEqual(Option.some("accepted"));
  });
});
