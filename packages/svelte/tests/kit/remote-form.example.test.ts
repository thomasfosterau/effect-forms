// @vitest-environment happy-dom
/**
 * The form of `examples/Post.svelte` over the remote form in
 * `examples/posts.remote.ts`: posted as a browser without JavaScript would,
 * then driven as an enhanced page. Integration tests: the real component,
 * store and `remoteForm` over SvelteKit's own remote form code, without its
 * router or network (`app-server.stub.ts`).
 */
import * as Array from "effect/Array";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import { flushSync, mount, unmount } from "svelte";
import { afterEach, assert, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  client,
  during,
  inBrowser,
  requestStore,
  type RequestStore,
  serve,
  submitTo,
} from "./app-server.stub.ts";
import Post from "./examples/Post.svelte";
import type { PostProps, postStore } from "./examples/post.ts";
import { createPost as served, posts } from "./examples/posts.remote.ts";

type Store = ReturnType<typeof postStore>;

const id = "1a2b3c/createPost";
serve(id, served);

const cleanups: Array<() => void> = [];
const leave = () => {
  cleanups.splice(0).forEach((cleanup) => cleanup());
  document.body.replaceChildren();
};

const show = (remote: PostProps["remote"]): Store => {
  const stores: Array<Store> = [];
  const component = mount(Post, {
    target: document.body,
    props: { remote, onstore: (store: Store) => void stores.push(store) },
  });
  flushSync();
  cleanups.push(() => void unmount(component));
  assert(Array.isArrayNonEmpty(stores));
  return stores[0];
};

/** The page in a browser that runs JavaScript. */
const browse = () => {
  return show(inBrowser(id, served));
};

const inputOf = (field: string): HTMLInputElement => {
  const input = [...document.querySelectorAll("input")].find(
    ({ name }) => name.replace("b:", "") === `${field}/${id}`,
  );
  assert.instanceOf(input, HTMLInputElement);
  return input;
};
const formElement = (): HTMLFormElement => {
  const form = document.querySelector("form");
  assert.instanceOf(form, HTMLFormElement);
  return form;
};

const fill = (values: Readonly<Record<string, string>>) => {
  Record.toEntries(values).forEach(([field, value]) => {
    const input = inputOf(field);
    input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  flushSync();
};

/** The message shown under a field. */
const messageOf = (field: string) =>
  document.getElementById(inputOf(field).getAttribute("aria-describedby") ?? "")?.textContent;

const press = () =>
  formElement().dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true }));

const complete = { title: "Engines", "tags[0]": "maths", _passphrase: "sesame" };

beforeEach(() => {
  posts.length = 0;
  vi.clearAllMocks();
});
afterEach(leave);

/** The page for the request of `store`, which nothing drives once it is rendered. */
const render = (store: RequestStore) => {
  leave();
  during(store, () => show(served));
  const page = formElement().cloneNode(true);
  leave();
  document.body.replaceChildren(page);
};

/** Post the page's form as the browser would, then show the page that comes back. */
const post = async (values: Readonly<Record<string, string>>) => {
  fill(values);
  // The form has no file input, so its text entries are the whole of its body.
  const entries = Array.filter(
    [...new FormData(formElement())],
    (entry): entry is [string, string] => Predicate.isString(entry[1]),
  );
  const action = formElement().getAttribute("action") ?? "";
  expect(action).toBe(`?/remote=${id}`);
  const store = requestStore(
    new Request(`https://example.test/posts${action}`, {
      method: "POST",
      body: new URLSearchParams(entries),
    }),
  );
  await submitTo(store, served);
  render(store);
};

describe("without JavaScript", () => {
  beforeEach(() => render(requestStore(new Request("https://example.test/posts"))));

  it("answers a refused post with its messages and values, less the passphrase", async () => {
    await post({ ...complete, "tags[0]": "" });
    expect(messageOf("tags[0]")).toBe("Fill this in");
    expect(messageOf("title")).toBe("");
    expect(inputOf("title").value).toBe("Engines");
    expect(inputOf("_passphrase").value).toBe("");
    expect(posts).toEqual([]);
  });

  it("runs the command and redirects", async () => {
    await expect(post(complete)).rejects.toMatchObject({ status: 303, location: "/posts" });
    expect(posts).toEqual([{ title: "Engines", tags: ["maths"], isDraft: false }]);
  });
});

describe("with JavaScript", () => {
  it("posts the form through SvelteKit, which follows the redirect", async () => {
    const form = browse();
    fill(complete);
    expect(form.isTainted).toBe(true);
    press();
    await vi.waitFor(() => expect(form.isSubmitSuccessful).toBe(true));
    expect(client.goto).toHaveBeenCalledWith("/posts", { refreshAll: true });
    expect(posts).toEqual([{ title: "Engines", tags: ["maths"], isDraft: false }]);
    expect(form.isTainted).toBe(false);
  });

  it("posts a ticked checkbox, and stays when the command doesn't redirect", async () => {
    const form = browse();
    fill(complete);
    inputOf("isDraft").click();
    press();
    await vi.waitFor(() => expect(form.isSubmitSuccessful).toBe(true));
    expect(client.goto).not.toHaveBeenCalled();
    expect(client.refreshAll).toHaveBeenCalledOnce();
    expect(posts).toEqual([{ title: "Engines", tags: ["maths"], isDraft: true }]);
    expect(form.data.title).toBe("Engines");
  });

  it("shows what the schema refuses without sending it", async () => {
    const form = browse();
    fill({ title: "Engines", "tags[0]": "maths" });
    press();
    await vi.waitFor(() => expect(messageOf("_passphrase")).toBe("Fill this in"));
    expect(messageOf("title")).toBe("");
    expect(document.activeElement).toBe(inputOf("_passphrase"));
    expect(form.submitting).toBe(false);
    fill({ _passphrase: "sesame" });
    expect(messageOf("_passphrase")).toBe("");
    press();
    await vi.waitFor(() => expect(posts).toHaveLength(1));
  });

  it("puts a refinement's message and the command's on their fields", async () => {
    posts.push({ title: "Engines", tags: [], isDraft: true });
    const form = browse();
    fill(complete);
    press();
    await vi.waitFor(() => expect(messageOf("title")).toBe("Already used"));
    form.append((lens) => lens.key("tags"), "banned");
    flushSync();
    fill({ title: "Looms" });
    expect(messageOf("title")).toBe("");
    press();
    await vi.waitFor(() => expect(messageOf("tags[1]")).toBe("Not allowed"));
    expect(messageOf("tags[0]")).toBe("");
    expect(form.data.title).toBe("Looms");
    form.removeItem((lens) => lens.key("tags"), 0);
    flushSync();
    expect(messageOf("tags[0]")).toBe("Not allowed");
  });

  it("keeps each `for` instance apart", async () => {
    const createPost = inBrowser(id, served);
    const first = show(createPost.for("a"));
    const second = show(createPost.for("b"));
    expect(first.id).not.toBe(second.id);
    fill({ "tags[0]": "maths" });
    press();
    await vi.waitFor(() => expect(messageOf("title")).toBe("Fill this in"));
    expect(first.errorSummary).not.toEqual([]);
    expect(second.errorSummary).toEqual([]);
  });

  it("leaves an unexpected failure to SvelteKit's error page", async () => {
    const form = browse();
    vi.spyOn(posts, "push").mockImplementationOnce(() => {
      throw new TypeError("disk full");
    });
    fill(complete);
    press();
    await vi.waitFor(() => expect(client.set_nearest_error_page).toHaveBeenCalledOnce());
    expect(form.submitting).toBe(false);
  });
});
