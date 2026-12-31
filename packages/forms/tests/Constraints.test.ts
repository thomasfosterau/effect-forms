import * as Array from "effect/Array";
import * as Predicate from "effect/Predicate";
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
      assert(Predicate.isString(pattern));
      const html = new RegExp(`^(?:${pattern})$`, "v");
      expect(Array.map(accepted, (input) => html.test(input))).toEqual(
        Array.map(accepted, (input) => regExp.test(input)),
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
      exclusive: { type: "number", required: true, step: "any" },
      inclusive: { type: "number", required: true, min: 0, max: 10, step: "any" },
      between: { type: "number", required: true, min: 1, max: 5, step: "any" },
    });
  });

  it("tightens an exclusive bound to the next integer on an integer field", () => {
    const schema = Schema.Struct({
      positive: Schema.Int.check(Schema.isGreaterThan(0), Schema.isLessThan(10)),
      fractional: Schema.Int.check(Schema.isGreaterThan(0.5)),
      both: Schema.Int.check(Schema.isGreaterThan(3), Schema.isGreaterThanOrEqualTo(2)),
    });
    expect(constraintsFromSchema(schema)).toEqual({
      positive: { type: "number", required: true, min: 1, max: 9, step: 1 },
      fractional: { type: "number", required: true, step: 1 },
      both: { type: "number", required: true, min: 4, step: 1 },
    });
  });

  it("emits a step only when min is on it, since min is HTML's step base, else any", () => {
    const schema = Schema.Struct({
      offBase: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(1), Schema.isMultipleOf(5)),
      onBase: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(10), Schema.isMultipleOf(5)),
      intOffBase: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1), Schema.isMultipleOf(5)),
      fractionalMin: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0.5)),
    });
    expect(constraintsFromSchema(schema)).toEqual({
      offBase: { type: "number", required: true, min: 1, step: "any" },
      onBase: { type: "number", required: true, min: 10, step: 5 },
      intOffBase: { type: "number", required: true, min: 1, step: 1 },
      fractionalMin: { type: "number", required: true, min: 0.5, step: "any" },
    });
  });

  it("derives step from isMultipleOf, and from isInt when no divisor is set", () => {
    const schema = Schema.Struct({
      multiple: Schema.Finite.check(Schema.isMultipleOf(5)),
      integer: Schema.Int,
      both: Schema.Finite.check(Schema.isMultipleOf(5), Schema.isInt()),
    });
    expect(constraintsFromSchema(schema)).toEqual({
      multiple: { type: "number", required: true, step: 5 },
      integer: { type: "number", required: true, step: 1 },
      both: { type: "number", required: true, step: 5 },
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

/** The constraint of a field with this schema. */
const typed = (field: Schema.Top) => {
  const { field: constraint } = constraintsFromSchema(Schema.Struct({ field }));
  return constraint;
};

describe("constraintsFromSchema: the input's type", () => {
  it.each([
    ["a number", Schema.Finite, "number"],
    ["a number the form holds as text", Schema.FiniteFromString, "number"],
    ["an optional number", Schema.optional(Schema.NullOr(Schema.Int)), "number"],
    ["a date held as text", Schema.DateFromString, "date"],
    ["a UTC date-time held as text", Schema.DateTimeUtcFromString, "datetime-local"],
    ["a URL held as text", Schema.URLFromString, "url"],
    ["a file", Schema.File, "file"],
    ["a boolean", Schema.Boolean, "checkbox"],
    [
      "a pattern annotated as an email",
      Schema.String.check(Schema.isPattern(/@/, { format: "email" })),
      "email",
    ],
    ["a string annotated as a time", Schema.String.annotate({ format: "time" }), "time"],
  ])("is derived for %s", (_, field, type) => {
    expect(typed(field)).toHaveProperty("type", type);
  });

  it.each([
    ["plain text", Schema.String],
    ["a date the form can't hold as text", Schema.DateTimeUtcFromMillis],
    ["a Date object", Schema.Date],
    ["a format no input has", Schema.String.annotate({ format: "uuid" })],
  ])("is left out for %s", (_, field) => {
    expect(typed(field)).not.toHaveProperty("type");
  });

  it("requires a box to be ticked only for a literal true", () => {
    expect(typed(Schema.Boolean)).toEqual({ type: "checkbox", required: false });
    expect(typed(Schema.Literal(true))).toEqual({ type: "checkbox", required: true });
  });

  it("marks a list one control holds as multiple, required only when it can't be empty", () => {
    const Colour = Schema.Literals(["red", "blue"]);
    expect(typed(Schema.Array(Colour))).toEqual({ multiple: true, required: false });
    expect(typed(Schema.NonEmptyArray(Colour))).toEqual({ multiple: true, required: true });
    expect(typed(Schema.Array(Schema.File).check(Schema.isMinLength(1)))).toEqual({
      type: "file",
      multiple: true,
      required: true,
    });
    expect(typed(Schema.Array(Schema.String))).toEqual({ required: true });
  });

  it("takes a formInput annotation over what it derives", () => {
    expect(typed(Schema.Finite.annotate({ formInput: { type: "text" } }))).toEqual({
      type: "text",
      required: true,
    });
    expect(typed(Schema.optional(Schema.String.annotate({ formInput: { type: "time" } })))).toEqual(
      {
        type: "time",
        required: false,
      },
    );
    expect(
      typed(
        Schema.File.pipe(Schema.annotateKey({ formInput: { type: "file", accept: "image/*" } })),
      ),
    ).toEqual({ type: "file", accept: "image/*", required: true });
  });

  it("ignores a formInput annotation it can't read", () => {
    expect(typed(Schema.String.annotate({ formInput: { type: "slider" } }))).toEqual({
      required: true,
    });
  });

  it("tells a field named after an attribute from the attribute", () => {
    const constraints = constraintsFromSchema(
      Schema.Struct({ asset: Schema.Struct({ type: Schema.String, min: Schema.Finite }) }),
    );
    expect(constraintAt(constraints, ["asset", "type"])).toEqual({ required: true });
    expect(constraintAt(constraints, ["asset"])).toEqual({});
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
