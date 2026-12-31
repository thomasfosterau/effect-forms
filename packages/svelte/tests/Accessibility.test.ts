// @vitest-environment happy-dom
/**
 * `field.attrs`, `form.errorSummary` and the move to the errors after a failed
 * submission, on a mounted component. Integration tests: a real component and
 * store over a stubbed transport.
 */
import { svelte } from "@sveltejs/vite-plugin-svelte";
import { Result, State } from "@thomasfosterau/effect-forms";
import * as Predicate from "effect/Predicate";
import { flushSync, hydrate, mount, tick, unmount } from "svelte";
import { afterEach, assert, describe, expect, it, vi } from "vite-plus/test";
import { createServer } from "vite-plus";
import Signup from "./fixtures/Signup.svelte";
import { blank, type SignupProps, type SignupStore } from "./fixtures/signup.ts";

const rejection = Result.failure<typeof blank, string>(
  State.invalid(blank, {
    errors: { author: { name: ["Too short"] }, email: ["Required"] },
    isPosted: true,
  }),
);

const cleanups: Array<() => void> = [];
const cleanUp = () => cleanups.splice(0).forEach((cleanup) => cleanup());

afterEach(() => {
  cleanUp();
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

const query = (selector: string): HTMLElement => {
  const element = document.querySelector(selector);
  assert.instanceOf(element, HTMLElement, `no ${selector}`);
  return element;
};

/** The input named `name`. */
const inputOf = (name: string): HTMLInputElement => {
  const input = query(`[name="${name}"]`);
  assert.instanceOf(input, HTMLInputElement);
  return input;
};

const mountForm = (options: NonNullable<SignupProps["options"]> = {}) => {
  const stores: Array<SignupStore> = [];
  const scrolls: Array<{ readonly id: string; readonly behavior: unknown }> = [];
  vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(function scroll(
    this: HTMLElement,
    arg,
  ) {
    scrolls.push({ id: this.id, behavior: Predicate.isObject(arg) ? arg.behavior : arg });
  });
  const component = mount(Signup, {
    target: document.body,
    props: { options, onstore: (store: SignupStore) => stores.push(store) },
  });
  // Attach the submit handler, which is an effect.
  flushSync();
  cleanups.push(() => void unmount(component));
  const [store] = stores;
  assert.isDefined(store);
  return { store, scrolls };
};

/** Click the submit button, then wait for the submission to settle. */
const submit = async (store: SignupStore) => {
  query("button").click();
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(store.submitting).toBe(false);
  await tick();
};

/** Wait for focus to reach the element with `id`. */
const focused = (id: string) => vi.waitFor(() => expect(document.activeElement?.id).toBe(id));

describe("field attributes", () => {
  it("ties an input to its messages, and marks it invalid only once they show", async () => {
    const { store } = mountForm();
    const name = inputOf("author.name");
    expect(name.id).toBe("signup-author.name");
    expect(name.type).toBe("text");
    expect(name.required).toBe(true);
    expect(name.getAttribute("minlength")).toBe("2");
    expect(name.getAttribute("aria-describedby")).toBe("signup-author.name-errors");
    store.validate();
    await tick();
    expect(name.hasAttribute("aria-invalid")).toBe(false);

    store.setServerState(blank, { author: { name: ["Too short"] } });
    await tick();
    expect(name.getAttribute("aria-invalid")).toBe("true");
    expect(document.getElementById("signup-author.name-errors")?.textContent).toBe("Too short");
    store.field((lens) => lens.key("author").key("name")).value = "Ada";
    await tick();
    expect(name.hasAttribute("aria-invalid")).toBe(false);
  });

  it("doesn't require a checkbox to be ticked", () => {
    mountForm();
    expect(inputOf("hasAccepted").required).toBe(false);
  });

  it("marks a field blurred through the spread handler", () => {
    const { store } = mountForm({ mode: { validation: "onBlur" } });
    inputOf("email").dispatchEvent(new FocusEvent("blur"));
    expect(store.field((lens) => lens.key("email")).meta).toMatchObject({
      isBlurred: true,
      status: "Invalid",
    });
  });
});

describe("a failed submission", () => {
  it("focuses the first invalid field in the document, and links each error in schema order", async () => {
    const { store, scrolls } = mountForm({ submit: async () => rejection });
    await submit(store);
    await focused("signup-email");
    expect(scrolls).toEqual([{ id: "signup-email", behavior: "auto" }]);
    const links = [...document.querySelectorAll("a")];
    expect(links.map((link) => [link.getAttribute("href"), link.textContent])).toEqual([
      ["#signup-author.name", "Your name: Too short"],
      ["#signup-email", "email: Required"],
    ]);
  });

  it("focuses and announces the summary", async () => {
    const { store, scrolls } = mountForm({
      submit: async () => rejection,
      focusOnError: "summary",
      scrollToError: "smooth",
    });
    await submit(store);
    await focused("signup-error-summary");
    expect(document.activeElement?.getAttribute("role")).toBe("alert");
    expect(scrolls).toEqual([{ id: "signup-error-summary", behavior: "smooth" }]);
  });

  it("leaves focus and scroll alone when told to", async () => {
    const { store, scrolls } = mountForm({ submit: async () => rejection, focusOnError: false });
    const before = document.activeElement;
    await submit(store);
    expect(store.errorSummary).toHaveLength(2);
    expect(document.activeElement).toBe(before);
    expect(scrolls).toEqual([]);
  });

  it("focuses without scrolling, or scrolls without focusing", async () => {
    const still = mountForm({ submit: async () => rejection, scrollToError: false });
    await submit(still.store);
    await focused("signup-email");
    expect(still.scrolls).toEqual([]);
    cleanUp();

    const scrolling = mountForm({
      submit: async () => rejection,
      focusOnError: false,
      scrollToError: "auto",
    });
    const before = document.activeElement;
    await submit(scrolling.store);
    expect(document.activeElement).toBe(before);
    expect(scrolling.scrolls).toEqual([{ id: "signup-email", behavior: "auto" }]);
  });

  it("shows the errors of a submission cancelled because the form is invalid", async () => {
    const send = vi.fn<() => Promise<typeof rejection>>(async () => rejection);
    const stores: Array<SignupStore> = [];
    const { store } = mountForm({
      submit: send,
      onSubmit: ({ cancel }) => {
        if (stores[0]?.validate() === false) cancel();
      },
    });
    stores.push(store);
    await submit(store);
    expect(send).not.toHaveBeenCalled();
    expect(store.submissionAttempts).toBe(0);
    expect(store.field((lens) => lens.key("email")).visibleErrors).toHaveLength(1);
    await focused("signup-email");
  });

  it.each([
    ["a field", { email: ["Already registered"] }],
    ["the form", { _errors: ["Try again"] }],
  ])("sends again after the server reported an error on %s", async (_, errors) => {
    const filled = { ...blank, author: { name: "Ada" }, email: "ada@example.test" };
    const refusal = Result.failure<typeof blank, string>(
      State.invalid(filled, { errors, isPosted: true }),
    );
    const send = vi.fn<() => Promise<typeof refusal>>(async () => refusal);
    const stores: Array<SignupStore> = [];
    const { store } = mountForm({
      submit: send,
      onSubmit: ({ cancel }) => {
        if (stores[0]?.validate() === false) cancel();
      },
    });
    stores.push(store);
    store.data = filled;
    await submit(store);
    expect(store.isValid).toBe(false);
    await submit(store);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("stays put when the submission is cancelled for another reason, or answers an error", async () => {
    const cancelled = mountForm({ onSubmit: ({ cancel }) => cancel() });
    const before = document.activeElement;
    await submit(cancelled.store);
    expect(cancelled.store.isPosted).toBe(false);
    expect(document.activeElement).toBe(before);
    cleanUp();

    const answers = [rejection, Result.errorResult<typeof blank, string>("Down")];
    const faulty = mountForm({ submit: async () => answers.shift() ?? rejection });
    await submit(faulty.store);
    query("button").focus();
    await submit(faulty.store);
    expect(document.activeElement?.localName).toBe("button");
  });
});

const ids = () => [...document.querySelectorAll("[id]")].map((element) => element.id);

describe("server rendering", () => {
  it("renders the ids the browser hydrates to", async () => {
    const server = await createServer({
      configFile: false,
      root: `${import.meta.dirname}/..`,
      logLevel: "error",
      server: { middlewareMode: true, ws: false, watch: null },
      optimizeDeps: { noDiscovery: true },
      plugins: [svelte({ configFile: false })],
    });
    cleanups.push(() => void server.close());
    const { render } = await server.ssrLoadModule("svelte/server");
    const page = await server.ssrLoadModule("/tests/fixtures/Signup.svelte");
    const { body } = render(page["default"]);
    document.body.innerHTML = body;
    const rendered = ids();
    expect(rendered).toEqual([
      "signup-email",
      "signup-email-errors",
      "signup-author.name",
      "signup-author.name-errors",
      "signup-hasAccepted",
    ]);
    const input = query("#signup-email");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const component = hydrate(Signup, { target: document.body });
    cleanups.push(() => void unmount(component));
    await tick();
    expect(ids()).toEqual(rendered);
    expect(query("#signup-email")).toBe(input);
    expect(warn).not.toHaveBeenCalled();
  });
});
