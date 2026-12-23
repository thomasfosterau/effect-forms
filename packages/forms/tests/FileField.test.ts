import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { assert, describe, expect } from "vite-plus/test";
import { constraintsFromSchema, hasFileInput } from "../src/Constraints.ts";
import * as Controller from "../src/Controller.ts";
import * as Errors from "../src/Errors.ts";
import * as FileField from "../src/FileField.ts";
import * as Form from "../src/Form.ts";
import { formDataToObject, readInputs } from "../src/FormData.ts";
import type * as Path from "../src/Path.ts";
import * as Result from "../src/Result.ts";
import * as State from "../src/State.ts";

const png = new File(["12345"], "Me.PNG", { type: "image/png" });
const pdf = new File(["123"], "cv.pdf", { type: "application/pdf" });
const Json = Schema.fromJsonString(Schema.Unknown);
/** `value` after a trip through JSON. */
const overWire = (value: Path.FormValue) => Schema.decodeSync(Json)(Schema.encodeSync(Json)(value));

const get = <A, Message>(form: {
  readonly state: Controller.FormController<A, Message>["state"];
}) => SubscriptionRef.get(form.state);

/** What a browser posts for a file input with nothing chosen. */
const nothing = new File([], "", { type: "application/octet-stream" });

const Upload = Schema.Struct({
  avatar: Schema.optional(FileField.make({ accept: ["image/*"], maxSize: 4 })),
  attachments: FileField.many({ accept: [".pdf"], minItems: 1, maxItems: 2 }),
});
const uploadForm = Form.make(Upload, { defaults: { attachments: [] } });

const body = (entries: ReadonlyArray<readonly [string, File]>): FormData => {
  const data = new FormData();
  entries.forEach(([name, file]) => data.append(name, file));
  return data;
};

/** The errors of a form that posts `files` as its attachments. */
const errorsOf = (files: ReadonlyArray<File>) =>
  Effect.map(
    uploadForm.validate(body(files.map((file) => ["attachments", file] as const))),
    ({ errors }) => errors,
  );

describe("isMimeType", () => {
  it.each([
    [["image/png"], png, true],
    [["image/*"], png, true],
    [[".png"], png, true],
    [["image/png"], pdf, false],
    [["image/*", ".pdf"], pdf, true],
    [["text/plain"], new File([], "a.txt", { type: "text/plain;charset=utf-8" }), true],
    [["image/*"], new File([], "unknown"), false],
  ])("accept %j", (accept, file, isAccepted) => {
    expect(Schema.is(Schema.File.check(FileField.isMimeType(accept)))(file)).toBe(isAccepted);
  });
});

describe("a file field", () => {
  it("derives the input's attributes", () => {
    expect(constraintsFromSchema(Upload)).toEqual({
      avatar: { type: "file", accept: "image/*", required: false },
      attachments: { type: "file", accept: ".pdf", multiple: true, required: true },
    });
  });

  it.effect("rejects a file of another type or over the size", () =>
    Effect.gen(function* () {
      const state = yield* uploadForm.validate(
        body([
          ["avatar", png],
          ["attachments", pdf],
          ["attachments", png],
        ]),
      );
      assert.deepStrictEqual(
        Errors.getError(state.errors, ["avatar"]),
        Option.some(["Expected a file of at most 4 bytes"]),
      );
      assert.deepStrictEqual(
        Errors.getError(state.errors, ["attachments"]),
        Option.some(["Me.PNG: expected a file of type .pdf"]),
      );
    }),
  );

  it.effect("rejects too few and too many files", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* errorsOf([nothing]), {
        attachments: ["Expected at least 1 file"],
      });
      assert.deepStrictEqual(yield* errorsOf([pdf, pdf, pdf]), {
        attachments: ["Expected at most 2 files"],
      });
    }),
  );

  it.effect("uses the messages it is given", () =>
    Effect.gen(function* () {
      const form = Form.make(
        Schema.Struct({
          cv: Schema.optional(
            FileField.make({ accept: [".pdf"], messages: { accept: "Choose a PDF" } }),
          ),
        }),
        { defaults: {} },
      );
      const state = yield* form.validate(body([["cv", png]]));
      assert.deepStrictEqual(state.errors, { cv: ["Choose a PDF"] });
    }),
  );
});

describe("file inputs in a posted body", () => {
  it("reads one chosen file as a list where the schema has one", () => {
    expect(formDataToObject(body([["attachments", pdf]]), Upload)).toEqual({ attachments: [pdf] });
  });

  it("reads an input with nothing chosen as absent, or as an empty list", () => {
    const empty = body([
      ["avatar", nothing],
      ["attachments", nothing],
    ]);
    expect(formDataToObject(empty, Upload)).toStrictEqual({ attachments: [] });
    expect(formDataToObject(empty)).toStrictEqual({});
  });

  it("wraps one posted value only where nothing but a list would do", () => {
    const Tags = Schema.Struct({
      tags: Schema.Array(Schema.String),
      either: Schema.Union([Schema.String, Schema.Array(Schema.String)]),
    });
    expect(formDataToObject(new URLSearchParams({ tags: "a", either: "b" }), Tags)).toEqual({
      tags: ["a"],
      either: "b",
    });
  });
});

describe("readInputs on a file field", () => {
  it("reads anything but a file as none chosen", () => {
    const { name, size, type } = FileField.describe(png);
    [{ avatar: "" }, { avatar: null }, { avatar: { name, size, type } }].forEach((data) =>
      expect(readInputs({ ...data, attachments: [] }, Upload)).toStrictEqual({ attachments: [] }),
    );
    expect(readInputs({ avatar: png, attachments: [] }, Upload)).toEqual({
      avatar: png,
      attachments: [],
    });
  });
});

type Resume = { readonly cv?: File };

describe("files in a form state", () => {
  const sent = { title: "CV", avatar: png, rows: [{ file: pdf }], attachments: [pdf, png] };

  it("become descriptors", () => {
    const { data } = State.withoutFiles(State.make(sent));
    expect(data).toEqual({
      title: "CV",
      avatar: { name: "Me.PNG", size: 5, type: "image/png" },
      rows: [{ file: { name: "cv.pdf", size: 3, type: "application/pdf" } }],
      attachments: [
        { name: "cv.pdf", size: 3, type: "application/pdf" },
        { name: "Me.PNG", size: 5, type: "image/png" },
      ],
    });
    expect(overWire(data)).toEqual(data);
  });

  it("are kept over an answer that has none", () => {
    const { title: _, ...files } = sent;
    const answered = { ...FileField.describeFiles(files), title: "New" };
    expect(FileField.keepFiles<Path.FormValue>(answered, sent)).toEqual({
      ...sent,
      title: "New",
    });
    expect(
      FileField.keepFiles<Path.FormValue>({ title: "New", attachments: [] }, sent),
    ).toMatchObject({
      avatar: png,
      attachments: [pdf, png],
    });
    expect(FileField.keepFiles<Path.FormValue>({ avatar: pdf }, sent)).toMatchObject({
      avatar: pdf,
    });
  });

  it.effect("stay in the form when the server refuses it, and go when it accepts", () =>
    Effect.gen(function* () {
      const blank: Resume = {};
      const form = yield* Controller.make<Resume, string>(State.make<Resume, string>({ cv: pdf }));
      const refused = State.invalid<Resume, string>(blank, { isPosted: true });
      yield* form.submit(Effect.succeed(Result.failure(refused)));
      assert.strictEqual((yield* get(form)).data.cv, pdf);
      yield* form.dispatch(Controller.hydrate(refused));
      assert.strictEqual((yield* get(form)).data.cv, pdf);
      yield* form.submit(Effect.succeed(Result.success(State.valid<Resume, string>(blank))));
      assert.isUndefined((yield* get(form)).data.cv);
    }),
  );
});

describe("hasFileInput", () => {
  it("finds a file input at any depth", () => {
    const nested = Schema.Struct({ rows: Schema.Array(Schema.Struct({ scan: Schema.File })) });
    expect(hasFileInput(constraintsFromSchema(nested))).toBe(true);
    expect(hasFileInput(constraintsFromSchema(Schema.Struct({ type: Schema.String })))).toBe(false);
  });
});
