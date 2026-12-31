/**
 * Native input attributes (`type`, `required`, `minlength`, `pattern`, …)
 * derived from a schema's leaf types, its optionality and the `representation`
 * annotations of Effect's built-in checks. A check with no recognised representation contributes
 * nothing; `overrides` covers what the walk cannot infer.
 *
 * @module effect-forms/Constraints
 */

import * as Array from "effect/Array";
import * as Number from "effect/Number";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";
import * as SchemaAST from "effect/SchemaAST";
import type * as SchemaRepresentation from "effect/SchemaRepresentation";
import type { FormPath } from "./Issues.ts";

/** The `type`s {@link constraintsFromSchema} derives, or takes from a `formInput` annotation. */
export type InputType = typeof InputType.Type;
const InputType = Schema.Literals([
  "text",
  "email",
  "url",
  "tel",
  "password",
  "number",
  "range",
  "date",
  "datetime-local",
  "time",
  "month",
  "week",
  "color",
  "file",
  "checkbox",
]);

/**
 * The `formInput` annotation: attributes for a field's input that replace the
 * derived ones, for where the inference is wrong or has nothing to go on.
 *
 * @example
 * ```ts
 * import * as Schema from "effect/Schema"
 * import { Constraints } from "@thomasfosterau/effect-forms"
 *
 * const Shift = Schema.Struct({
 *   starts: Schema.String.annotate({
 *     formInput: { type: "time" } satisfies Constraints.FormInput,
 *   }),
 * })
 * console.log(Constraints.constraintsFromSchema(Shift)) // { starts: { type: "time", required: true } }
 * ```
 */
export interface FormInput {
  readonly type?: InputType;
  readonly multiple?: boolean;
  readonly accept?: string;
}
const FormInput = Schema.Struct({
  type: Schema.optionalKey(InputType),
  multiple: Schema.optionalKey(Schema.Boolean),
  accept: Schema.optionalKey(Schema.String),
});

/** Native attributes for a single input. */
export interface InputConstraint {
  /** The input's `type`; absent where the schema suggests none (a plain string). */
  readonly type?: InputType;
  /** Whether one control holds the whole list: a file input, or a `<select>` over literals. */
  readonly multiple?: boolean;
  /** The file types a file input offers. */
  readonly accept?: string;
  readonly required?: boolean;
  readonly min?: number | string;
  readonly max?: number | string;
  readonly minlength?: number;
  readonly maxlength?: number;
  readonly pattern?: string;
  /** `"any"` on a number the schema doesn't limit: HTML's own default is `1`. */
  readonly step?: number | "any";
}

/** A nested tree of {@link InputConstraint}s mirroring the schema's shape. */
export interface InputConstraints {
  readonly [key: string]: InputConstraint | InputConstraints | undefined;
}

/**
 * Whether a node in an {@link InputConstraints} tree is a leaf ({@link
 * InputConstraint}) rather than a branch: a leaf holds attribute values, a
 * branch only further nodes (one of which may be a field named `type`).
 */
export const isLeafConstraint = (
  value: InputConstraint | InputConstraints,
): value is InputConstraint =>
  Array.some(
    Record.values<string, unknown>({ ...value }),
    (member) => Predicate.isNotUndefined(member) && !Predicate.isObject(member),
  );

/** Whether a property's type AST is optional (so the field is not required). */
const isOptional = (type: SchemaAST.AST): boolean => type.context?.isOptional === true;

/**
 * Unwrap an `optional` / `NullOr` union the way {@link module:effect-forms/Field}'s
 * `fromAst` does: recurse into the first member that isn't a bare `undefined`
 * / `null` literal, so a wrapped struct / array / refined leaf still yields
 * its own shape instead of falling through to an empty constraint.
 */
function unwrapOptional(type: SchemaAST.AST): SchemaAST.AST {
  if (!SchemaAST.isUnion(type)) return type;
  return Array.findFirst(
    type.types,
    (member) => !SchemaAST.isUndefined(member) && !SchemaAST.isNull(member),
  ).pipe(Option.match({ onNone: () => type, onSome: unwrapOptional }));
}

/** Flatten a `Checks` array (recursing into `FilterGroup`s) into individual filters. */
function flattenChecks(
  checks?: ReadonlyArray<SchemaAST.Check<never>>,
): Array<SchemaAST.Filter<never>> {
  if (checks === undefined) return [];
  return Array.flatMap(checks, (check) =>
    Predicate.isTagged(check, "FilterGroup") ? flattenChecks(check.checks) : [check],
  );
}

/**
 * What one check contributes, before {@link constraintFromChecks} settles it
 * into native attributes: inclusive and exclusive bounds, a divisor and a
 * pattern are kept apart, since HTML can't express every combination of them.
 */
interface ConstraintPatch {
  readonly minlength?: number;
  readonly maxlength?: number;
  readonly pattern?: string;
  readonly minimum?: number;
  readonly maximum?: number;
  readonly exclusiveMinimum?: number;
  readonly exclusiveMaximum?: number;
  readonly divisor?: number;
  readonly accept?: string;
}

/** Whether `source` ends in an unescaped `$`. */
const endsWithAnchor = (source: string): boolean => {
  if (!source.endsWith("$")) return false;
  const backslashes = source.length - 1 - source.slice(0, -1).replace(/\\+$/, "").length;
  return backslashes % 2 === 0;
};

/**
 * Split a RegExp source at its top-level `|`s (outside groups, classes and
 * escapes). A miscount on an exotic source is caught by the `v` compile in
 * {@link htmlPattern}, which such a source fails.
 */
function topLevelAlternatives(source: string): Array<string> {
  const scanned = Array.reduce(
    Array.fromIterable(source),
    { done: Array.empty<string>(), current: "", escaped: false, classes: 0, groups: 0 },
    (state, char) => {
      const next = { ...state, current: state.current + char, escaped: false };
      if (state.escaped) return next;
      if (char === "\\") return { ...next, escaped: true };
      if (char === "[") return { ...next, classes: state.classes + 1 };
      if (char === "]") return { ...next, classes: Math.max(0, state.classes - 1) };
      if (state.classes > 0) return next;
      if (char === "(") return { ...next, groups: state.groups + 1 };
      if (char === ")") return { ...next, groups: state.groups - 1 };
      return char === "|" && state.groups === 0
        ? { ...next, done: [...state.done, state.current], current: "" }
        : next;
    },
  );
  return [...scanned.done, scanned.current];
}

/** Compile `pattern` the way HTML compiles a `pattern` attribute. */
const compilesAsHtmlPattern = Option.liftThrowable(
  (pattern: string) => new RegExp(`^(?:${pattern})$`, "v"),
);

/**
 * The HTML `pattern` attribute equivalent to `Schema.isPattern(new
 * RegExp(source, flags))`, if there is one. HTML anchors the attribute
 * (`^(?:…)$`) and compiles it with the `v` flag, so only a source anchored at
 * both ends of every top-level alternative, with no flag that changes what it
 * matches (`i`, `m`, `s`, `y`), and valid under `v`, carries over; anything
 * else is left to schema validation rather than risk the browser rejecting a
 * value the schema accepts.
 */
function htmlPattern(source: string, flags: string): Option.Option<string> {
  if (!/^[dguv]*$/.test(flags)) return Option.none();
  const alternatives = topLevelAlternatives(source);
  const anchored = Array.every(
    alternatives,
    (alternative) => alternative.startsWith("^") && endsWithAnchor(alternative),
  );
  if (!anchored) return Option.none();
  const pattern = alternatives.length === 1 ? source.slice(1, -1) : source;
  return Option.as(compilesAsHtmlPattern(pattern), pattern);
}

/**
 * A patch from one check's `representation.payload`, decoded through
 * `payload` first: a payload without the shape the check constructor
 * publishes yields no patch rather than a malformed one.
 */
const patchFrom =
  <A>(payload: Schema.Codec<A>, toPatch: (decoded: A) => ConstraintPatch) =>
  (json: Schema.Json): Option.Option<ConstraintPatch> =>
    Option.map(Schema.decodeUnknownOption(payload)(json), toPatch);

/**
 * One constraint patch per recognised representation id — the built-in
 * checks that map onto a native HTML attribute — each decoding the payload
 * shape that check's constructor in `effect/Schema` publishes (e.g.
 * `isMinLength` writes `{ id: "effect/schema/isMinLength", payload: {
 * minLength } }`). An id with no entry here (an unannotated custom filter, or
 * a built-in check with no HTML equivalent) derives nothing. `isInt` isn't a
 * patch: it makes `step` fall back to `1` and lets an exclusive bound tighten
 * to an inclusive one, so it's handled in {@link constraintFromChecks}.
 */
const payloadPatches: Record.ReadonlyRecord<
  string,
  (payload: Schema.Json) => Option.Option<ConstraintPatch>
> = {
  "effect/schema/isMinLength": patchFrom(Schema.Struct({ minLength: Schema.Finite }), (part) => ({
    minlength: part.minLength,
  })),
  "effect/schema/isMaxLength": patchFrom(Schema.Struct({ maxLength: Schema.Finite }), (part) => ({
    maxlength: part.maxLength,
  })),
  "effect/schema/isBetweenLength": patchFrom(
    Schema.Struct({ minimum: Schema.Finite, maximum: Schema.Finite }),
    (part) => ({ minlength: part.minimum, maxlength: part.maximum }),
  ),
  "effect/schema/isPattern": patchFrom(
    Schema.Struct({ source: Schema.String, flags: Schema.optionalKey(Schema.String) }),
    (part) =>
      Option.match(htmlPattern(part.source, part.flags ?? ""), {
        onNone: () => ({}),
        onSome: (pattern) => ({ pattern }),
      }),
  ),
  "effect/schema/isGreaterThan": patchFrom(
    Schema.Struct({ exclusiveMinimum: Schema.Finite }),
    (part) => ({ exclusiveMinimum: part.exclusiveMinimum }),
  ),
  "effect/schema/isGreaterThanOrEqualTo": patchFrom(
    Schema.Struct({ minimum: Schema.Finite }),
    (part) => ({ minimum: part.minimum }),
  ),
  "effect/schema/isLessThan": patchFrom(
    Schema.Struct({ exclusiveMaximum: Schema.Finite }),
    (part) => ({ exclusiveMaximum: part.exclusiveMaximum }),
  ),
  "effect/schema/isLessThanOrEqualTo": patchFrom(
    Schema.Struct({ maximum: Schema.Finite }),
    (part) => ({ maximum: part.maximum }),
  ),
  "effect/schema/isBetween": patchFrom(
    Schema.Struct({ minimum: Schema.Finite, maximum: Schema.Finite }),
    (part) => ({ minimum: part.minimum, maximum: part.maximum }),
  ),
  "effect/schema/isMultipleOf": patchFrom(Schema.Struct({ divisor: Schema.Finite }), (part) => ({
    divisor: part.divisor,
  })),
  "effect-forms/isMimeType": patchFrom(
    Schema.Struct({ accept: Schema.Array(Schema.String) }),
    (part) => ({ accept: part.accept.join(",") }),
  ),
};

/**
 * Look up `payloadPatches[representation.id]` (an own key, never an inherited
 * one) and apply it to the representation's payload.
 */
const applyPayloadPatch = (
  representation: SchemaRepresentation.RepresentationAnnotation,
): Option.Option<ConstraintPatch> =>
  Option.flatMap(Record.get(payloadPatches, representation.id), (patch) =>
    patch(representation.payload),
  );
/** Whether a check is `Schema.isInt` (it implies `step="1"`, not an attribute payload). */
const isIntCheck = (representation: SchemaRepresentation.RepresentationAnnotation): boolean =>
  representation.id === "effect/schema/isInt";

/** The checks' contributions so far; see {@link ConstraintPatch}. */
interface Settled {
  readonly minlength: Option.Option<number>;
  readonly maxlength: Option.Option<number>;
  readonly pattern: Option.Option<string>;
  readonly minimum: Option.Option<number>;
  readonly maximum: Option.Option<number>;
  readonly exclusiveMinimum: Option.Option<number>;
  readonly exclusiveMaximum: Option.Option<number>;
  readonly divisor: Option.Option<number>;
  readonly accept: Option.Option<string>;
}

/** Combine two optional bounds, keeping the tighter one. */
const tighter =
  (pick: (a: number, b: number) => number) =>
  (left: Option.Option<number>, right: Option.Option<number>): Option.Option<number> =>
    Option.zipWith(left, right, pick).pipe(
      Option.orElse(() => left),
      Option.orElse(() => right),
    );
const tighterMin = tighter(Math.max);
const tighterMax = tighter(Math.min);

/** Fold one check's patch in: every check applies, so bounds keep the tighter value. */
const settle = (settled: Settled, patch: ConstraintPatch): Settled => ({
  minlength: tighterMin(settled.minlength, Option.fromUndefinedOr(patch.minlength)),
  maxlength: tighterMax(settled.maxlength, Option.fromUndefinedOr(patch.maxlength)),
  pattern: Option.orElse(Option.fromUndefinedOr(patch.pattern), () => settled.pattern),
  minimum: tighterMin(settled.minimum, Option.fromUndefinedOr(patch.minimum)),
  maximum: tighterMax(settled.maximum, Option.fromUndefinedOr(patch.maximum)),
  exclusiveMinimum: tighterMin(
    settled.exclusiveMinimum,
    Option.fromUndefinedOr(patch.exclusiveMinimum),
  ),
  exclusiveMaximum: tighterMax(
    settled.exclusiveMaximum,
    Option.fromUndefinedOr(patch.exclusiveMaximum),
  ),
  divisor: Option.orElse(Option.fromUndefinedOr(patch.divisor), () => settled.divisor),
  // One list is enough: it offers every file that satisfies them all.
  accept: Option.orElse(Option.fromUndefinedOr(patch.accept), () => settled.accept),
});

const unsettled: Settled = {
  minlength: Option.none(),
  maxlength: Option.none(),
  pattern: Option.none(),
  minimum: Option.none(),
  maximum: Option.none(),
  exclusiveMinimum: Option.none(),
  exclusiveMaximum: Option.none(),
  divisor: Option.none(),
  accept: Option.none(),
};

/**
 * The inclusive bound HTML can carry for an exclusive one: on an integer
 * field, the next integer inward; otherwise none, since `min` / `max` are
 * inclusive and would accept the bound the schema rejects.
 */
const inclusiveFrom = (
  exclusive: Option.Option<number>,
  integer: boolean,
  inward: 1 | -1,
): Option.Option<number> =>
  integer
    ? Option.map(Option.filter(exclusive, globalThis.Number.isInteger), (count) => count + inward)
    : Option.none();

/**
 * The `step` to emit: the divisor, else `1` on an integer field, whichever
 * agrees with HTML's step base (`min` when present, so a step is emitted only
 * when `min` is itself a multiple of it).
 */
const stepFor = (
  divisor: Option.Option<number>,
  integer: boolean,
  min: Option.Option<number>,
): Option.Option<number> =>
  Array.findFirst(Array.getSomes([divisor, integer ? Option.some(1) : Option.none()]), (step) =>
    Option.match(min, { onNone: () => true, onSome: (size) => Number.remainder(size, step) === 0 }),
  );

/** The input `type` for a value the schema or one of its checks gives a `format`. */
const formatTypes: Record.ReadonlyRecord<string, InputType> = {
  email: "email",
  uri: "url",
  url: "url",
  date: "date",
  time: "time",
};

/** The input `type` for a value declared as one of Effect's own classes, by its `representation` id. */
const declarationTypes: Record.ReadonlyRecord<string, InputType> = {
  "effect/schema/File": "file",
  "effect/schema/Date": "date",
  "effect/schema/DateTimeUtc": "datetime-local",
  "effect/schema/URL": "url",
};

/** Whether a literal, or every member of a union, is one (an enumeration, for a `<select>`). */
const isEnumeration = (ast: SchemaAST.AST): boolean =>
  SchemaAST.isUnion(ast) ? Array.every(ast.types, isEnumeration) : SchemaAST.isLiteral(ast);

/**
 * The `type` for the leaf `ast`, by what it decodes to and what the input
 * would hold: a number the form holds as a number or as text, a boolean it
 * holds as one, or a class an input has a control for, held as text (or as
 * itself, for a file).
 */
const typeOf = (
  ast: SchemaAST.AST,
  filters: ReadonlyArray<SchemaAST.Filter<never>>,
): Option.Option<InputType> => {
  const encoded = SchemaAST.toEncoded(ast);
  const isText = SchemaAST.isString(encoded);
  if (SchemaAST.isNumber(ast)) {
    return isText || SchemaAST.isNumber(encoded) ? Option.some("number") : Option.none();
  }
  const isFlag =
    SchemaAST.isBoolean(encoded) ||
    (SchemaAST.isLiteral(encoded) && Predicate.isBoolean(encoded.literal));
  if (isFlag) return Option.some("checkbox");
  if (SchemaAST.isDeclaration(ast)) {
    const representation = ast.annotations?.["representation"];
    const id = Predicate.hasProperty(representation, "id") ? representation.id : undefined;
    return Option.filter(
      Predicate.isString(id) ? Record.get(declarationTypes, id) : Option.none(),
      (type) => isText || type === "file",
    );
  }
  const formats = [
    SchemaAST.resolve(ast)?.format,
    ...Array.map(filters, (filter) => filter.annotations?.format),
  ];
  return Array.findFirst(Array.filter(formats, Predicate.isString), (format) =>
    Record.get(formatTypes, format),
  ).pipe(Option.filter(() => isText));
};

/** The `formInput` annotation of a field: on its key, its type, or the type an optional wraps. */
const formInputOf = (outer: SchemaAST.AST, inner: SchemaAST.AST): FormInput => {
  const annotations = [
    outer.context?.annotations,
    SchemaAST.resolve(outer),
    SchemaAST.resolve(inner),
  ];
  return Array.findFirst(annotations, (found) =>
    Schema.decodeUnknownOption(FormInput)(found?.["formInput"]),
  ).pipe(Option.getOrElse((): FormInput => ({})));
};

/** `{ [key]: value }` when `value` is present, else `{}`, for spreading into a leaf. */
const present = <A>(value: Option.Option<A>, field: (a: A) => InputConstraint): InputConstraint =>
  Option.match(value, { onNone: () => ({}), onSome: field });

/**
 * Derive an {@link InputConstraint}'s refinement attributes from the checks
 * attached to `outer` (the property's own type, e.g. the union wrapping an
 * optional field) and `inner` (the unwrapped leaf). Every check applies, so
 * bounds keep the tighter value. A check whose `representation` annotation
 * has no recognised id (an unannotated custom filter) is skipped: there is no
 * attribute to derive from it. Where HTML can't express a check exactly (an
 * exclusive bound on a non-integer field, a divisor out of step with `min`)
 * the attribute is omitted, so the browser never rejects a value the schema
 * accepts.
 */
function constraintFromChecks(outer: SchemaAST.AST, inner: SchemaAST.AST): InputConstraint {
  const filters =
    inner === outer
      ? flattenChecks(outer.checks)
      : [...flattenChecks(outer.checks), ...flattenChecks(inner.checks)];
  const representations = Array.flatMap(filters, (filter) => {
    const representation = filter.annotations?.representation;
    return representation === undefined ? [] : [representation];
  });

  const settled = Array.reduce(representations, unsettled, (out, representation) =>
    Option.match(applyPayloadPatch(representation), {
      onNone: () => out,
      onSome: (patch) => settle(out, patch),
    }),
  );
  const input = {
    ...present(typeOf(inner, filters), (type) => ({ type })),
    ...present(settled.accept, (accept) => ({ accept })),
    ...formInputOf(outer, inner),
  };
  const integer = Array.some(representations, isIntCheck);
  const min = tighterMin(settled.minimum, inclusiveFrom(settled.exclusiveMinimum, integer, 1));
  const max = tighterMax(settled.maximum, inclusiveFrom(settled.exclusiveMaximum, integer, -1));
  const step = Option.orElse(stepFor(settled.divisor, integer, min), () =>
    input.type === "number" ? Option.some("any" as const) : Option.none(),
  );
  return {
    ...input,
    ...present(min, (value) => ({ min: value })),
    ...present(max, (value) => ({ max: value })),
    ...present(settled.minlength, (minlength) => ({ minlength })),
    ...present(settled.maxlength, (maxlength) => ({ maxlength })),
    ...present(settled.pattern, (pattern) => ({ pattern })),
    ...present(step, (value) => ({ step: value })),
  };
}

/**
 * Whether `ast` is a homogeneous array/list — `Schema.Array(item)` or
 * `Schema.NonEmptyArray(item)` — as opposed to a fixed-shape tuple with
 * differently-typed positional elements. Only a homogeneous array has a
 * single item schema to descend into; a tuple's elements each need their own
 * constraint, which this leaf-per-key tree can't represent, so it's left to
 * `overrides`.
 */
function homogeneousItem(ast: SchemaAST.Arrays): Option.Option<SchemaAST.AST> {
  if (ast.rest.length !== 1) return Option.none();
  const item = Array.getUnsafe(ast.rest, 0);
  return Array.match(ast.elements, {
    onEmpty: () => Option.some(item),
    onNonEmpty: (elements) =>
      elements.length === 1 && elements[0] === item ? Option.some(item) : Option.none(),
  });
}

/** Whether an array schema rejects the empty list. */
const isNonEmptyList = (ast: SchemaAST.Arrays): boolean =>
  Array.isReadonlyArrayNonEmpty(ast.elements) ||
  Array.some(flattenChecks(ast.checks), (filter) =>
    Option.exists(Option.fromUndefinedOr(filter.annotations?.representation), (representation) =>
      Option.exists(applyPayloadPatch(representation), (patch) => (patch.minlength ?? 0) > 0),
    ),
  );

/**
 * The constraint for a list one control holds: an item's attributes with
 * `multiple`, `required` only where the list can't be empty.
 */
const multipleOf = (
  list: SchemaAST.Arrays,
  required: boolean,
  item: InputConstraint,
): InputConstraint => ({ ...item, multiple: true, required: required && isNonEmptyList(list) });

/**
 * Derive the constraint (or nested tree) for one property/item type: a
 * struct descends into its properties, a homogeneous array descends into its
 * item type (the array's own length checks have no native equivalent for a
 * repeated field, so they're not derived) while folding the array's own
 * optionality into the item's `required`, and anything else is a leaf whose
 * `required` comes from optionality and whose refinement attributes come
 * from {@link constraintFromChecks}.
 */
function constraintsForType(type: SchemaAST.AST): InputConstraint | InputConstraints {
  const required = !isOptional(type);
  const inner = unwrapOptional(type);
  if (SchemaAST.isObjects(inner)) {
    return constraintsForObjects(inner);
  }
  if (SchemaAST.isArrays(inner)) {
    return Option.match(homogeneousItem(inner), {
      onNone: (): InputConstraint => ({ required }),
      onSome: (item) => {
        const derived = constraintsForType(item);
        if (!isLeafConstraint(derived)) return derived;
        const itemConstraints = { ...derived, ...formInputOf(type, inner) };
        const isMultiple =
          itemConstraints.multiple ??
          (itemConstraints.type === "file" || isEnumeration(unwrapOptional(item)));
        return isMultiple
          ? multipleOf(inner, required, itemConstraints)
          : { ...itemConstraints, required: required && itemConstraints.required !== false };
      },
    });
  }
  const constraint = constraintFromChecks(type, inner);
  // `required` on a checkbox means "must be ticked", which only a literal `true` says.
  const isRequired =
    constraint.type === "checkbox"
      ? required && SchemaAST.isLiteral(inner) && inner.literal === true
      : required;
  return { ...constraint, required: isRequired };
}

/** Build the constraint tree for one object AST node. */
function constraintsForObjects(ast: SchemaAST.Objects): InputConstraints {
  return Record.fromEntries(
    Array.map(
      ast.propertySignatures,
      (ps) => [String(ps.name), constraintsForType(ps.type)] as const,
    ),
  );
}

/** Deep-merge constraint overrides over a derived tree. */
function mergeConstraints(base: InputConstraints, overrides: InputConstraints): InputConstraints {
  const merged = Array.flatMap(
    Record.keys<string, InputConstraints[string]>(overrides),
    (key): Array<readonly [string, InputConstraint | InputConstraints]> => {
      const override = overrides[key];
      if (override === undefined) return [];
      const existing = base[key];
      if (existing !== undefined && !isLeafConstraint(existing) && !isLeafConstraint(override)) {
        return [[key, mergeConstraints(existing, override)]];
      }
      if (existing !== undefined && isLeafConstraint(existing) && isLeafConstraint(override)) {
        return [[key, { ...existing, ...override }]];
      }
      return [[key, override]];
    },
  );
  return { ...base, ...Record.fromEntries(merged) };
}

/**
 * Derive the {@link InputConstraints} for a struct schema. Non-struct schemas
 * yield an empty tree. `overrides` (deep-merged over the derived tree, and
 * winning on conflict) is the seam for anything the AST walk does not infer.
 *
 * @example
 * ```ts
 * import * as Schema from "effect/Schema"
 * import { Constraints } from "@thomasfosterau/effect-forms"
 *
 * const Signup = Schema.Struct({
 *   name: Schema.String.check(Schema.isMinLength(2)),
 *   nickname: Schema.optional(Schema.String),
 * })
 * console.log(Constraints.constraintsFromSchema(Signup))
 * // { name: { required: true, minlength: 2 }, nickname: { required: false } }
 * ```
 */
export function constraintsFromSchema(
  schema: Schema.Top,
  overrides: InputConstraints = {},
): InputConstraints {
  const ast = schema.ast;
  const base = SchemaAST.isObjects(ast) ? constraintsForObjects(ast) : {};
  return mergeConstraints(base, overrides);
}

/** Whether any input in the tree is a file input, so its form must post as `multipart/form-data`. */
export const hasFileInput = (constraints: InputConstraints): boolean =>
  Array.some(
    Array.filter(
      Record.values<string, InputConstraints[string]>(constraints),
      Predicate.isNotUndefined,
    ),
    (node) => (isLeafConstraint(node) ? node.type === "file" : hasFileInput(node)),
  );

/**
 * Read the {@link InputConstraint} leaf at `path` in an {@link InputConstraints}
 * tree, defaulting to `{}` when `path` has no derived constraints. Array
 * indices in `path` are skipped rather than descended into — the tree has no
 * per-item nodes to index into, since {@link constraintsForType} derives one
 * constraint (or branch) per *field*, shared by every item at that field. A
 * bare item path (`tags[0]`) resolves to that shared leaf; a path that
 * continues past the index into a struct item's own field (`items[0].label`)
 * skips the index and resolves straight to `label`'s derived constraint.
 */
export function constraintAt(constraints: InputConstraints, path: FormPath): InputConstraint {
  // Index segments are skipped (a list's items share one constraint). Once a
  // string segment runs past a leaf or off the tree the accumulator is
  // `None`, and stays so for every later segment.
  return Array.reduce(
    path,
    Option.some<InputConstraint | InputConstraints>(constraints),
    (current, segment) =>
      Predicate.isNumber(segment)
        ? current
        : Option.flatMap(current, (node) =>
            isLeafConstraint(node) ? Option.none() : Option.fromUndefinedOr(node[segment]),
          ),
  ).pipe(
    Option.filter(isLeafConstraint),
    Option.getOrElse((): InputConstraint => ({})),
  );
}
