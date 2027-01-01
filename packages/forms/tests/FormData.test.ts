import * as Array from "effect/Array";
import * as Arbitrary from "effect/Arbitrary";
import * as DateTime from "effect/DateTime";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";
import { it } from "@effect/vitest";
import { assert, describe, expect } from "vite-plus/test";
import {
  encode,
  formDataToObject,
  parseFieldPath,
  readInputs,
  readUnticked,
  toEntries,
} from "../src/FormData.ts";

const deepName = (depth: number): string => Array.makeBy(depth, () => "a").join(".");

const sparse = <A>(length: number, entries: ReadonlyArray<readonly [number, A]>): Array<A> => {
  const values: Array<A> = [];
  values.length = length;
  Array.forEach(entries, ([index, value]) => {
    values[index] = value;
  });
  return values;
};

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

  it("parses quoted literal keys without splitting their contents", () => {
    expect(parseFieldPath('settings["v1.2"]["tags[x]"]')).toEqual(["settings", "v1.2", "tags[x]"]);
    expect(parseFieldPath('[""]["a\\"b"]["c\\\\d"]')).toEqual(["", 'a"b', "c\\d"]);
    expect(parseFieldPath('😀["v1.2"]')).toEqual(["😀", "v1.2"]);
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

  it("keeps quoted keys literal, including numeric and empty keys", () => {
    const out = formDataToObject(
      new URLSearchParams([
        ['settings["v1.2"]', "semver"],
        ['settings["tags[x]"]', "tag"],
        ['settings["0"]', "zero"],
        ['settings[""]', "empty"],
      ]),
    );
    expect(out).toEqual({
      settings: { "v1.2": "semver", "tags[x]": "tag", "0": "zero", "": "empty" },
    });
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

describe("toEntries / encode round trips", () => {
  it("encodes ambiguous record keys as quoted literal keys", () => {
    expect(toEntries({ settings: { "v1.2": "semver", "tags[x]": "tag" } })).toEqual([
      ['settings["v1.2"]', "semver"],
      ['settings["tags[x]"]', "tag"],
    ]);

    const value = {
      settings: {
        "v1.2": "semver",
        "tags[x]": "tag",
        'quote"[\\]': "punctuation",
        "": "empty",
        "0": "zero",
      },
    };
    expect(formDataToObject(encode(value))).toStrictEqual(value);
  });

  it("preserves sparse array indices and holes", () => {
    const value = {
      rows: sparse(3, [
        [0, "first"],
        [2, "last"],
      ]),
    };
    expect(toEntries(value)).toEqual([
      ['["rows"][0]', "first"],
      ['["rows"][2]', "last"],
    ]);

    const decoded = formDataToObject(encode(value));
    expect(decoded).toStrictEqual(value);
    expect(globalThis.Array.isArray(decoded.rows) && Object.hasOwn(decoded.rows, 1)).toBe(false);
  });

  it("preserves the indices of omitted array leaves", () => {
    expect(formDataToObject(encode({ rows: ["first", undefined, "last"] }))).toStrictEqual({
      rows: sparse(3, [
        [0, "first"],
        [2, "last"],
      ]),
    });
  });

  it("preserves sparse indices with a path prefix", () => {
    const rows = sparse(3, [
      [0, "first"],
      [2, "last"],
    ]);
    const entries = toEntries(rows, "rows");
    expect(entries).toEqual([
      ['["rows"][0]', "first"],
      ['["rows"][2]', "last"],
    ]);
    expect(formDataToObject(entries)).toStrictEqual({ rows });
  });
});

const withoutSurrogates = (value: string): string => value.replace(/[\uD800-\uDFFF]/g, "x");
const specialRecords = Arbitrary.map(
  Arbitrary.array(Arbitrary.schema(Schema.Tuple([Schema.String, Schema.String])), {
    minLength: 1,
    maxLength: 5,
  }),
  (entries) =>
    Record.fromEntries(
      entries.map(([key, value]) => [`v1.${withoutSurrogates(key)}[x]`, withoutSurrogates(value)]),
    ),
);
const sparseStrings = Arbitrary.map(
  Arbitrary.schema(Schema.Tuple([Schema.String, Schema.String])),
  ([first, last]) =>
    sparse(3, [
      [0, withoutSurrogates(first)],
      [2, withoutSurrogates(last)],
    ]),
);
const roundTripValues = Arbitrary.map(
  Arbitrary.all({
    settings: specialRecords,
    rows: sparseStrings,
    nested: Arbitrary.map(sparseStrings, (rows) => ({ "deep.key": rows })),
  }),
  ({ settings, rows, nested }) => ({ settings, rows, nested }),
);

it.prop(
  "encode and formDataToObject round-trip generated path trees",
  [roundTripValues],
  ([value]) => {
    assert.deepStrictEqual<unknown>(formDataToObject(encode(value)), value);
  },
);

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

  // Quadratic splitting takes minutes on these, so the test times out.
  it.each([
    ["dots", "a.".repeat(100_000)],
    ["brackets", "[]".repeat(100_000)],
    ["unclosed quoted keys", '["'.repeat(100_000)],
    ["quoted keys", '["a"]'.repeat(40_000)],
  ])("drops a long name of %s without delay", (_, name) => {
    const out = formDataToObject(
      new URLSearchParams([
        [name, "x"],
        ["kept", "1"],
      ]),
    );
    expect(out).toEqual({ kept: "1" });
  });

  it("drops a name nested deeper than 128", () => {
    expect(formDataToObject([[deepName(128), "x"]])).toHaveProperty(deepName(128), "x");
    expect(formDataToObject([[deepName(129), "x"]])).toEqual({});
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

describe("readInputs", () => {
  const Person = Schema.Struct({
    age: Schema.FiniteFromString,
    height: Schema.optionalKey(Schema.Finite),
    weight: Schema.NullOr(Schema.Finite),
    size: Schema.Finite,
    code: Schema.Union([Schema.String, Schema.Finite]),
    scores: Schema.Array(Schema.Struct({ value: Schema.optional(Schema.FiniteFromString) })),
  });

  it("gives a bound number input's value the form the schema reads", () => {
    const data = {
      age: 36,
      height: 1.8,
      weight: 70,
      size: 4,
      code: 7,
      scores: [{ value: 1 }, { value: "2" }],
    };
    expect(readInputs(data, Person)).toEqual({
      ...data,
      age: "36",
      scores: [{ value: "1" }, { value: "2" }],
    });
  });

  it("reads an emptied number input as blank, absent or null, as the schema allows", () => {
    const emptied = readInputs(
      { age: null, height: null, weight: null, size: null, scores: [{ value: null }] },
      Person,
    );
    expect(emptied).toStrictEqual({ age: "", weight: null, size: null, scores: [{}] });
  });

  it("leaves dates, files and fields the schema doesn't know alone", () => {
    const date = DateTime.toDateUtc(DateTime.makeUnsafe(0));
    const file = new File(["x"], "x.txt");
    const data = { age: date, extra: null, code: file };
    expect(readInputs(data, Person)).toEqual(data);
  });
});

describe("readUnticked", () => {
  const Row = Schema.Struct({ name: Schema.String, isDone: Schema.Boolean });
  const Form = Schema.Struct({
    terms: Schema.Literal(true),
    news: Schema.optionalKey(Schema.Boolean),
    note: Schema.NullOr(Schema.Boolean),
    rows: Schema.Array(Row),
    flags: Schema.Array(Schema.Boolean),
  });

  it("fills in required booleans at any depth, and nothing else", () => {
    expect(
      readUnticked(
        { rows: [{ name: "a" }, { name: "b", isDone: true }], flags: sparse(3, [[2, true]]) },
        Form,
      ),
    ).toStrictEqual({
      terms: false,
      rows: [
        { name: "a", isDone: false },
        { name: "b", isDone: true },
      ],
      flags: [false, false, true],
    });
  });

  it("doesn't guess which object of a union was posted", () => {
    const Either = Schema.Union([Row, Schema.Struct({ name: Schema.String })]);
    expect(readUnticked({ name: "a" }, Either)).toStrictEqual({ name: "a" });
  });
});
