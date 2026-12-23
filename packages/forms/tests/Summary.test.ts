import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";
import * as Errors from "../src/Errors.ts";
import type { FormPath } from "../src/Issues.ts";
import * as Path from "../src/Path.ts";
import * as Summary from "../src/Summary.ts";

const Order = Schema.Struct({
  title: Schema.String,
  tags: Schema.Array(Schema.String.annotate({ title: "Tag" })),
  author: Schema.optional(Schema.Struct({ name: Schema.String, email: Schema.String })),
  qty: Schema.Record(Schema.String, Schema.String),
});

const errorsAt = (...paths: ReadonlyArray<FormPath>) =>
  Errors.issuesToErrors(paths.map((path) => ({ path, message: `bad ${Path.toString(path)}` })));

const names = (errors: Errors.FormErrors, options: Partial<Summary.SummaryOptions> = {}) =>
  Summary.make(errors, { id: "order", schema: Order, ...options }).map((entry) => entry.name);

describe("Summary.make", () => {
  it("lists fields in schema order, a branch before its children and unknown fields last", () => {
    const errors = errorsAt(
      ["other"],
      ["author", "email"],
      ["author", "name"],
      ["tags", 10],
      ["tags", 2],
      ["tags"],
      ["title"],
      ["author"],
    );
    expect(names(errors)).toEqual([
      "title",
      "tags",
      "tags[2]",
      "tags[10]",
      "author",
      "author.name",
      "author.email",
      "other",
    ]);
  });

  it("names a record's numeric key as a key, matching the field's own id", () => {
    const [entry] = Summary.make(errorsAt(["qty", "1042"]), { id: "order", schema: Order });
    expect(entry?.name).toBe("qty.1042");
    expect(entry?.fieldId).toBe(Summary.fieldId("order", ["qty", "1042"]));
  });

  it("gives each message its own line, and leaves the form's own messages out", () => {
    const errors = Errors.issuesToErrors([
      { path: [], message: "Conflict" },
      { path: ["title"], message: "Too short" },
      { path: ["title"], message: "Taken" },
    ]);
    expect(Summary.make(errors, { id: "order" }).map((entry) => entry.message)).toEqual([
      "Too short",
      "Taken",
    ]);
  });

  it("keeps only the visible paths", () => {
    const errors = errorsAt(["title"], ["tags", 0]);
    expect(names(errors, { isVisible: (path) => path[0] === "tags" })).toEqual(["tags[0]"]);
  });
});

describe("Summary labels and ids", () => {
  it("prefers a given label, then the schema's title, then the name", () => {
    const options = { schema: Order, labels: { "tags[0]": "First tag" } };
    expect(Summary.labelOf(["tags", 0], options)).toBe("First tag");
    expect(Summary.labelOf(["tags", 1], options)).toBe("Tag");
    expect(Summary.labelOf(["author", "name"], options)).toBe("author.name");
  });

  it("keeps whitespace out of ids", () => {
    expect(Summary.errorsId("my form", ["qty", "blue shirt"])).toBe(
      "my_form-qty.blue_shirt-errors",
    );
  });
});
