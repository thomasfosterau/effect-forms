// @vitest-environment happy-dom
/**
 * File fields on a mounted component: `form.files`, the form's encoding, and
 * the check before an upload. Integration tests over a stubbed transport.
 */
import { type Path, Result, State } from "@thomasfosterau/effect-forms";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import { flushSync, mount, unmount } from "svelte";
import { afterEach, assert, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { enhanceForm } from "../src/kit/Enhance.ts";
import Upload from "./fixtures/Upload.svelte";
import { blank, type UploadProps, type UploadStore } from "./fixtures/upload.ts";

const png = new File(["1234"], "me.png", { type: "image/png" });
const pdf = new File(["12"], "cv.pdf", { type: "application/pdf" });

/** happy-dom's `File` isn't one Node's `structuredClone` can copy, as a browser's copies its own. */
const nativeClone = globalThis.structuredClone;
const cloneWithFiles = (value: Path.FormValue): Path.FormValue => {
  if (value instanceof File) return value;
  if (Array.isArray(value)) return value.map(cloneWithFiles);
  return Predicate.isObject(value) ? Record.map({ ...value }, cloneWithFiles) : nativeClone(value);
};
beforeEach(() => void vi.stubGlobal("structuredClone", cloneWithFiles));

const cleanups: Array<() => void> = [];

afterEach(() => {
  cleanups.splice(0).forEach((cleanup) => cleanup());
  document.body.innerHTML = "";
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const mountUpload = (props: Omit<UploadProps, "onstore"> = {}) => {
  const stores: Array<UploadStore> = [];
  const component = mount(Upload, {
    target: document.body,
    props: { ...props, onstore: (store: UploadStore) => stores.push(store) },
  });
  flushSync();
  cleanups.push(() => void unmount(component));
  const [store] = stores;
  assert.isDefined(store);
  const form = document.querySelector("form");
  assert.isNotNull(form);
  return { store, form };
};

const inputOf = (name: string): HTMLInputElement => {
  const input = document.querySelector(`[name="${name}"]`);
  assert.instanceOf(input, HTMLInputElement);
  return input;
};

/** Choose `files` in the input named `name`, as the user does. */
const choose = (name: string, files: ReadonlyArray<File>) => {
  const transfer = new DataTransfer();
  files.forEach((file) => transfer.items.add(file));
  const input = inputOf(name);
  input.files = transfer.files;
  input.dispatchEvent(new Event("change", { bubbles: true }));
  flushSync();
};

const namesIn = (name: string) => Array.from(inputOf(name).files ?? [], (file) => file.name);

describe("form.files", () => {
  it("puts the chosen files in the data: one for a single field, a list for a multiple one", () => {
    const { store } = mountUpload();
    choose("avatar", [png]);
    choose("attachments", [pdf]);
    expect(store.data.avatar).toBe(png);
    expect(store.data.attachments).toEqual([pdf]);
    choose("avatar", []);
    expect(store.data.avatar).toBeUndefined();
  });

  it("puts what the data holds in the input", () => {
    const { store } = mountUpload();
    choose("attachments", [pdf, png]);
    const files = store.files((lens) => lens.key("attachments"));
    files.value = files.value.slice(1);
    flushSync();
    expect(namesIn("attachments")).toEqual(["me.png"]);
    store.reset();
    flushSync();
    expect(namesIn("attachments")).toEqual([]);
  });

  it("keeps the chosen files when the server refuses the form", async () => {
    const refused = State.invalid<typeof blank, string>(blank, {
      errors: { attachments: ["Try again"] },
      isPosted: true,
    });
    const { store } = mountUpload({
      options: { submit: async () => Result.failure<typeof blank, string>(refused) },
    });
    choose("attachments", [pdf]);
    document.querySelector("button")?.click();
    await vi.waitFor(() => expect(store.errors).toEqual({ attachments: ["Try again"] }));
    flushSync();
    expect(namesIn("attachments")).toEqual(["cv.pdf"]);
  });
});

describe("checking files before an upload", () => {
  it("refuses a wrong type and an oversize file", () => {
    const { store } = mountUpload();
    choose("avatar", [new File(["12345678901"], "big.png", { type: "image/png" })]);
    choose("attachments", [png]);
    expect(store.validate()).toBe(false);
    expect(store.errorsAt((lens) => lens.key("avatar"))).toEqual([
      "Expected a file of at most 10 bytes",
    ]);
    expect(store.errorsAt((lens) => lens.key("attachments"))).toEqual([
      "me.png: expected a file of type .pdf",
    ]);
  });
});

describe("the form's encoding", () => {
  it("is multipart where there are file inputs, through props and enhanceForm", () => {
    const { store, form } = mountUpload();
    expect(form.enctype).toBe("multipart/form-data");
    expect(enhanceForm(store).enctype).toBe("multipart/form-data");
  });

  it("is set on a form that names none, and warned about on one that names another", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const { store } = mountUpload();
    const bare = document.createElement("form");
    cleanups.push(store.enhance(bare).destroy);
    expect(bare.enctype).toBe("multipart/form-data");
    expect(log).not.toHaveBeenCalled();
    mountUpload({ attributes: { enctype: "text/plain" } });
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining("WARN"),
      expect.stringContaining("multipart/form-data"),
    );
  });
});
