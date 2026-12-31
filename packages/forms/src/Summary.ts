/**
 * The error summary of a form, and the ids that tie it to the inputs: every
 * field message with its field's id and label, in the schema's field order.
 * Ids derive from the form's id and the field's path alone, so a server render
 * and the browser agree on them.
 *
 * @module effect-forms/Summary
 */

import * as Array from "effect/Array";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Record from "effect/Record";
import type * as Schema from "effect/Schema";
import * as SchemaAST from "effect/SchemaAST";
import { type FormErrors, getError, ROOT_ERROR_KEY } from "./Errors.ts";
import * as Field from "./Field.ts";
import type { FormPath } from "./Issues.ts";
import * as Path from "./Path.ts";

/** One line of an error summary: a message, and the field it is about. */
export interface Entry {
  /** The field's input id ({@link fieldId}): link to it as `#${fieldId}`. */
  readonly fieldId: string;
  /** The field's path in field-name notation (`author.name`, `tags[0]`). */
  readonly name: string;
  /** What to call the field — see {@link labelOf}. */
  readonly label: string;
  /** The message. */
  readonly message: string;
}

/** Where {@link labelOf} looks for a field's label. */
export interface LabelOptions {
  /** Labels by field name (`author.name`, `tags[0]`), ahead of the schema's. */
  readonly labels?: Readonly<Record<string, string>>;
  /** The form's schema, whose `title` annotations label its fields. */
  readonly schema?: Schema.Top;
}

/** Options for {@link make}. */
export interface SummaryOptions extends LabelOptions {
  /** The form's id, which prefixes every field id. */
  readonly id: string;
  /** Whether the messages at a path belong in the summary (all do by default). */
  readonly isVisible?: (path: FormPath) => boolean;
}

/**
 * The id of the input for the field at `path` in the form `formId`:
 * `signup-author.name`. Whitespace, which would split an ARIA id list, becomes
 * `_`.
 */
export const fieldId = (formId: string, path: FormPath): string =>
  `${formId}-${Path.toString(path)}`.replace(/\s/g, "_");

/** The id of the element listing that field's messages, for `aria-describedby`. */
export const errorsId = (formId: string, path: FormPath): string =>
  `${fieldId(formId, path)}-errors`;

/**
 * What to call the field at `path`: its entry in `labels`, else the schema's
 * `title` annotation ({@link Field.titleAt}), else its name.
 */
export const labelOf = (path: FormPath, options: LabelOptions): string => {
  const name = Path.toString(path);
  return Record.get(options.labels ?? {}, name).pipe(
    Option.orElse(() =>
      Option.flatMap(Option.fromUndefinedOr(options.schema), (schema) =>
        Field.titleAt(schema, path),
      ),
    ),
    Option.getOrElse(() => name),
  );
};

/** The struct or record AST at `path`, where the schema has one. */
const objectsAt = (
  schema: Option.Option<Schema.Top>,
  path: FormPath,
): Option.Option<SchemaAST.Objects> =>
  Option.flatMap(schema, (root) => Field.schemaAt(root, path)).pipe(
    Option.filter(SchemaAST.isObjects),
  );

/** Whether a tree node is a branch rather than a leaf's messages. */
const isBranch = (node: FormErrors | ReadonlyArray<string>): node is FormErrors =>
  !Array.isArray(node);

/** The paths in `errors` that carry messages of their own: a branch before its children, those in schema order. */
const pathsIn = (
  errors: FormErrors,
  schema: Option.Option<Schema.Top>,
  path: FormPath,
): ReadonlyArray<FormPath> => {
  const objects = objectsAt(schema, path);
  const positions = Option.match(objects, {
    onNone: (): Readonly<Record<string, number>> => ({}),
    onSome: (ast) =>
      Record.fromEntries(
        Array.map(ast.propertySignatures, (ps, index) => [String(ps.name), index] as const),
      ),
  });
  // A key the schema doesn't declare goes last; `Arr.sortWith` is stable.
  const fields = Array.filter(
    Record.keys<string, FormErrors[string]>(errors),
    (key) => key !== ROOT_ERROR_KEY,
  );
  const keys = Array.sortWith(
    fields,
    (key) => Option.getOrElse(Record.get(positions, key), () => Number.POSITIVE_INFINITY),
    Order.Number,
  );
  return Array.flatMap(keys, (key): ReadonlyArray<FormPath> => {
    // A record's numeric key is a name, not an index.
    const segment = Option.isNone(objects) && /^\d+$/.test(key) ? Number(key) : key;
    const child = errors[key];
    const here: FormPath = [...path, segment];
    if (child === undefined) return [];
    return isBranch(child) ? [here, ...pathsIn(child, schema, here)] : [here];
  });
};

/**
 * The error summary of `errors`: one {@link Entry} per field message, in the
 * schema's field order (a branch's own messages before its fields', array
 * items by index). The form's own messages (the root `_errors`) belong to no
 * field, so they are left out.
 *
 * @example
 * ```ts
 * import * as Schema from "effect/Schema"
 * import { Errors, Summary } from "@thomasfosterau/effect-forms"
 *
 * const schema = Schema.Struct({
 *   name: Schema.String.annotate({ title: "Full name" }),
 *   email: Schema.String,
 * })
 * const errors = Errors.issuesToErrors([
 *   { path: ["email"], message: "Required" },
 *   { path: ["name"], message: "Too short" },
 * ])
 * console.log(Summary.make(errors, { id: "signup", schema }))
 * // [
 * //   { fieldId: "signup-name", name: "name", label: "Full name", message: "Too short" },
 * //   { fieldId: "signup-email", name: "email", label: "email", message: "Required" },
 * // ]
 * ```
 */
export const make = (errors: FormErrors, options: SummaryOptions): ReadonlyArray<Entry> => {
  const { id, isVisible } = options;
  const all = pathsIn(errors, Option.fromUndefinedOr(options.schema), []);
  const paths = isVisible === undefined ? all : all.filter((path) => isVisible(path));
  return Array.flatMap(paths, (path) => {
    const field = {
      fieldId: fieldId(id, path),
      name: Path.toString(path),
      label: labelOf(path, options),
    };
    return Array.map(
      Option.getOrElse(getError(errors, path), () => []),
      (message): Entry => ({ ...field, message }),
    );
  });
};
