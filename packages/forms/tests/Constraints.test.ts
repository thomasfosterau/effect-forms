import * as Arr from "effect/Array";
import * as P from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as SchemaAST from "effect/SchemaAST";
import { assert, describe, expect, it } from "vite-plus/test";
import { constraintAt, constraintsFromSchema } from "../src/Constraints.ts";

describe("constraintsFromSchema", () => {
  it("marks non-optional fields as required and optional as not", () => {
    const schema = Schema.Struct({
      title: Schema.String,
      subtitle: Schema.optional(Schema.String),
    });
    expect(constraintsFromSchema(schema)).toEqual({
      title: { required: true },
      subtitle: { required: false },
    });
  });

  it("descends into nested structs", () => {
    const schema = Schema.Struct({
      author: Schema.Struct({ name: Schema.String, bio: Schema.optional(Schema.String) }),
    });
    expect(constraintsFromSchema(schema)).toEqual({
      author: { name: { required: true }, bio: { required: false } },
    });
  });

  it("deep-merges overrides over the derived tree", () => {
    const schema = Schema.Struct({ title: Schema.String });
    expect(constraintsFromSchema(schema, { title: { maxlength: 80 } })).toEqual({
      title: { required: true, maxlength: 80 },
    });
  });

  it("returns an empty tree for non-struct schemas", () => {
    expect(constraintsFromSchema(Schema.String)).toEqual({});
  });

  it("derives minlength / maxlength from isMinLength / isMaxLength", () => {
    const schema = Schema.Struct({
      name: Schema.String.check(Schema.isMinLength(2), Schema.isMaxLength(50)),
    });
    expect(constraintsFromSchema(schema)).toEqual({
      name: { required: true, minlength: 2, maxlength: 50 },
    });
  });

  it("derives minlength and maxlength together from isBetweenLength", () => {
    const schema = Schema.Struct({
      code: Schema.String.check(Schema.isBetweenLength(4, 8)),
    });
    expect(constraintsFromSchema(schema)).toEqual({
      code: { required: true, minlength: 4, maxlength: 8 },
    });
  });

  it("derives minlength=1 and maxlength=5 from a Schema.isBetweenLength(1, 5) check", () => {
    // The 4.0.0 representation id is `effect/schema/isBetweenLength`
    // (`isLengthBetween` in the v4 betas and early release candidates); an
    // unrecognised id derives nothing, silently.
    const field = Schema.String.check(Schema.isBetweenLength(1, 5));
    expect(constraintsFromSchema(Schema.Struct({ field }))).toEqual({
      field: { required: true, minlength: 1, maxlength: 5 },
    });
  });

  it("matches the check by its 4.0.0 representation id", () => {
    const [filter] = Schema.String.check(Schema.isBetweenLength(1, 5)).ast.checks ?? [];
    expect(filter?.annotations?.representation).toEqual({
      id: "effect/schema/isBetweenLength",
      payload: { minimum: 1, maximum: 5 },
    });
  });

  it("derives pattern from an anchored isPattern, stripping the anchors HTML adds", () => {
    const schema = Schema.Struct({
      slug: Schema.String.check(Schema.isPattern(/^[a-z]+(?:-[a-z]+)*$/)),
      either: Schema.String.check(Schema.isPattern(/^a+$|^b+$/)),
    });
    expect(constraintsFromSchema(schema)).toEqual({
      slug: { required: true, pattern: "[a-z]+(?:-[a-z]+)*" },
      either: { required: true, pattern: "^a+$|^b+$" },
    });
  });

  it.each([
    ["an unanchored pattern, which HTML would anchor", /\d/],
    ["a pattern anchored at one end", /^\d+/],
    ["a pattern whose trailing $ is escaped", /^a\$/],
    ["an alternation anchored only at the outer ends", /^a|b$/],
    ["a flag HTML drops", /^[a-z]+$/i],
    ["a source invalid under the v flag", /^[a-z-]+$/],
  ])("omits pattern for %s", (_, regExp) => {
    const schema = Schema.Struct({ value: Schema.String.check(Schema.isPattern(regExp)) });
    expect(constraintsFromSchema(schema)).toEqual({ value: { required: true } });
  });

  it.each([
    [/^[a-z]+(?:-[a-z]+)*$/, ["a", "ab-cd"]],
    [/^a+$|^b+$/, ["aa", "b"]],
    [/^\d{3}$/u, ["123"]],
  ] as const)(
    "emits a pattern the browser accepts every schema-valid value of: %s",
    (regExp, accepted) => {
      const { value } = constraintsFromSchema(
        Schema.Struct({ value: Schema.String.check(Schema.isPattern(regExp)) }),
      );
      const pattern = value !== undefined && "pattern" in value ? value.pattern : undefined;
      assert(P.isString(pattern));
      const html = new RegExp(`^(?:${pattern})$`, "v");
      expect(Arr.map(accepted, (input) => html.test(input))).toEqual(
        Arr.map(accepted, (input) => regExp.test(input)),
      );
    },
  );

  it("derives min / max from the number order checks", () => {
    const schema = Schema.Struct({
      exclusive: Schema.Finite.check(Schema.isGreaterThan(0), Schema.isLessThan(10)),
      inclusive: Schema.Finite.check(
        Schema.isGreaterThanOrEqualTo(0),
        Schema.isLessThanOrEqualTo(10),
      ),
      between: Schema.Finite.check(Schema.isBetween({ minimum: 1, maximum: 5 })),
    });
    expect(constraintsFromSchema(schema)).toEqual({
      exclusive: { required: true },
      inclusive: { required: true, min: 0, max: 10 },
      between: { required: true, min: 1, max: 5 },
    });
  });

  it("tightens an exclusive bound to the next integer on an integer field", () => {
    const schema = Schema.Struct({
      positive: Schema.Int.check(Schema.isGreaterThan(0), Schema.isLessThan(10)),
      fractional: Schema.Int.check(Schema.isGreaterThan(0.5)),
      both: Schema.Int.check(Schema.isGreaterThan(3), Schema.isGreaterThanOrEqualTo(2)),
    });
    expect(constraintsFromSchema(schema)).toEqual({
      positive: { required: true, min: 1, max: 9, step: 1 },
      fractional: { required: true, step: 1 },
      both: { required: true, min: 4, step: 1 },
    });
  });

  it("emits step only when min is on it, since min is HTML's step base", () => {
    const schema = Schema.Struct({
      offBase: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(1), Schema.isMultipleOf(5)),
      onBase: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(10), Schema.isMultipleOf(5)),
      intOffBase: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1), Schema.isMultipleOf(5)),
      fractionalMin: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0.5)),
    });
    expect(constraintsFromSchema(schema)).toEqual({
      offBase: { required: true, min: 1 },
      onBase: { required: true, min: 10, step: 5 },
      intOffBase: { required: true, min: 1, step: 1 },
      fractionalMin: { required: true, min: 0.5 },
    });
  });

  it("derives step from isMultipleOf, and from isInt when no divisor is set", () => {
    const schema = Schema.Struct({
      multiple: Schema.Finite.check(Schema.isMultipleOf(5)),
      integer: Schema.Int,
      both: Schema.Finite.check(Schema.isMultipleOf(5), Schema.isInt()),
    });
    expect(constraintsFromSchema(schema)).toEqual({
      multiple: { required: true, step: 5 },
      integer: { required: true, step: 1 },
      both: { required: true, step: 5 },
    });
  });

  it("derives nothing beyond required for an unannotated custom filter", () => {
    const schema = Schema.Struct({
      value: Schema.String.check(new SchemaAST.Filter(() => undefined)),
    });
    expect(constraintsFromSchema(schema)).toEqual({
      value: { required: true },
    });
  });

  it("unwraps an optional union to derive checks on the wrapped leaf", () => {
    const schema = Schema.Struct({
      bio: Schema.optional(Schema.String.check(Schema.isMaxLength(200))),
    });
    expect(constraintsFromSchema(schema)).toEqual({
      bio: { required: false, maxlength: 200 },
    });
  });

  it("descends into array items for a struct item schema", () => {
    const schema = Schema.Struct({
      contributors: Schema.Array(
        Schema.Struct({ name: Schema.String.check(Schema.isMinLength(1)) }),
      ),
    });
    expect(constraintsFromSchema(schema)).toEqual({
      contributors: { name: { required: true, minlength: 1 } },
    });
  });

  it("descends into array items for a leaf item schema, applying the item's checks", () => {
    const schema = Schema.Struct({
      tags: Schema.Array(Schema.String.check(Schema.isMaxLength(20))),
    });
    expect(constraintsFromSchema(schema)).toEqual({
      tags: { required: true, maxlength: 20 },
    });
  });

  it("folds an optional array's own optionality into the item's required", () => {
    const schema = Schema.Struct({
      tags: Schema.optional(Schema.Array(Schema.String.check(Schema.isMaxLength(20)))),
    });
    expect(constraintsFromSchema(schema)).toEqual({
      tags: { required: false, maxlength: 20 },
    });
  });

  it("derives only required for a fixed-shape tuple, not one element's checks", () => {
    const schema = Schema.Struct({
      pair: Schema.Tuple([
        Schema.String.check(Schema.isMinLength(3)),
        Schema.Finite.check(Schema.isGreaterThan(0)),
      ]),
    });
    expect(constraintsFromSchema(schema)).toEqual({
      pair: { required: true },
    });
  });

  it("lets overrides win over derived checks on conflict", () => {
    const schema = Schema.Struct({
      name: Schema.String.check(Schema.isMinLength(2), Schema.isMaxLength(50)),
    });
    expect(constraintsFromSchema(schema, { name: { maxlength: 10 } })).toEqual({
      name: { required: true, minlength: 2, maxlength: 10 },
    });
  });
});

describe("constraintAt", () => {
  const constraints = constraintsFromSchema(
    Schema.Struct({
      title: Schema.String,
      tags: Schema.Array(Schema.String),
      author: Schema.Struct({ name: Schema.String, bio: Schema.optional(Schema.String) }),
    }),
  );

  it("reads a top-level leaf", () => {
    expect(constraintAt(constraints, ["title"])).toEqual({ required: true });
  });

  it("reads a nested leaf", () => {
    expect(constraintAt(constraints, ["author", "bio"])).toEqual({ required: false });
  });

  it("skips array-index segments — items share their field's constraint", () => {
    expect(constraintAt(constraints, ["tags", 0])).toEqual(constraintAt(constraints, ["tags"]));
  });

  it("returns an empty object for a path with no derived constraint", () => {
    expect(constraintAt(constraints, ["missing"])).toEqual({});
    expect(constraintAt(constraints, ["author", "missing", "deeper"])).toEqual({});
  });

  it("returns an empty object when a leaf path continues past its constraint", () => {
    expect(constraintAt(constraints, ["title", "deeper"])).toEqual({});
  });

  it("resolves an item field of an array-of-structs, skipping the index segment", () => {
    const withItems = constraintsFromSchema(
      Schema.Struct({ items: Schema.Array(Schema.Struct({ label: Schema.String })) }),
    );
    // `items` is a branch here (constraintsFromSchema descends into struct
    // array items), so the bare array path has no leaf of its own...
    expect(constraintAt(withItems, ["items"])).toEqual({});
    // ...but skipping the index segment resolves straight to the item field's
    // own derived constraint.
    expect(constraintAt(withItems, ["items", 0, "label"])).toEqual({ required: true });
  });
});
