/**
 * Field definitions for the {@link module:effect-forms/FormBuilder}.
 *
 * A {@link FormBuilder} composes a form one field at a time. Each field is
 * either a **scalar** {@link FieldDef} (bound to a leaf schema) or an
 * **array** {@link ArrayFieldDef} (bound to an item schema — the field is a
 * list of that item). This module is the small vocabulary the builder is made
 * of: the two field shapes, their guards, the type-level projections that turn
 * a record of fields into the form's encoded / decoded data types, and the
 * default-value derivation used to seed a blank form (or a freshly-appended
 * array item).
 *
 * Defaults are *encoded* — an HTML form holds strings, so a scalar seeds to
 * `""`, an array to `[]`, and a nested struct recurses. Coercion back to the
 * decoded type is the schema's job at validate time (see
 * {@link module:effect-forms/Coerce}).
 *
 * @module effect-forms/Field
 */

import * as Array from "effect/Array";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import type * as Schema from "effect/Schema";
import * as SchemaAST from "effect/SchemaAST";
import type { FormPath } from "./Issues.ts";

/** A scalar field: a key bound to a leaf (or nested struct) schema. */
export interface FieldDef<K extends string, S extends Schema.Top> {
  readonly _tag: "field";
  readonly key: K;
  readonly schema: S;
}

/** An array field: a key bound to an item schema; the field is a list of items. */
export interface ArrayFieldDef<K extends string, S extends Schema.Top> {
  readonly _tag: "array";
  readonly key: K;
  readonly itemSchema: S;
}

/** Either field shape, with the key / schema types erased. */
export type AnyFieldDef = FieldDef<string, Schema.Top> | ArrayFieldDef<string, Schema.Top>;

/** A record of fields, keyed by field name — the builder's accumulated shape. */
export type FieldsRecord = Record<string, AnyFieldDef>;

/** Whether `def` is an {@link ArrayFieldDef}. */
export const isArrayFieldDef = (def: AnyFieldDef): def is ArrayFieldDef<string, Schema.Top> =>
  Predicate.isTagged(def, "array");

/** Whether `def` is a scalar {@link FieldDef}. */
export const isFieldDef = (def: AnyFieldDef): def is FieldDef<string, Schema.Top> =>
  Predicate.isTagged(def, "field");

/** Construct a scalar {@link FieldDef}. */
export const makeField = <K extends string, S extends Schema.Top>(
  key: K,
  schema: S,
): FieldDef<K, S> => ({ _tag: "field", key, schema });

/** Construct an {@link ArrayFieldDef}. */
export const makeArrayField = <K extends string, S extends Schema.Top>(
  key: K,
  itemSchema: S,
): ArrayFieldDef<K, S> => ({ _tag: "array", key, itemSchema });

/** The encoded (form-input) data type for a record of fields. */
export type EncodedFromFields<T extends FieldsRecord> = {
  readonly [K in keyof T]: T[K] extends FieldDef<string, infer S>
    ? S["Encoded"]
    : T[K] extends ArrayFieldDef<string, infer S>
      ? ReadonlyArray<S["Encoded"]>
      : never;
};

/** The decoded (validated) data type for a record of fields. */
export type DecodedFromFields<T extends FieldsRecord> = {
  readonly [K in keyof T]: T[K] extends FieldDef<string, infer S>
    ? S["Type"]
    : T[K] extends ArrayFieldDef<string, infer S>
      ? ReadonlyArray<S["Type"]>
      : never;
};

/**
 * Derive a blank *encoded* default from a schema AST: a struct recurses into
 * its properties, an array seeds to `[]`, and any scalar seeds to `""` (an
 * HTML input's empty value). Conservative by design — a value that will not
 * decode cleanly is still a valid *starting* value the user edits.
 */
export function defaultValue(schema: Schema.Top): BlankValue {
  return fromAst(schema.ast);
}

/**
 * Unwrap a union to its first structured (struct / array) member — an
 * `optional` / `NullOr` wrapper (`Struct | undefined` / `Struct | null`)
 * still resolves to the wrapped struct or array's AST rather than a scalar
 * fallback. Non-unions, and unions with no structured member, pass through.
 */
function unwrapToStructured(ast: SchemaAST.AST): SchemaAST.AST {
  if (!SchemaAST.isUnion(ast)) return ast;
  return Array.findFirst(ast.types, (member) => {
    const inner = unwrapToStructured(member);
    return SchemaAST.isObjects(inner) || SchemaAST.isArrays(inner)
      ? Option.some(inner)
      : Option.none();
  }).pipe(Option.getOrElse(() => ast));
}

/** A seeded blank value: `""` for a leaf, `[]` for an array, a struct of blanks for a struct. */
export type BlankValue = "" | Array<never> | BlankStruct;

/** A struct of {@link BlankValue}s, one per property — what {@link defaultEncodedValues} seeds. */
export interface BlankStruct {
  readonly [key: string]: BlankValue;
}

function fromAst(ast: SchemaAST.AST): BlankValue {
  const unwrapped = unwrapToStructured(ast);
  if (SchemaAST.isObjects(unwrapped)) {
    return Record.fromEntries(
      Array.map(unwrapped.propertySignatures, (ps) => [String(ps.name), fromAst(ps.type)] as const),
    );
  }
  if (SchemaAST.isArrays(unwrapped)) return [];
  return "";
}

/** The item AST of an {@link SchemaAST.Arrays} node: the rest (spread) type, or the first tuple element. */
function arrayElementAst(ast: SchemaAST.Arrays): Option.Option<SchemaAST.AST> {
  return Option.orElse(Array.head(ast.rest), () => Array.head(ast.elements));
}

/** Descend one array-index path segment from an (already-unwrapped) array AST. */
function stepIntoArray(ast: SchemaAST.AST): Option.Option<SchemaAST.AST> {
  if (!SchemaAST.isArrays(ast)) return Option.none();
  return arrayElementAst(ast);
}

/** Descend one struct-property path segment from an (already-unwrapped) struct AST. */
function stepIntoStruct(ast: SchemaAST.AST, key: string): Option.Option<SchemaAST.AST> {
  if (!SchemaAST.isObjects(ast)) return Option.none();
  return Array.findFirst(
    ast.propertySignatures,
    (propertySignature) => String(propertySignature.name) === key,
  ).pipe(Option.map((ps) => ps.type));
}

/** The type declared at `path`, still in any `optional` / `NullOr` wrapper it has there. */
function declaredAt(schema: Schema.Top, path: FormPath): Option.Option<SchemaAST.AST> {
  // Once a step finds no matching AST the accumulator is `None`, and stays so
  // for every later segment.
  return Array.reduce(path, Option.some(schema.ast), (current, segment) =>
    Option.flatMap(Option.map(current, unwrapToStructured), (ast) =>
      Predicate.isNumber(segment) ? stepIntoArray(ast) : stepIntoStruct(ast, segment),
    ),
  );
}

/**
 * Walk `schema`'s AST along `path` — through struct properties and array
 * elements alike — and return the AST found there, or `Option.none()` if
 * `path` doesn't resolve (a missing property, or a non-array indexed). Unlike
 * a {@link FieldsRecord} lookup, this works for any nesting depth and for
 * schemas built directly with `Form.make` (no builder involved).
 */
export function schemaAt(schema: Schema.Top, path: FormPath): Option.Option<SchemaAST.AST> {
  return Option.map(declaredAt(schema, path), unwrapToStructured);
}

/** The one member of an `optional` / `NullOr` union that isn't `undefined` or `null`. */
function wrappedMember(ast: SchemaAST.AST): Option.Option<SchemaAST.AST> {
  if (!SchemaAST.isUnion(ast)) return Option.none();
  const members = Array.filter(
    ast.types,
    (member) => !SchemaAST.isUndefined(member) && !SchemaAST.isNull(member),
  );
  return members.length === 1 ? Array.head(members) : Option.none();
}

/** The `title` on `ast`, or on the type an `optional` / `NullOr` wraps. */
function titleOf(ast: SchemaAST.AST): Option.Option<string> {
  return Option.orElse(Option.fromUndefinedOr(SchemaAST.resolveTitle(ast)), () =>
    Option.flatMap(wrappedMember(ast), titleOf),
  );
}

/**
 * The `title` annotation of the field at `path`: the one on its key
 * (`Schema.annotateKey`), else the one on its type.
 */
export function titleAt(schema: Schema.Top, path: FormPath): Option.Option<string> {
  return Option.flatMap(declaredAt(schema, path), (ast) =>
    Option.orElse(Option.fromUndefinedOr(ast.context?.annotations?.title), () => titleOf(ast)),
  ).pipe(Option.filter(Predicate.isString));
}

/**
 * Derive a blank encoded item for the array field at `path` (any nesting
 * depth) by walking `schema`'s AST there — the nested-array counterpart to
 * {@link defaultValue}. Returns `""` when `path` doesn't resolve to an array.
 */
export function defaultItemAt(schema: Schema.Top, path: FormPath): BlankValue {
  return schemaAt(schema, path).pipe(
    Option.filter(SchemaAST.isArrays),
    Option.flatMap(arrayElementAst),
    Option.match({ onNone: () => "", onSome: fromAst }),
  );
}

/** Seed a blank encoded value for every field: `[]` for arrays, `""` otherwise. */
export function defaultEncodedValues(fields: FieldsRecord): BlankStruct {
  return Record.map(fields, (def) => (isArrayFieldDef(def) ? [] : defaultValue(def.schema)));
}

/**
 * The schema-derived blank of a struct's fields `F`: one {@link BlankValue}
 * per field. Honestly typed — a blank need not be a valid encoded value (a
 * numeric field's encoded side is a number, its blank `""`).
 */
export type Blanks<F extends Schema.Struct.Fields> = Readonly<Record<keyof F & string, BlankValue>>;

/** Seed a {@link BlankValue} for every field of a `Schema.Struct`'s fields. */
export function blankValues<F extends Schema.Struct.Fields>(fields: F): Blanks<F> {
  const byName: Readonly<Record<keyof F & string, Schema.Constraint>> = fields;
  return Record.map(byName, (schema) => fromAst(schema.ast));
}
