import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";
import {
  computeTainted,
  deepEqual,
  isAnyTainted,
  isTaintedAt,
  taintedLeafPaths,
} from "../src/Tainted.ts";

const day = (iso: string) => ({ on: DateTime.toDateUtc(DateTime.makeUnsafe(iso)) });
const file = (name: string) => ({ upload: new File(["x"], name, { lastModified: 1 }) });

describe("deepEqual", () => {
  it("compares scalars, arrays, objects", () => {
    expect(deepEqual(1, 1)).toBe(true);
    expect(deepEqual([1, 2], [1, 2])).toBe(true);
    expect(deepEqual([1, 2], [1, 3])).toBe(false);
    expect(deepEqual({ a: 1 }, { a: 1 })).toBe(true);
    expect(deepEqual({ a: 1 }, { a: 2 })).toBe(false);
    expect(deepEqual({ a: 1 }, { a: 1, b: 2 })).toBe(false);
  });
});

describe("computeTainted", () => {
  it("compares a Date by its time and a File by what identifies it, not as empty objects", () => {
    expect(computeTainted(day("2026-01-01"), day("2026-01-02"))).toEqual({ on: true });
    expect(computeTainted(day("2026-01-01"), day("2026-01-01"))).toEqual({});

    expect(computeTainted(file("a.txt"), file("b.txt"))).toEqual({ upload: true });
    expect(computeTainted(file("a.txt"), file("a.txt"))).toEqual({});
  });

  it("flags changed scalar leaves", () => {
    expect(computeTainted({ a: 1, b: 2 }, { a: 1, b: 3 })).toEqual({ b: true });
  });

  it("recurses into nested objects", () => {
    expect(computeTainted({ author: { name: "Ada" } }, { author: { name: "Bob" } })).toEqual({
      author: { name: true },
    });
  });

  it("recurses into arrays by index, tainting only changed elements", () => {
    expect(computeTainted({ tags: ["a"] }, { tags: ["a", "b"] })).toEqual({ tags: { 1: true } });
    expect(
      computeTainted(
        { items: [{ name: "a" }, { name: "b" }] },
        {
          items: [{ name: "a" }, { name: "B" }],
        },
      ),
    ).toEqual({ items: { 1: { name: true } } });
    // a scalar-vs-array kind change is a whole-field taint
    expect(computeTainted({ x: [] }, { x: "s" })).toEqual({ x: true });
  });

  it("is empty when nothing changed", () => {
    expect(computeTainted({ a: 1 }, { a: 1 })).toEqual({});
  });
});

describe("isAnyTainted / isTaintedAt", () => {
  it("isAnyTainted detects deep taint", () => {
    expect(isAnyTainted({})).toBe(false);
    expect(isAnyTainted({ a: { b: true } })).toBe(true);
    expect(isAnyTainted({ a: {} })).toBe(false);
  });

  it("isTaintedAt resolves a path", () => {
    const tainted = { author: { name: true }, title: true };
    expect(isTaintedAt(tainted, ["title"])).toBe(true);
    expect(isTaintedAt(tainted, ["author", "name"])).toBe(true);
    expect(isTaintedAt(tainted, ["author"])).toBe(true);
    expect(isTaintedAt(tainted, ["missing"])).toBe(false);
  });
});

describe("taintedLeafPaths", () => {
  it("is empty for an empty tree", () => {
    expect(taintedLeafPaths({})).toEqual([]);
  });

  it("lists top-level changed leaves", () => {
    expect(taintedLeafPaths({ title: true })).toEqual([["title"]]);
  });

  it("walks nested objects into leaf paths", () => {
    expect(taintedLeafPaths({ author: { name: true, bio: true }, title: true })).toEqual(
      expect.arrayContaining([["author", "name"], ["author", "bio"], ["title"]]),
    );
  });

  it("numbers array-index segments", () => {
    expect(taintedLeafPaths({ tags: { 0: true, 2: true } })).toEqual(
      expect.arrayContaining([
        ["tags", 0],
        ["tags", 2],
      ]),
    );
  });

  it("round-trips with computeTainted for a nested array-of-objects change", () => {
    const tainted = computeTainted(
      { items: [{ name: "a" }, { name: "b" }] },
      { items: [{ name: "a" }, { name: "B" }] },
    );
    expect(taintedLeafPaths(tainted)).toEqual([["items", 1, "name"]]);
  });
});
