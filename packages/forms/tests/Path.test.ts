import * as Arbitrary from "effect/Arbitrary";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { it } from "@effect/vitest";
import { afterEach, assert, describe, expect, vi } from "vite-plus/test";
import {
  clearAll,
  fromString,
  getAt,
  insertAt,
  isBlob,
  isUnder,
  moveAt,
  remapIndex,
  remapKeyedRecord,
  removeAt,
  replaceAt,
  setAt,
  swapAt,
  toString,
} from "../src/Path.ts";

const index = Arbitrary.schema(Schema.Natural.check(Schema.isLessThan(100)));
const paths = Arbitrary.array(
  Arbitrary.schema(
    Schema.Union([Schema.Literals(["author", "name", "tags", "value", "nested"]), Schema.Natural]),
  ),
  { maxLength: 5 },
);
const values = Arbitrary.schema(Schema.Union([Schema.String, Schema.Finite, Schema.Boolean]));
const pathAndValue = Arbitrary.all({ path: paths, value: values });

describe("Path.isBlob", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("recognizes Blob and File values and rejects other leaves", () => {
    expect(isBlob(new Blob(["x"]))).toBe(true);
    expect(isBlob(new File(["x"], "a.txt"))).toBe(true);
    expect(isBlob("x")).toBe(false);
    expect(isBlob({})).toBe(false);
  });

  it("returns false when a global Blob is unavailable", () => {
    vi.stubGlobal("Blob", undefined);
    expect(isBlob({})).toBe(false);
  });
});

describe("Path.getAt", () => {
  const data = { author: { name: "Ada" }, tags: ["a", "b"] };

  it("reads nested object and array values", () => {
    expect(getAt(data, ["author", "name"])).toBe("Ada");
    expect(getAt(data, ["tags", 1])).toBe("b");
  });

  it("returns the root for the empty path", () => {
    expect(getAt(data, [])).toBe(data);
  });

  it("returns undefined for missing / non-object segments", () => {
    expect(getAt(data, ["author", "missing"])).toBeUndefined();
    expect(getAt(data, ["author", "name", "deeper"])).toBeUndefined();
  });
});

describe("Path.setAt", () => {
  it("returns a new tree with the value replaced, without mutating", () => {
    const data = { author: { name: "Ada" }, tags: ["a", "b"] };
    const next = setAt(data, ["author", "name"], "Bob");
    expect(next).toEqual({ author: { name: "Bob" }, tags: ["a", "b"] });
    expect(data.author.name).toBe("Ada"); // original untouched
    expect(getAt(next, ["tags"])).toBe(data.tags); // structural sharing of untouched branches
  });

  it("replaces an array element", () => {
    const data = { tags: ["a", "b"] };
    expect(setAt(data, ["tags", 0], "z")).toEqual({ tags: ["z", "b"] });
  });

  it("creates missing containers (array for numeric segments, object otherwise)", () => {
    expect(setAt({}, ["a", "b"], 1)).toEqual({ a: { b: 1 } });
    expect(setAt({}, ["a", 0], 1)).toEqual({ a: [1] });
  });

  it("returns the value for the empty path", () => {
    expect(setAt({ a: 1 }, [], 42)).toBe(42);
  });

  it.prop("getAt reads back the value written by setAt", [pathAndValue], ([{ path, value }]) => {
    const original = { existing: "value" };
    assert.deepStrictEqual<unknown>(getAt(setAt(original, path, value), path), value);
  });
});

describe("Path.isUnder", () => {
  it("matches a path against itself and its descendants", () => {
    expect(isUnder(["a"], ["a"])).toBe(true);
    expect(isUnder(["a", "b"], ["a"])).toBe(true);
    expect(isUnder(["a", 0, "b"], ["a", 0])).toBe(true);
    expect(isUnder(["a"], ["a", "b"])).toBe(false);
    expect(isUnder(["b"], ["a"])).toBe(false);
  });
});

describe("Path.toString / fromString", () => {
  it("round-trips array and object segments", () => {
    expect(toString(["tags", 0])).toBe("tags[0]");
    expect(toString(["author", "name"])).toBe("author.name");
    expect(fromString("tags[0]")).toEqual(["tags", 0]);
    expect(fromString("author.name")).toEqual(["author", "name"]);
  });

  it.prop("fromString reverses toString for notation-safe paths", [paths], ([segments]) => {
    assert.deepStrictEqual(fromString(toString(segments)), segments);
  });
});

describe("Path index maps", () => {
  it("removeAt shifts later indices down and drops the removed one", () => {
    const map = removeAt(1);
    expect(map(0)).toEqual(Option.some(0));
    expect(map(1)).toEqual(Option.none());
    expect(map(2)).toEqual(Option.some(1));
  });

  it("insertAt shifts index and later up", () => {
    const map = insertAt(1);
    expect(map(0)).toEqual(Option.some(0));
    expect(map(1)).toEqual(Option.some(2));
    expect(map(2)).toEqual(Option.some(3));
  });

  it("swapAt swaps exactly the two indices", () => {
    const map = swapAt(0, 2);
    expect(map(0)).toEqual(Option.some(2));
    expect(map(2)).toEqual(Option.some(0));
    expect(map(1)).toEqual(Option.some(1));
  });

  it("moveAt shifts the range between from and to (forward)", () => {
    const map = moveAt(0, 2);
    expect(map(0)).toEqual(Option.some(2));
    expect(map(1)).toEqual(Option.some(0));
    expect(map(2)).toEqual(Option.some(1));
    expect(map(3)).toEqual(Option.some(3));
  });

  it("moveAt shifts the range between from and to (backward)", () => {
    const map = moveAt(2, 0);
    expect(map(2)).toEqual(Option.some(0));
    expect(map(0)).toEqual(Option.some(1));
    expect(map(1)).toEqual(Option.some(2));
    expect(map(3)).toEqual(Option.some(3));
  });

  it.prop("swapAt is its own inverse", [index, index, index], ([first, second, position]) => {
    const map = swapAt(first, second);
    assert.deepStrictEqual(Option.flatMap(map(position), map), Option.some(position));
  });

  it.prop(
    "moveAt reverses when the indices are swapped back",
    [index, index, index],
    ([from, to, position]) => {
      assert.deepStrictEqual(
        Option.flatMap(moveAt(from, to)(position), moveAt(to, from)),
        Option.some(position),
      );
    },
  );

  it("replaceAt drops only the replaced index", () => {
    const map = replaceAt(1);
    expect(map(0)).toEqual(Option.some(0));
    expect(map(1)).toEqual(Option.none());
    expect(map(2)).toEqual(Option.some(2));
  });

  it("clearAll drops every index", () => {
    expect(clearAll(0)).toEqual(Option.none());
    expect(clearAll(5)).toEqual(Option.none());
  });
});

describe("Path.remapIndex", () => {
  it("passes through paths outside the array path unchanged", () => {
    expect(remapIndex(["title"], ["tags"], removeAt(0))).toEqual(Option.some(["title"]));
  });

  it("passes through the array path itself (a whole-array message)", () => {
    expect(remapIndex(["tags"], ["tags"], removeAt(0))).toEqual(Option.some(["tags"]));
  });

  it("passes through a non-numeric segment under the array path", () => {
    expect(remapIndex(["tags", "_errors"], ["tags"], removeAt(0))).toEqual(
      Option.some(["tags", "_errors"]),
    );
  });

  it("remaps the index segment and keeps the rest of the path", () => {
    expect(remapIndex(["tags", 2], ["tags"], removeAt(0))).toEqual(Option.some(["tags", 1]));
    expect(remapIndex(["tags", 2, "name"], ["tags"], insertAt(0))).toEqual(
      Option.some(["tags", 3, "name"]),
    );
  });

  it("drops a path whose index maps to none", () => {
    expect(remapIndex(["tags", 0], ["tags"], removeAt(0))).toEqual(Option.none());
  });

  it("remaps a nested array under a struct path", () => {
    expect(remapIndex(["authors", 0, "emails", 2], ["authors", 0, "emails"], removeAt(0))).toEqual(
      Option.some(["authors", 0, "emails", 1]),
    );
  });
});

describe("Path.remapKeyedRecord", () => {
  it("remaps keys and drops entries whose index maps to null", () => {
    const record = { "tags[0]": true, "tags[1]": true, "tags[2]": true, title: true };
    expect(remapKeyedRecord(record, ["tags"], removeAt(0))).toEqual({
      "tags[0]": true,
      "tags[1]": true,
      title: true,
    });
  });
});
