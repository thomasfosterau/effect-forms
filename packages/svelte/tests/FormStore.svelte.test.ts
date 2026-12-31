// @vitest-environment happy-dom
/**
 * Pins the submitter-aware enhanced submit path: a multi-button
 * form (`<button name="intent" value="save">` vs `value="publish">`) must post
 * the clicked button's name/value, matching native `new FormData(form,
 * submitter)` / no-JS POST semantics — and the button-less auto-submit path
 * (`onChange`/`onBlur` with `autoSubmit`) must keep posting without one.
 *
 * It also pins the `enhance` action's change listeners and its `destroy`
 * teardown. The rest of the store (validation, field arrays, snapshots, …) is
 * only type-checked (`tsc` and svelte-check, the `check` task); its effects run
 * here because the package's Vite config resolves `svelte` to its client
 * runtime under Vitest. Importing the store here through the `svelte()`
 * plugin is also what catches its rune compile errors (`state_invalid_export`,
 * …), which neither type-checker reports.
 * `.svelte.ts` runes need the Svelte compiler, hence `.svelte.test.ts` (see
 * `vite.config.ts`'s `svelte()` plugin) and a DOM (`happy-dom`, scoped to this
 * file via the `@vitest-environment` docblock) for `HTMLFormElement`/`FormData`.
 */

import { Constraints, FormBuilder, Result, State, Validate } from "@thomasfosterau/effect-forms";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import { flushSync } from "svelte";
import { afterEach, assert, describe, expect, it, vi } from "vite-plus/test";
import { createForm } from "../src/FormStore.svelte.ts";

const { success } = Result;
const makeFormState = State.make;

const ActionForm = Schema.Struct({ title: Schema.String });

/** The posted `title`, which the form's text input always sends as a string. */
const titleOf = (body: FormData): string => {
  const title = body.get("title");
  assert(Predicate.isString(title), "expected a string title in the posted body");
  return title;
};

/** A multi-action form: one text field, two submit buttons sharing a name. */
function buildMultiButtonForm() {
  const node = document.createElement("form");

  const titleInput = document.createElement("input");
  titleInput.name = "title";
  titleInput.value = "Hello";
  node.append(titleInput);

  const saveButton = document.createElement("button");
  saveButton.type = "submit";
  saveButton.name = "intent";
  saveButton.value = "save";
  node.append(saveButton);

  const publishButton = document.createElement("button");
  publishButton.type = "submit";
  publishButton.name = "intent";
  publishButton.value = "publish";
  node.append(publishButton);

  document.body.append(node);
  return { node, titleInput, saveButton, publishButton };
}

describe("enhanced submit — clicked-button submitter", () => {
  it("folds the clicked button's name/value into the posted body", async () => {
    const { node, publishButton } = buildMultiButtonForm();
    const bodies: FormData[] = [];
    let resolveDone!: () => void;
    const done = new Promise<void>((resolve) => {
      resolveDone = resolve;
    });

    const store = createForm(
      { schema: ActionForm, defaults: { title: "" } },
      {
        submit: async (body) => {
          bodies.push(body);
          return success(makeFormState({ title: titleOf(body) }));
        },
        onResult: () => resolveDone(),
      },
    );
    store.enhance(node);

    node.requestSubmit(publishButton);
    await done;

    expect(bodies).toHaveLength(1);
    expect(bodies[0]?.get("intent")).toBe("publish");
    expect(bodies[0]?.get("title")).toBe("Hello");
  });

  it("posts the other button's value when that one is clicked instead", async () => {
    const { node, saveButton } = buildMultiButtonForm();
    const bodies: FormData[] = [];
    let resolveDone!: () => void;
    const done = new Promise<void>((resolve) => {
      resolveDone = resolve;
    });

    const store = createForm(
      { schema: ActionForm, defaults: { title: "" } },
      {
        submit: async (body) => {
          bodies.push(body);
          return success(makeFormState({ title: titleOf(body) }));
        },
        onResult: () => resolveDone(),
      },
    );
    store.enhance(node);

    node.requestSubmit(saveButton);
    await done;

    expect(bodies[0]?.get("intent")).toBe("save");
  });

  it("exposes the clicked button as Submission.submitter", async () => {
    const { node, publishButton } = buildMultiButtonForm();
    const submitters: Array<Option.Option<HTMLElement>> = [];
    let resolveOnSubmit!: () => void;
    const seen = new Promise<void>((resolve) => {
      resolveOnSubmit = resolve;
    });

    const store = createForm(
      { schema: ActionForm, defaults: { title: "" } },
      {
        onSubmit: ({ submitter }) => {
          submitters.push(submitter);
          resolveOnSubmit();
        },
        submit: async () => success(makeFormState({ title: "" })),
      },
    );
    store.enhance(node);

    node.requestSubmit(publishButton);
    await seen;

    expect(submitters).toEqual([Option.some(publishButton)]);
  });
});

describe("auto-submit — no submitter", () => {
  it("posts without a button value and reports no submitter", async () => {
    const { node, titleInput } = buildMultiButtonForm();
    const bodies: FormData[] = [];
    const submitters: Array<Option.Option<HTMLElement>> = [];
    let resolveDone!: () => void;
    const done = new Promise<void>((resolve) => {
      resolveDone = resolve;
    });

    const store = createForm(
      { schema: ActionForm, defaults: { title: "" } },
      {
        mode: { validation: "onBlur", autoSubmit: true },
        onSubmit: ({ submitter }) => {
          submitters.push(submitter);
        },
        submit: async (body) => {
          bodies.push(body);
          return success(makeFormState({ title: titleOf(body) }));
        },
        onResult: () => resolveDone(),
      },
    );
    store.enhance(node);

    // The DOM input is what `FormData` reads; the store's `data` is what taint
    // detection reads — both need the change for `handleBlur`'s autoSubmit
    // condition to fire and for the posted body to reflect it.
    titleInput.value = "changed";
    // A bound input writes `data` directly (not through `set`), which is the
    // change taint detection observes.
    store.data = { ...store.data, title: "changed" };
    store.handleBlur((lens) => lens.key("title"));
    await done;

    expect(bodies).toHaveLength(1);
    expect(bodies[0]?.get("intent")).toBeNull();
    expect(bodies[0]?.get("title")).toBe("changed");
    expect(submitters).toEqual([Option.none()]);
  });
});

describe("default submit — POST through HttpClient on the platform fetch", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  type Outcome =
    | { readonly kind: "result"; readonly result: Result.FormActionResult<{ title: string }> }
    | { readonly kind: "error"; readonly error: string };

  /** Submit a one-field form at `action` against `fetch`; resolves with what the store reported. */
  const submitWith = async (fetch: typeof globalThis.fetch) => {
    vi.stubGlobal("fetch", fetch);
    const { node, saveButton } = buildMultiButtonForm();
    node.action = "https://example.test/save";
    let report!: (outcome: Outcome) => void;
    const outcome = new Promise<Outcome>((resolve) => {
      report = resolve;
    });
    const store = createForm(
      { schema: ActionForm, defaults: { title: "" } },
      {
        onResult: ({ result }) => report({ kind: "result", result }),
        onError: ({ error }) => report({ kind: "error", error }),
      },
    );
    store.enhance(node);
    node.requestSubmit(saveButton);
    const reported = await outcome;
    await vi.waitFor(() => {
      expect(store.submitting).toBe(false);
    });
    expect(store.delayed).toBe(false);
    return reported;
  };

  it("posts the form body to the action, accepting JSON, and applies the action result", async () => {
    const requests: Request[] = [];
    const outcome = await submitWith(async (input, init) => {
      requests.push(new Request(input, init));
      return Response.json(success(makeFormState({ title: "Saved" })));
    });

    expect(outcome).toMatchObject({ kind: "result", result: { _tag: "Success", status: 200 } });
    expect(requests).toHaveLength(1);
    const [request] = requests;
    assert(request !== undefined);
    expect(request.url).toBe("https://example.test/save");
    expect(request.method).toBe("POST");
    expect(request.headers.get("accept")).toBe("application/json");
    expect(titleOf(await request.formData())).toBe("Hello");
  });

  it("sends no trace-propagation headers (a cross-origin action must not preflight)", async () => {
    const requests: Request[] = [];
    await submitWith(async (input, init) => {
      requests.push(new Request(input, init));
      return Response.json(success(makeFormState({ title: "Saved" })));
    });

    expect(requests[0]?.headers.has("traceparent")).toBe(false);
    expect(requests[0]?.headers.has("b3")).toBe(false);
  });

  it("turns a body that isn't JSON into an Error result carrying the status", async () => {
    const outcome = await submitWith(
      async () => new Response("<h1>Bad gateway</h1>", { status: 502 }),
    );

    expect(outcome).toEqual({
      kind: "result",
      result: { _tag: "Error", status: 502, message: "Request failed" },
    });
  });

  it("turns JSON that isn't an action response into an Error result", async () => {
    const outcome = await submitWith(async () => Response.json({ hello: "world" }));

    expect(outcome).toEqual({
      kind: "result",
      result: { _tag: "Error", status: 200, message: "Unrecognised form response" },
    });
  });

  it("reports fetch's own rejection message on a transport failure", async () => {
    const outcome = await submitWith(async () => {
      throw new TypeError("Failed to fetch");
    });

    expect(outcome).toEqual({ kind: "error", error: "Failed to fetch" });
  });
});

/** What the failing `handler` below throws: an `Error`, so its message is what `onError` reports. */
class HandlerExploded extends Schema.TaggedError<
  HandlerExploded,
  { readonly brand: unique symbol }
>()("HandlerExploded", { message: Schema.String }) {}

describe("submission failures", () => {
  it("reports a throwing handler's message through onError and clears submitting", async () => {
    const { node, saveButton } = buildMultiButtonForm();
    let reportError!: (error: string) => void;
    const reported = new Promise<string>((resolve) => {
      reportError = resolve;
    });
    const store = createForm(
      { schema: ActionForm, defaults: { title: "" } },
      {
        handler: () => {
          throw new HandlerExploded({ message: "handler exploded" });
        },
        onError: ({ error }) => reportError(error),
      },
    );
    store.enhance(node);
    node.requestSubmit(saveButton);

    expect(await reported).toBe("handler exploded");
    await vi.waitFor(() => {
      expect(store.submitting).toBe(false);
    });
    expect(store.isSubmitSuccessful).toBe(false);
  });

  it("falls back to a generic message when the submit rejects with a non-Error", async () => {
    const { node, saveButton } = buildMultiButtonForm();
    let reportError!: (error: string) => void;
    const reported = new Promise<string>((resolve) => {
      reportError = resolve;
    });
    const store = createForm(
      { schema: ActionForm, defaults: { title: "" } },
      {
        submit: () => Promise.reject("nope"),
        onError: ({ error }) => reportError(error),
      },
    );
    store.enhance(node);
    node.requestSubmit(saveButton);

    expect(await reported).toBe("Submission failed");
  });
});

describe("sent", () => {
  it("says the store's own submission was accepted, until one that isn't", async () => {
    const { node, saveButton } = buildMultiButtonForm();
    const onSent = vi.fn<(outcome: "accepted" | "kept") => void>();
    let isAccepting = true;
    const store = createForm(
      { schema: ActionForm, defaults: { title: "Seed" } },
      {
        resetForm: true,
        onSent,
        handler: async (data) => {
          const state = State.make(data, { isValid: isAccepting, isPosted: true });
          return isAccepting ? Result.success(state) : Result.failure(state, 400);
        },
      },
    );
    store.enhance(node);
    store.set((root) => root.key("title"), "Typed");
    node.requestSubmit(saveButton);
    await vi.waitFor(() => {
      expect(store.sent).toEqual(Option.some("accepted"));
    });
    expect(store.data).toEqual({ title: "Seed" });

    isAccepting = false;
    node.requestSubmit(saveButton);
    await vi.waitFor(() => {
      expect(store.submissionAttempts).toBe(2);
      expect(store.submitting).toBe(false);
    });
    expect(store.sent).toEqual(Option.none());
    expect(onSent).toHaveBeenCalledOnce();
  });
});

describe("set on the deeply-proxied store data", () => {
  it("does not throw DataCloneError and keeps the value + dirty tracking (regression)", () => {
    // `data` is a deep `$state` proxy; every path-addressed write re-snapshots
    // `#previousData` for diffing. `structuredClone` rejects proxies, so the
    // snapshot must go through `$state.snapshot` (the #detachedData helper) —
    // this threw `DataCloneError` before the fix, breaking every
    // `form.field(...).value = …` write (FieldHandle setters, widget bridges).
    const store = createForm({
      schema: Schema.Struct({ title: Schema.optional(Schema.String) }),
      defaults: { title: "" },
    });
    expect(() => store.set((lens) => lens.key("title"), "typed")).not.toThrow();
    expect(store.get((lens) => lens.key("title"))).toBe("typed");
    expect(store.isDirtyAt((lens) => lens.key("title"))).toBe(true);
    expect(() => store.set((lens) => lens.key("title"), "typed more")).not.toThrow();
    expect(store.get((lens) => lens.key("title"))).toBe("typed more");
  });
});

describe("constraints — createForm overload symmetry", () => {
  const Constrained = Schema.Struct({
    title: Schema.String.check(Schema.isMinLength(2), Schema.isMaxLength(50)),
    subtitle: Schema.optional(Schema.String),
  });

  it("derives identical constraints from the { schema, defaults } and FormState-hydration overloads", () => {
    const seeded = createForm({ schema: Constrained, defaults: { title: "", subtitle: "" } });
    const hydrated = createForm(State.make({ title: "", subtitle: "" }), {
      schema: Constrained,
    });

    const expected = Constraints.constraintsFromSchema(Constrained);
    expect(seeded.constraints).toEqual(expected);
    expect(hydrated.constraints).toEqual(expected);
    expect(hydrated.constraints).toEqual(seeded.constraints);
  });

  it("prefers a hydrated FormState's own constraints over deriving from options.schema", () => {
    const explicit: Constraints.InputConstraints = { title: { required: false } };
    const hydrated = createForm(
      State.make({ title: "", subtitle: "" }, { constraints: explicit }),
      { schema: Constrained },
    );

    expect(hydrated.constraints).toEqual(explicit);
  });
});

const mount = (): HTMLFormElement => {
  const node = document.createElement("form");
  node.action = "/posts";
  node.method = "post";
  document.body.append(node);
  return node;
};

describe("enhance — change listeners and teardown", () => {
  it("dispatches onChange for each changed leaf while attached", () => {
    const seen: string[] = [];
    const store = createForm(
      { schema: ActionForm, defaults: { title: "" } },
      { listeners: { onChange: ({ path }) => seen.push(String(path)) } },
    );
    const action = store.enhance(mount());
    flushSync();

    store.set((lens) => lens.key("title"), "Hello");
    flushSync();
    expect(seen).toEqual(["title"]);

    action.destroy();
  });

  it("tracks direct data edits and notifies listeners from the shared watcher", () => {
    const seen: string[] = [];
    const validated: string[] = [];
    const store = createForm(
      { schema: ActionForm, defaults: { title: "" } },
      {
        listeners: { onChange: ({ path }) => seen.push(String(path)) },
        validators: (lens) => [
          Validate.on(lens.key("title"), {
            onChange: (title) => {
              validated.push(title);
              return undefined;
            },
          }),
        ],
      },
    );
    const action = store.enhance(mount());
    flushSync();

    store.data = { ...store.data, title: "Hello" };
    flushSync();
    expect(seen).toEqual(["title"]);
    expect(validated).toEqual(["Hello"]);

    action.destroy();
  });

  it("stops listening, and stops submitting, once destroyed", () => {
    const seen: string[] = [];
    const bodies: FormData[] = [];
    const store = createForm(
      { schema: ActionForm, defaults: { title: "" } },
      {
        listeners: { onChange: ({ path }) => seen.push(String(path)) },
        submit: async (body) => {
          bodies.push(body);
          return success(makeFormState({ title: titleOf(body) }));
        },
      },
    );
    const node = mount();
    const action = store.enhance(node);
    flushSync();
    action.destroy();

    store.set((lens) => lens.key("title"), "Hello");
    flushSync();
    // Keep the detached form from attempting a native navigation.
    node.addEventListener("submit", (event) => event.preventDefault());
    node.requestSubmit();

    expect(seen).toEqual([]);
    expect(bodies).toEqual([]);
  });
});

describe("builder refineEffect — runs on decoded values", () => {
  /** Resolve once the store's in-flight validators (the refinement fiber) settle. */
  const settled = async (
    store: { readonly isValidating: boolean },
    attemptsLeft = 50,
  ): Promise<void> => {
    if (!store.isValidating || attemptsLeft === 0) {
      flushSync();
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
    return settled(store, attemptsLeft - 1);
  };

  // `age` is posted as a string and decodes to a number: the refinement is
  // typed against (and on the server receives) the number.
  const seen: Array<unknown> = [];
  const builder = FormBuilder.empty
    .addField("age", Schema.FiniteFromString)
    .refineEffect((values) => {
      seen.push(values.age);
      return Effect.succeed(
        values.age === 42 ? undefined : { path: ["age"], issue: "must be the number 42" },
      );
    });

  it("hands the refinement the decoded value, as the server path does", async () => {
    seen.length = 0;
    const store = createForm(builder);
    store.set((lens) => lens.key("age"), "42");
    store.validate();
    await settled(store);

    expect(seen).toEqual([42]);
    expect(store.errorsAt((lens) => lens.key("age"))).toEqual([]);
    expect(store.isValid).toBe(true);
  });

  it("skips the refinement when the values don't decode (the field errors report that)", async () => {
    seen.length = 0;
    const store = createForm(builder);
    store.set((lens) => lens.key("age"), "not a number");
    store.validate();
    await settled(store);

    expect(seen).toEqual([]);
    expect(store.errorsAt((lens) => lens.key("age"))).not.toContain("must be the number 42");
    expect(store.isValid).toBe(false);
  });

  it("clears a previous run's refinement errors once the values stop decoding", async () => {
    seen.length = 0;
    const store = createForm(builder);
    store.set((lens) => lens.key("age"), "7");
    store.validate();
    await settled(store);
    expect(store.errorsAt((lens) => lens.key("age"))).toEqual(["must be the number 42"]);

    store.set((lens) => lens.key("age"), "oops");
    store.validate();
    await settled(store);
    expect(store.errorsAt((lens) => lens.key("age"))).not.toContain("must be the number 42");
  });
});

const makeTagsStore = () =>
  createForm({
    schema: Schema.Struct({ tags: Schema.Array(Schema.String) }),
    defaults: { tags: ["a", "b", "c"] },
  });

describe("move — reorders an array field, carrying per-index state", () => {
  it("moves the item and its touched flag to the new index", () => {
    const store = makeTagsStore();
    store.setTouched((lens) => lens.key("tags").at(0));
    store.move((lens) => lens.key("tags"), 0, 2);
    expect(store.get((lens) => lens.key("tags"))).toEqual(["b", "c", "a"]);
    expect(store.isTouchedAt((lens) => lens.key("tags").at(2))).toBe(true);
    expect(store.isTouchedAt((lens) => lens.key("tags").at(0))).toBe(false);
    expect(store.isDirtyAt((lens) => lens.key("tags"))).toBe(true);
  });

  it("ignores an out-of-range or no-op move", () => {
    const store = makeTagsStore();
    store.move((lens) => lens.key("tags"), 0, 3);
    store.move((lens) => lens.key("tags"), -1, 1);
    store.move((lens) => lens.key("tags"), 1, 1);
    store.move((lens) => lens.key("tags"), 0, -1);
    expect(store.get((lens) => lens.key("tags"))).toEqual(["a", "b", "c"]);
    expect(store.isDirtyAt((lens) => lens.key("tags"))).toBe(false);
  });
});
// ── Typed focuses: the store's path-taking API takes `Focus`es ─────

const Post = Schema.Struct({
  title: Schema.String,
  author: Schema.Struct({ name: Schema.String }),
  editor: Schema.optional(Schema.Struct({ name: Schema.String })),
  tags: Schema.Array(Schema.String),
  links: Schema.Array(Schema.Struct({ url: Schema.String })),
});

const makePostStore = () =>
  createForm({
    schema: Post,
    defaults: { title: "", author: { name: "Ada" }, tags: ["a", "b"], links: [{ url: "" }] },
  });

describe("focus reads and writes through the deep $state proxy", () => {
  it("gets and sets nested values, typed, through Optic's copy-on-write", () => {
    const store = makePostStore();
    const name = store.root.key("author").key("name");
    expect(store.get(name)).toBe("Ada");
    store.set(name, "Grace");
    expect(store.data.author.name).toBe("Grace");
    expect(store.isDirtyAt(name)).toBe(true);
    store.set((lens) => lens.key("links").at(0).key("url"), "https://a.example");
    expect(store.data.links).toEqual([{ url: "https://a.example" }]);
    // Writing a fresh tree must not throw on the proxied containers it copies.
    expect(() => store.set((lens) => lens.key("tags").at(1), "z")).not.toThrow();
    expect(store.data.tags).toEqual(["a", "z"]);
  });

  it("leaves the data unchanged where an optional focus finds nothing", () => {
    const store = makePostStore();
    store.set((lens) => lens.key("tags").at(5), "never");
    store.set((lens) => lens.key("editor").defined().key("name"), "never");
    expect(store.data.tags).toEqual(["a", "b"]);
    expect(store.data.editor).toBeUndefined();
    expect(store.getOption((lens) => lens.key("tags").at(5))).toEqual(Option.none());
    expect(store.getOption((lens) => lens.key("tags").at(0))).toEqual(Option.some("a"));
  });
});

describe("field handles over focuses", () => {
  it("binds a typed value, name, errors and meta", () => {
    const store = createForm({
      schema: Schema.Struct({ author: Schema.Struct({ name: Schema.NonEmptyString }) }),
      defaults: { author: { name: "Ada" } },
    });
    const name = store.field((lens) => lens.key("author").key("name"));
    expect(name.name).toBe("author.name");
    expect(name.value).toBe("Ada");
    name.value = "";
    expect(store.data.author.name).toBe("");
    store.validate();
    expect(name.errors.length).toBeGreaterThan(0);
    expect(name.meta.isDirty).toBe(true);
    expect(name.constraints).toEqual(store.constraintAt((lens) => lens.key("author").key("name")));
    name.handleBlur();
    expect(name.meta.isBlurred).toBe(true);
    expect(name.meta.isTouched).toBe(true);
  });

  it("handles an array item through an optional focus with a fallback", () => {
    const store = makePostStore();
    const second = store.field((lens) => lens.key("tags").at(1).orElse(""));
    const missing = store.field((lens) => lens.key("tags").at(9).orElse(""));
    expect(second.name).toBe("tags[1]");
    expect(second.value).toBe("b");
    expect(missing.value).toBe("");
    second.value = "c";
    expect(store.data.tags).toEqual(["a", "c"]);
  });
});

describe("error access through focuses", () => {
  const errors = {
    _errors: ["Form-level"],
    author: { name: ["Required"] },
    tags: { _errors: ["Too few"], "1": ["Too short"] },
  };
  const hydrated = () =>
    createForm(
      makeFormState(
        { title: "", author: { name: "" }, tags: ["a", "b"], links: [] },
        { errors, isPosted: true },
      ),
      { schema: Post },
    );

  it("reads nested, array-item, array-level and form-level messages", () => {
    const store = hydrated();
    expect(store.errorsAt((lens) => lens.key("author").key("name"))).toEqual(["Required"]);
    expect(store.errorsAt((lens) => lens.key("tags").at(1))).toEqual(["Too short"]);
    expect(store.errorsAt((lens) => lens.key("tags"))).toEqual(["Too few"]);
    expect(store.errorsAt((lens) => lens.key("title"))).toEqual([]);
    expect(store.formErrors).toEqual(["Form-level"]);
    expect(store.errors).toEqual(errors);
    expect(store.serverErrors).toEqual(errors);
    expect(store.clientErrors).toEqual({});
  });

  it("summarises a section's messages", () => {
    const store = hydrated();
    // An integer key orders first in a JS object, so compare as a set.
    const under = store.errorsUnder((lens) => lens.key("tags"));
    expect(under).toHaveLength(2);
    expect(under).toContainEqual({ path: [], message: "Too few" });
    expect(under).toContainEqual({ path: [1], message: "Too short" });
    expect(store.hasErrorsAt((lens) => lens.key("author"))).toBe(true);
    expect(store.hasErrorsAt((lens) => lens.key("title"))).toBe(false);
    expect(store.visibleErrorsAt((lens) => lens.key("author").key("name"))).toEqual(["Required"]);
    expect(store.isValidatingAt((lens) => lens.key("title"))).toBe(false);
    expect(store.validateField((lens) => lens.key("author").key("name"))).toEqual([]);
  });
});

describe("array mutators over a focus", () => {
  it("appends, inserts, replaces, swaps, removes and clears", () => {
    const store = makePostStore();
    const tags = store.root.key("tags");
    store.append(tags, "c");
    expect(store.data.tags).toEqual(["a", "b", "c"]);
    store.insertItem(tags, 0, "z");
    expect(store.data.tags).toEqual(["z", "a", "b", "c"]);
    store.replaceItem(tags, 1, "y");
    expect(store.data.tags).toEqual(["z", "y", "b", "c"]);
    store.swap(tags, 0, 3);
    expect(store.data.tags).toEqual(["c", "y", "b", "z"]);
    store.removeItem(tags, 1);
    expect(store.data.tags).toEqual(["c", "b", "z"]);
    store.clearItems(tags);
    expect(store.data.tags).toEqual([]);
    expect(store.isDirtyAt(tags)).toBe(true);
  });

  it("derives a schema blank for an array's items", () => {
    const store = makePostStore();
    expect(store.blankItemAt((lens) => lens.key("tags"))).toBe("");
    expect(store.blankItemAt((lens) => lens.key("links"))).toEqual({ url: "" });
  });
});

describe("validators bound to focuses", () => {
  it("runs a typed sync validator on change, and a registered one dynamically", () => {
    const seen: Array<string> = [];
    const store = createForm(
      { schema: Post, defaults: { title: "", author: { name: "" }, tags: [], links: [] } },
      {
        validators: (lens) => [
          Validate.on(lens.key("title"), {
            onChange: (title) => {
              seen.push(title);
              return title.length >= 3 || "At least 3 characters";
            },
          }),
        ],
      },
    );
    store.set((lens) => lens.key("title"), "ab");
    expect(seen).toEqual(["ab"]);
    expect(store.errorsAt((lens) => lens.key("title"))).toEqual(["At least 3 characters"]);
    store.set((lens) => lens.key("title"), "abc");
    expect(store.errorsAt((lens) => lens.key("title"))).toEqual([]);

    store.setFieldValidators((lens) => lens.key("author").key("name"), {
      onBlur: (name) => name !== "" || "Required",
    });
    store.handleBlur((lens) => lens.key("author").key("name"));
    expect(store.errorsAt((lens) => lens.key("author").key("name"))).toEqual(["Required"]);
  });
});

describe("a mounted form handles each change once", () => {
  const rowsForm = Schema.Struct({
    title: Schema.String.check(Schema.isMinLength(3)),
    rows: Schema.Array(Schema.Struct({ name: Schema.String })),
  });

  it("validates in onChange mode as the user types, through set and through bound data", () => {
    const store = createForm(
      { schema: rowsForm, defaults: { title: "", rows: [] } },
      { mode: { validation: "onChange" } },
    );
    const action = store.enhance(mount());
    flushSync();

    store.set((lens) => lens.key("title"), "ab");
    flushSync();
    expect(store.visibleErrorsAt((lens) => lens.key("title"))).toHaveLength(1);

    store.data = { ...store.data, title: "abc" };
    flushSync();
    expect(store.visibleErrorsAt((lens) => lens.key("title"))).toEqual([]);
    expect(store.isValid).toBe(true);

    action.destroy();
  });

  it("keeps a field validator's message through the onChange validation of the same edit", () => {
    const store = createForm(
      { schema: rowsForm, defaults: { title: "", rows: [] } },
      {
        mode: { validation: "onChange" },
        validators: (lens) => [
          Validate.on(lens.key("title"), { onChange: (title) => title !== "taken" || "Taken" }),
        ],
      },
    );
    const action = store.enhance(mount());
    flushSync();

    store.set((lens) => lens.key("title"), "taken");
    flushSync();
    expect(store.visibleErrorsAt((lens) => lens.key("title"))).toEqual(["Taken"]);

    action.destroy();
  });

  it("keeps a row's server error on the row when another is inserted above it", () => {
    const store = createForm(
      makeFormState<typeof rowsForm.Type>(
        { title: "abc", rows: [{ name: "a" }, { name: "b" }, { name: "c" }] },
        { errors: { rows: { "1": { name: ["Taken"] } } }, isPosted: true },
      ),
      { schema: rowsForm },
    );
    const action = store.enhance(mount());
    flushSync();

    store.insertItem((lens) => lens.key("rows"), 0, { name: "z" });
    flushSync();
    expect(store.errorsUnder((lens) => lens.key("rows"))).toEqual([
      { path: [2, "name"], message: "Taken" },
    ]);

    action.destroy();
  });
});

describe("the validators' layer", () => {
  class Usernames extends Context.Service<
    Usernames,
    { readonly isTaken: (name: string) => Effect.Effect<boolean> }
  >()("test/Usernames") {}

  /** A form whose username is checked through a layer that logs its lifetime. */
  const mountForm = (isTaken: (name: string) => Effect.Effect<boolean>, log: Array<string>) => {
    const layer = Layer.effect(
      Usernames,
      Effect.acquireRelease(
        Effect.sync(() => {
          log.push("built");
          return { isTaken };
        }),
        () => Effect.sync(() => log.push("released")),
      ),
    );
    const store = createForm(
      { schema: Schema.Struct({ username: Schema.String }), defaults: { username: "" } },
      {
        layer,
        validators: (lens) => [
          Validate.on(lens.key("username"), {
            onChangeAsync: (name) =>
              Effect.flatMap(Usernames, (usernames) =>
                Effect.map(usernames.isTaken(name), (taken) => (taken ? "Taken" : undefined)),
              ),
          }),
        ],
      },
    );
    const node = document.createElement("form");
    return { store, enhance: () => store.enhance(node) };
  };

  it("is built once per mount, and released when the form unmounts", async () => {
    const log: Array<string> = [];
    const { store, enhance } = mountForm((name) => Effect.succeed(name === "ada"), log);
    const first = enhance();
    store.set((lens) => lens.key("username"), "ada");
    await vi.waitFor(() =>
      expect(store.errorsAt((lens) => lens.key("username"))).toEqual(["Taken"]),
    );
    store.set((lens) => lens.key("username"), "grace");
    await vi.waitFor(() => expect(store.errorsAt((lens) => lens.key("username"))).toEqual([]));
    expect(log).toEqual(["built"]);

    first.destroy();
    await vi.waitFor(() => expect(log).toEqual(["built", "released"]));

    const second = enhance();
    store.set((lens) => lens.key("username"), "ada");
    await vi.waitFor(() =>
      expect(store.errorsAt((lens) => lens.key("username"))).toEqual(["Taken"]),
    );
    second.destroy();
    await vi.waitFor(() => expect(log).toEqual(["built", "released", "built", "released"]));
  });

  it("outlives a validator still cleaning up after the unmount interrupts it", async () => {
    const log: Array<string> = [];
    const { store, enhance } = mountForm(
      () =>
        Effect.sync(() => log.push("checking")).pipe(
          Effect.andThen(Effect.never),
          Effect.onInterrupt(() =>
            Effect.delay(
              Effect.sync(() => log.push("cleaned up")),
              "5 millis",
            ),
          ),
        ),
      log,
    );
    const action = enhance();
    store.set((lens) => lens.key("username"), "ada");
    await vi.waitFor(() => expect(log).toEqual(["built", "checking"]));

    action.destroy();
    await vi.waitFor(() => expect(log).toEqual(["built", "checking", "cleaned up", "released"]));
  });
});
