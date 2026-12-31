import * as Array from "effect/Array";
import { FormData as FormBody, Result, State } from "@thomasfosterau/effect-forms";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import { assert, describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import {
  isActionResponse,
  objectToEntries,
  objectToFormData,
  parseActionResult,
} from "../src/EnhanceCore.ts";

// Terse local aliases onto the namespaced core exports.
const { success } = Result;
const makeFormState = State.make;

const sparse = <A>(length: number, entries: ReadonlyArray<readonly [number, A]>): Array<A> => {
  const values: Array<A> = [];
  values.length = length;
  Array.forEach(entries, ([index, value]) => {
    values[index] = value;
  });
  return values;
};

describe("objectToEntries / objectToFormData", () => {
  it("flattens scalars and nested objects", () => {
    expect(objectToEntries({ title: "Hi", author: { name: "Ada" } })).toEqual([
      ["title", "Hi"],
      ["author.name", "Ada"],
    ]);
  });

  it("indexes arrays", () => {
    expect(objectToEntries({ tags: ["a", "b"] })).toEqual([
      ['["tags"][0]', "a"],
      ['["tags"][1]', "b"],
    ]);
  });

  it("renders null as empty and skips undefined", () => {
    expect(objectToEntries({ a: null, b: undefined, c: 3 })).toEqual([
      ["a", ""],
      ["c", "3"],
    ]);
  });

  it("stringifies string, number, boolean and bigint leaves", () => {
    expect(objectToEntries({ s: "x", n: 1.5, t: true, f: false, big: 12n })).toEqual([
      ["s", "x"],
      ["n", "1.5"],
      ["t", "true"],
      ["f", "false"],
      ["big", "12"],
    ]);
  });

  it("omits undefined leaves at the top level", () => {
    expect(objectToEntries({ a: undefined, n: 1n, b: true, z: null })).toEqual([
      ["n", "1"],
      ["b", "true"],
      ["z", ""],
    ]);
  });

  it("omits undefined leaves nested in an object", () => {
    expect(objectToEntries({ author: { name: "Ada", bio: undefined } })).toEqual([
      ["author.name", "Ada"],
    ]);
  });

  it("omits undefined items in an array, keeping the others' indices", () => {
    expect(objectToEntries({ list: ["a", undefined, null, 2n] })).toEqual([
      ['["list"][0]', "a"],
      ['["list"][2]', ""],
      ['["list"][3]', "2"],
    ]);
  });

  it("leaves undefined values out of FormData", () => {
    const fd = objectToFormData({ a: "1", cb: undefined });
    expect([...fd.keys()]).toEqual(["a"]);
  });

  it("builds FormData", () => {
    const fd = objectToFormData({ a: "1", b: "2" });
    expect(fd.get("a")).toBe("1");
    expect(fd.get("b")).toBe("2");
  });

  it("round-trips literal record keys and sparse arrays through the core parser", () => {
    const value = {
      settings: { "v1.2": "semver", "tags[x]": "tag" },
      rows: sparse(3, [
        [0, "first"],
        [2, "last"],
      ]),
    };
    expect(FormBody.formDataToObject(objectToFormData(value))).toStrictEqual(value);
  });
});

const file = (): File => new File(["hello"], "avatar.png", { type: "image/png" });
// Fixture `Date` values for the encoder under test, built from fixed instants.
const utcDate = (input: string | number): Date => DateTime.toDateUtc(DateTime.makeUnsafe(input));
const invalidDate = (): Date => {
  const date = utcDate(0);
  date.setTime(Number.NaN);
  return date;
};

describe("objectToEntries / objectToFormData: File, Blob, Date and keyless objects", () => {
  it("appends a top-level File to FormData as the same File, keeping its name and content", async () => {
    const avatar = file();
    const got = objectToFormData({ avatar }).get("avatar");
    assert.instanceOf(got, File);
    expect(got).toBe(avatar);
    expect(got.name).toBe("avatar.png");
    expect(await got.text()).toBe("hello");
  });

  it("appends a nested File under its dotted name", async () => {
    const got = objectToFormData({ author: { photo: file() } }).get("author.photo");
    assert.instanceOf(got, File);
    expect(got.name).toBe("avatar.png");
    expect(await got.text()).toBe("hello");
  });

  it("appends a File array item under its index", async () => {
    const fd = objectToFormData({ files: ["note", file()] });
    expect(fd.get('["files"][0]')).toBe("note");
    const got = fd.get('["files"][1]');
    assert.instanceOf(got, File);
    expect(got.name).toBe("avatar.png");
    expect(await got.text()).toBe("hello");
  });

  it('appends a bare Blob to FormData as a File named "blob" with the Blob\'s content and type', async () => {
    const got = objectToFormData({ data: new Blob(["bytes"], { type: "text/plain" }) }).get("data");
    assert.instanceOf(got, File);
    expect(got.name).toBe("blob");
    expect(got.type).toBe("text/plain");
    expect(await got.text()).toBe("bytes");
  });

  it("omits File and Blob leaves from the string-only objectToEntries, keeping other indices", () => {
    const entries = objectToEntries({
      avatar: file(),
      list: [new Blob(["x"]), "b"],
      title: "Hi",
    });
    expect(entries).toEqual([
      ['["list"][1]', "b"],
      ["title", "Hi"],
    ]);
    expect(FormBody.formDataToObject(entries)).toStrictEqual({
      list: sparse(2, [[1, "b"]]),
      title: "Hi",
    });
  });

  it("encodes a Date as its YYYY-MM-DD, top-level, nested and as an array item", () => {
    const born = utcDate("2026-10-09T12:00:00Z");
    expect(objectToEntries({ born, author: { born }, dates: [born] })).toEqual([
      ["born", "2026-10-09"],
      ["author.born", "2026-10-09"],
      ['["dates"][0]', "2026-10-09"],
    ]);
  });

  it("encodes a top-level Date passed with a prefix as a single entry", () => {
    expect(objectToEntries(utcDate("2026-10-09T12:00:00Z"), "born")).toEqual([
      ["born", "2026-10-09"],
    ]);
  });

  it("encodes a Date from its UTC day, not the local one (23:30 at UTC-5 is the next day in UTC)", () => {
    // Pin a zone west of UTC so a local-time encoder would differ even on a
    // UTC host such as CI; Node applies a runtime `TZ` change immediately.
    vi.stubEnv("TZ", "America/Chicago");
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    const born = utcDate("2026-10-09T23:30:00-05:00");
    expect(born.getDate()).toBe(9); // the local day really is the 9th
    expect(objectToEntries({ born })).toEqual([["born", "2026-10-10"]]);
  });

  it("keeps the expanded year of a Date outside 0000-9999 rather than cutting it off", () => {
    expect(objectToEntries({ far: utcDate("+010000-01-02T00:00:00Z") })).toEqual([
      ["far", "+010000-01-02"],
    ]);
  });

  it("omits an invalid Date rather than throwing, keeping other indices", () => {
    const invalid = invalidDate();
    expect(objectToEntries({ born: invalid, dates: [invalid, utcDate(0)] })).toEqual([
      ['["dates"][1]', "1970-01-01"],
    ]);
  });

  it("omits an empty record (it has no own enumerable fields)", () => {
    const fd = objectToFormData({ a: "1", empty: {} });
    expect([...fd.keys()]).toEqual(["a"]);
  });

  it("round-trips a File and a Date through the core decoder, FormData.formDataToObject", () => {
    const avatar = file();
    const decoded = FormBody.formDataToObject(
      objectToFormData({ avatar, born: utcDate("2026-10-09T23:30:00-05:00") }),
    );
    expect(decoded.avatar).toBe(avatar);
    expect(decoded.born).toBe("2026-10-10");
  });

  it("decodes the encoded Date back to the same UTC day with Schema.DateFromString", () => {
    const born = utcDate("2026-10-09T23:30:00-05:00");
    const decoded = FormBody.formDataToObject(objectToFormData({ born }));
    const date = Schema.decodeUnknownSync(Schema.DateFromString)(decoded.born);
    expect(date.toISOString()).toBe("2026-10-10T00:00:00.000Z");
    expect(date.toISOString().slice(0, 10)).toBe(born.toISOString().slice(0, 10));
  });
});

describe("parseActionResult", () => {
  it("passes through a tagged action result", () => {
    const result = success(makeFormState({ a: 1 }));
    expect(parseActionResult(result)).toBe(result);
  });

  it("maps a bare valid FormState to Success", () => {
    const state = makeFormState({ a: 1 });
    const parsed = parseActionResult(state, 200);
    expect(parsed).toMatchObject({ _tag: "Success" });
  });

  it("maps a bare invalid FormState to Failure", () => {
    const state = makeFormState({ a: 1 }, { errors: { a: ["bad"] } });
    const parsed = parseActionResult(state, 400);
    expect(parsed).toMatchObject({ _tag: "Failure" });
  });
});

describe("isActionResponse", () => {
  it("accepts a tagged action result and a bare FormState", () => {
    expect(isActionResponse(success(makeFormState({ a: 1 })))).toBe(true);
    expect(isActionResponse(makeFormState({ a: 1 }))).toBe(true);
  });

  it("rejects an unrecognised body", () => {
    expect(isActionResponse({ nope: true })).toBe(false);
    expect(isActionResponse(null)).toBe(false);
  });
});
