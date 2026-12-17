import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";
import { formDataToObject, parseFieldPath } from "../src/FormData.ts";

describe("parseFieldPath", () => {
  it("parses dot notation", () => {
    expect(parseFieldPath("author.name")).toEqual(["author", "name"]);
  });

  it("parses bracket notation", () => {
    expect(parseFieldPath("author[name]")).toEqual(["author", "name"]);
    expect(parseFieldPath("tags[0]")).toEqual(["tags", "0"]);
    expect(parseFieldPath("a[b][c]")).toEqual(["a", "b", "c"]);
  });

  it("parses the append form as an empty trailing token", () => {
    expect(parseFieldPath("tags[]")).toEqual(["tags", ""]);
  });

  it("mixes dot and bracket", () => {
    expect(parseFieldPath("a.b[0].c")).toEqual(["a", "b", "0", "c"]);
  });
});

describe("formDataToObject", () => {
  it("builds a flat object", () => {
    const fd = new URLSearchParams({ title: "Hello", body: "World" });
    expect(formDataToObject(fd)).toEqual({ title: "Hello", body: "World" });
  });

  it("nests dot/bracket paths", () => {
    const fd = new URLSearchParams();
    fd.append("author.name", "Ada");
    fd.append("author[email]", "ada@example.com");
    expect(formDataToObject(fd)).toEqual({ author: { name: "Ada", email: "ada@example.com" } });
  });

  it("builds arrays from indexed keys", () => {
    const fd = new URLSearchParams();
    fd.append("tags[0]", "a");
    fd.append("tags[1]", "b");
    const out = formDataToObject(fd);
    expect(out.tags).toEqual(["a", "b"]);
  });

  it("builds arrays from append keys", () => {
    const fd = new URLSearchParams();
    fd.append("tags[]", "a");
    fd.append("tags[]", "b");
    expect(formDataToObject(fd).tags).toEqual(["a", "b"]);
  });

  it("collapses repeated bare keys into an array", () => {
    const fd = new URLSearchParams();
    fd.append("colour", "red");
    fd.append("colour", "blue");
    expect(formDataToObject(fd).colour).toEqual(["red", "blue"]);
  });

  it("builds nested arrays of objects", () => {
    const fd = new URLSearchParams();
    fd.append("authors[0].name", "Ada");
    fd.append("authors[0].role", "lead");
    fd.append("authors[1].name", "Linus");
    expect(formDataToObject(fd).authors).toEqual([
      { name: "Ada", role: "lead" },
      { name: "Linus" },
    ]);
  });

  it("compacts gapped indexes in index order", () => {
    const out = formDataToObject(
      new URLSearchParams([
        ["items[2].name", "c"],
        ["items[0].name", "a"],
        ["items[]", "appended"],
      ]),
    );
    expect(out.items).toEqual([{ name: "a" }, { name: "c" }, "appended"]);
  });

  it("keeps a node mixing indexes and names as an object", () => {
    const out = formDataToObject(
      new URLSearchParams([
        ["a[0]", "x"],
        ["a.name", "y"],
      ]),
    );
    expect(out).toEqual({ a: { "0": "x", name: "y" } });
  });

  it("collects a repeated indexed name like a repeated bare one", () => {
    const out = formDataToObject(
      new URLSearchParams([
        ["sel[0]", "x"],
        ["sel[0]", "y"],
      ]),
    );
    expect(out).toEqual({ sel: [["x", "y"]] });
  });

  it("keeps numeric keys where the schema expects a record", () => {
    const schema = Schema.Struct({
      qty: Schema.Record(Schema.String, Schema.String),
      lines: Schema.optional(
        Schema.Array(Schema.Struct({ ids: Schema.Record(Schema.String, Schema.String) })),
      ),
    });
    const out = formDataToObject(
      new URLSearchParams([
        ["qty[1042]", "3"],
        ["qty[7]", "1"],
        ["lines[3].ids[5]", "x"],
      ]),
      schema,
    );
    expect(out).toEqual({ qty: { "1042": "3", "7": "1" }, lines: [{ ids: { "5": "x" } }] });
  });

  it("accepts entry iterables directly", () => {
    expect(
      formDataToObject([
        ["a", "1"],
        ["b", "2"],
      ]),
    ).toEqual({ a: "1", b: "2" });
  });
});

describe("formDataToObject on hostile field names", () => {
  const prototypePaths = [
    "__proto__.polluted",
    "__proto__[polluted]",
    "constructor.prototype.polluted",
    "constructor[prototype][polluted]",
    "a.__proto__.polluted",
    "a[constructor][prototype][polluted]",
  ];

  it.each(prototypePaths)("drops %s without touching Object.prototype", (name) => {
    const out = formDataToObject(
      new URLSearchParams([
        [name, "yes"],
        ["kept", "1"],
      ]),
    );
    expect(out).toEqual({ kept: "1" });
    expect(Object.prototype).not.toHaveProperty("polluted");
    expect({}).not.toHaveProperty("polluted");
  });

  it("never descends into an inherited member", () => {
    const out = formDataToObject(
      new URLSearchParams([
        ["toString.polluted", "yes"],
        ["hasOwnProperty[polluted]", "yes"],
      ]),
    );
    expect(Object.prototype).not.toHaveProperty(["toString", "polluted"]);
    expect(Object.prototype).not.toHaveProperty(["hasOwnProperty", "polluted"]);
    expect(out).toEqual({ toString: { polluted: "yes" }, hasOwnProperty: { polluted: "yes" } });
  });

  it("treats an inherited name as a fresh bare key, not a repeat", () => {
    expect(formDataToObject(new URLSearchParams([["valueOf", "x"]]))).toEqual({ valueOf: "x" });
  });

  it("drops an entry whose array index is out of range, and never builds a sparse array", () => {
    const out = formDataToObject(
      new URLSearchParams([
        ["tags[4294967293]", "x"],
        ["tags[1001]", "x"],
        ["tags[1000]", "y"],
      ]),
    );
    expect(out.tags).toEqual(["y"]);
  });
});
