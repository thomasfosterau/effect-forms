// @vitest-environment happy-dom
/**
 * The two-step form of `examples/join.page.server.ts`, posted a step at a time
 * as a browser without JavaScript would (each page is mounted afresh from what
 * the action answered, and its `<form>`'s own fields are the next body), then
 * driven as an enhanced page. Integration tests: the real component, store and
 * action over a stubbed `$app/forms`.
 */
import * as Array from "effect/Array";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import { flushSync, mount, unmount } from "svelte";
import { afterEach, assert, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { enhanced } from "./app-forms.stub.ts";
import Join from "./examples/Join.svelte";
import { actions, members } from "./examples/join.page.server.ts";
import type { JoinProps, joinStore } from "./examples/join.ts";
import { post as postRequest, requestEvent } from "./fixtures.ts";

const cleanups: Array<() => void> = [];
const leave = () => cleanups.splice(0).forEach((cleanup) => cleanup());

/** Show the page as SvelteKit renders it with `props`. */
const visit = (props: JoinProps = {}) => {
  leave();
  const component = mount(Join, { target: document.body, props });
  flushSync();
  cleanups.push(() => void unmount(component));
};

const formElement = (): HTMLFormElement => {
  const form = document.querySelector("form");
  assert.instanceOf(form, HTMLFormElement);
  return form;
};

const inputOf = (name: string): HTMLInputElement => {
  const input = [...document.querySelectorAll("input")].find((each) => each.name === name);
  assert.instanceOf(input, HTMLInputElement);
  return input;
};

const visible = () =>
  [...document.querySelectorAll("input:not([type=hidden])")].map((input) =>
    input.getAttribute("name"),
  );

const fill = (values: Readonly<Record<string, string>>) =>
  Record.toEntries(values).forEach(([name, value]) => {
    const input = inputOf(name);
    input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });

/** The message shown under the field called `name`. */
const messageOf = (name: string) =>
  document.getElementById(inputOf(name).getAttribute("aria-describedby") ?? "")?.textContent;

/** Post the page's form as the browser would, then show the page that comes back. */
const post = async (values: Readonly<Record<string, string>>) => {
  fill(values);
  // The form has no file input, so its text entries are the whole of its body.
  const entries = Array.filter(
    [...new FormData(formElement())],
    (entry): entry is [string, string] => Predicate.isString(entry[1]),
  );
  const answer = await actions.default(requestEvent(postRequest(Record.fromEntries(entries)), {}));
  const isFailure = "status" in answer;
  visit({ form: isFailure ? answer.data : answer });
  return isFailure ? answer.status : 200;
};

beforeEach(() => {
  members.length = 0;
  enhanced.length = 0;
});
afterEach(leave);

const about = { email: "ada@example.test", "interests[0]": "engines" };
const account = { name: "Ada", password: "secret", confirmPassword: "secret" };

describe("a two-step form without JavaScript", () => {
  it("goes through both steps to the command, carrying the first step's values", async () => {
    visit();
    expect(await post(about)).toBe(200);
    expect(visible()).toEqual(["name", "password", "confirmPassword"]);
    expect(messageOf("name")).toBe("");
    await expect(post(account)).rejects.toMatchObject({
      status: 303,
      location: "/welcome?email=ada%40example.test",
    });
    expect(members).toEqual([{ email: "ada@example.test", interests: ["engines"], name: "Ada" }]);
  });

  it("shows a step again with its errors and what was typed", async () => {
    visit();
    expect(await post({ ...about, email: "" })).toBe(400);
    expect(messageOf("email")).toBe("Fill this in");
    await post(about);
    expect(await post({ ...account, confirmPassword: "other" })).toBe(400);
    expect(messageOf("confirmPassword")).toBe("Passwords must match");
    expect(inputOf("name").value).toBe("Ada");
    expect(inputOf("password").value).toBe("");
  });

  it("returns to the step whose field the command refused", async () => {
    members.push({ email: about.email, interests: [], name: "Someone" });
    visit();
    await post(about);
    expect(await post(account)).toBe(409);
    expect(inputOf("email").value).toBe(about.email);
    expect(messageOf("email")).toBe("Already used");
  });
});

/** Submit through `enhanceForm`, answering whether the request was cancelled. */
const submit = async () => {
  const cancel = vi.fn<() => void>();
  const last = enhanced.at(-1);
  assert.isDefined(last);
  await last.submit({
    action: new URL("https://example.test/join"),
    formData: new FormData(formElement()),
    formElement: formElement(),
    controller: new AbortController(),
    submitter: null,
    cancel,
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  flushSync();
  return Array.isReadonlyArrayNonEmpty(cancel.mock.calls);
};

describe("the same form enhanced", () => {
  it("validates a step in the browser, moving to its first error or to the next step", async () => {
    visit();
    expect(await submit()).toBe(true);
    expect(document.activeElement).toBe(inputOf("email"));
    expect(messageOf("email")).toBe("Fill this in");
    fill(about);
    expect(await submit()).toBe(true);
    expect(visible()).toEqual(["name", "password", "confirmPassword"]);
    expect(await submit()).toBe(false);
  });

  it("goes back and forth without losing a value, and restores its step from a snapshot", async () => {
    const stores: Array<ReturnType<typeof joinStore>> = [];
    visit({ onstore: (store) => stores.push(store) });
    fill(about);
    await submit();
    fill({ ...account, confirmPassword: "other" });
    const [store] = stores;
    assert.isDefined(store);
    expect(await store.next()).toBe(false);
    flushSync();
    expect(store.stepErrors("account").map(({ message }) => message)).toEqual([
      "Passwords must match",
    ]);
    expect(store.stepErrors("about")).toEqual([]);
    document.querySelector<HTMLButtonElement>("button[type=button]")?.click();
    flushSync();
    expect(inputOf("email").value).toBe(about.email);
    // A field of the step out of sight has no input for the summary to link to.
    expect(store.errorSummary).toEqual([]);
    await submit();
    const snapshot = store.capture();
    visit({ onstore: (next) => stores.push(next) });
    stores[1]?.restore(snapshot);
    flushSync();
    expect(inputOf("name").value).toBe("Ada");
    expect(new FormData(formElement()).get("email")).toBe(about.email);
  });
});
