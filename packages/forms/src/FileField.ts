/**
 * File fields: schemas for `<input type="file">` whose allowed types, size
 * and count are checked before an upload and derived into the input's own
 * attributes, and the JSON-safe stand-in for a file in a form state.
 *
 * @module effect-forms/FileField
 */

import * as Array from "effect/Array";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";
import type * as SchemaAST from "effect/SchemaAST";
import type * as Types from "effect/Types";
import type { FormInput } from "./Constraints.ts";
import { type FormValue, isBlob } from "./Path.ts";

/** What a form state holds in place of a file, which JSON can't carry. */
export type FileDescriptor = {
  /** The file's name; `""` for a `Blob`. */
  readonly name: string;
  /** Its size in bytes. */
  readonly size: number;
  /** Its MIME type; `""` where the browser knew none. */
  readonly type: string;
};

/**
 * `T` with every file replaced by its {@link FileDescriptor}. An untyped tree
 * (`FormValue`) stays one.
 */
export type WithoutFiles<T> = [FormValue] extends [T]
  ? T
  : T extends Blob
    ? FileDescriptor
    : T extends Date
      ? T
      : T extends object
        ? { readonly [K in keyof T]: WithoutFiles<T[K]> }
        : T;

/** The {@link FileDescriptor} of `file`. */
export const describe = (file: Blob): FileDescriptor => ({
  name: Predicate.hasProperty(file, "name") && Predicate.isString(file.name) ? file.name : "",
  size: file.size,
  type: file.type,
});

type FormRecord = { readonly [key: string]: FormValue };

const isList = (value: FormValue): value is ReadonlyArray<FormValue> => Array.isArray(value);

/** A plain object (not a class instance such as a `Date`). */
const isPlainRecord = (value: FormValue): value is FormRecord => {
  if (!Predicate.isObject(value)) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

const describeIn = (value: FormValue): FormValue => {
  if (isBlob(value)) return { ...describe(value) };
  if (isList(value)) return Array.map(value, describeIn);
  return isPlainRecord(value) ? Record.map(value, describeIn) : value;
};

/** `value` with every file in it replaced by its {@link FileDescriptor}. */
export function describeFiles<A>(value: A): WithoutFiles<A>;
// The walk replaces exactly the `Blob` leaves, as `WithoutFiles` does.
export function describeFiles(value: FormValue): FormValue {
  return describeIn(value);
}

const isFileList = (value: FormValue): value is Array.NonEmptyReadonlyArray<Blob> =>
  isList(value) && Array.isReadonlyArrayNonEmpty(value) && Array.every(value, isBlob);

const hasBlob = (value: FormValue): boolean =>
  isBlob(value) || (isList(value) && Array.some(value, isBlob));

const keepIn = (next: FormValue, held: FormValue): FormValue => {
  if (isBlob(held) || isFileList(held)) return hasBlob(next) ? next : held;
  if (isList(held) && isList(next)) {
    return Array.map(next, (item, index) => keepIn(item, held[index]));
  }
  if (!isPlainRecord(held) || !isPlainRecord(next)) return next;
  const kept = Record.map(held, (value, key) => keepIn(next[key], value));
  return { ...next, ...Record.filter(kept, (value) => value !== undefined) };
};

/**
 * `next` with the files `held` has where `next` has none. A server can't send
 * a file back, so its answer to a refused form would otherwise lose the files
 * the user chose.
 */
export function keepFiles<A>(next: A, held: A): A;
// Only puts back files the same form held at the same places.
export function keepFiles(next: FormValue, held: FormValue): FormValue {
  return keepIn(next, held);
}

/** `type` without its parameters (`text/plain;charset=utf-8`), in lower case. */
const essence = (type: string): string => type.replace(/;.*$/s, "").trim().toLowerCase();

/** Whether `file` matches one entry of an `accept` list: a type, `image/*`, or an extension. */
const matches = (file: { readonly type: string; readonly name?: string }, entry: string) => {
  const wanted = entry.trim().toLowerCase();
  if (wanted.startsWith(".")) return (file.name ?? "").toLowerCase().endsWith(wanted);
  const type = essence(file.type);
  return wanted.endsWith("/*") ? type.startsWith(wanted.slice(0, -1)) : type === wanted;
};

/**
 * Check that a file has one of the types in `accept`: MIME types
 * (`image/png`), wildcards (`image/*`) and extensions (`.csv`), as in the
 * HTML attribute, which {@link module:effect-forms/Constraints} derives from
 * it.
 *
 * The browser names the type from the file's extension, and anyone can post
 * another, so this doesn't show what a file holds: check its contents on the
 * server before trusting it.
 *
 * @example
 * ```ts
 * import * as Schema from "effect/Schema"
 * import { FileField } from "@thomasfosterau/effect-forms"
 *
 * const Image = Schema.File.check(FileField.isMimeType(["image/*"]))
 * console.log(Schema.is(Image)(new File([], "a.png", { type: "image/png" }))) // true
 * console.log(Schema.is(Image)(new File([], "a.pdf", { type: "application/pdf" }))) // false
 * ```
 */
export const isMimeType = (
  accept: ReadonlyArray<string>,
  annotations?: Schema.Annotations.Filter,
): SchemaAST.Filter<{ readonly type: string; readonly name?: string }> =>
  Schema.makeFilter((file) => Array.some(accept, (entry) => matches(file, entry)), {
    identifier: "isMimeType",
    title: "isMimeType",
    description: "a file of an allowed type",
    expected: `a file of type ${accept.join(", ")}`,
    representation: { id: "effect-forms/isMimeType", payload: { accept: [...accept] } },
    ...annotations,
  });

/** `size` in the largest decimal unit it fills. */
const formatSize = (size: number): string => {
  const inUnit = (unit: number) => String(Math.round((size / unit) * 10) / 10);
  if (size >= 1_000_000) return `${inUnit(1_000_000)} MB`;
  return size >= 1000 ? `${inUnit(1000)} KB` : `${size} bytes`;
};

/** Messages for the checks of a file field, in place of the defaults. */
export interface FileMessages {
  readonly accept?: string;
  readonly maxSize?: string;
}

/** What {@link make} allows. */
export interface FileOptions {
  /** MIME types, wildcards (`image/*`) or extensions (`.csv`); any type when left out. */
  readonly accept?: ReadonlyArray<string>;
  /** The largest size, in bytes. */
  readonly maxSize?: number;
  readonly messages?: FileMessages;
}

/** What {@link many} allows: {@link FileOptions} for each file, and how many. */
export interface FilesOptions extends FileOptions {
  readonly minItems?: number;
  readonly maxItems?: number;
  readonly messages?: FileMessages & {
    readonly minItems?: string;
    readonly maxItems?: string;
  };
}

const ofType = (accept: ReadonlyArray<string>): string => `a file of type ${accept.join(", ")}`;
const ofSize = (maxSize: number): string => `a file of at most ${formatSize(maxSize)}`;

/** The annotations giving a check its default `expected` text and, if there is one, its own message. */
const worded = (expected: string, message?: string): Schema.Annotations.Filter => {
  const annotations: Types.Mutable<Schema.Annotations.Filter> = { expected };
  if (message !== undefined) annotations.message = message;
  return annotations;
};

/** What is wrong with each of `files`, by name: one control holds them all, so its field has the messages. */
const fileIssues = (files: ReadonlyArray<File>, options: FileOptions): ReadonlyArray<string> => {
  const { accept, maxSize, messages } = options;
  return Array.flatMap(files, (file) => [
    ...(accept !== undefined && !Array.some(accept, (entry) => matches(file, entry))
      ? [`${file.name}: ${messages?.accept ?? `expected ${ofType(accept)}`}`]
      : []),
    ...(maxSize !== undefined && file.size > maxSize
      ? [`${file.name}: ${messages?.maxSize ?? `expected ${ofSize(maxSize)}`}`]
      : []),
  ]);
};

const count = (total: number): string => (total === 1 ? "1 file" : `${total} files`);

/**
 * The schema of one file. Wrap it in `Schema.optional` for a field that may
 * be left empty.
 *
 * @example
 * ```ts
 * import * as Schema from "effect/Schema"
 * import { Constraints, FileField } from "@thomasfosterau/effect-forms"
 *
 * const Profile = Schema.Struct({
 *   avatar: FileField.make({ accept: ["image/png", "image/jpeg"], maxSize: 2_000_000 }),
 * })
 * console.log(Constraints.constraintsFromSchema(Profile))
 * // { avatar: { type: "file", accept: "image/png,image/jpeg", required: true } }
 * ```
 */
export const make = (options: FileOptions = {}): Schema.File => {
  const { accept, maxSize, messages } = options;
  const typed =
    accept === undefined
      ? Schema.File
      : Schema.File.check(isMimeType(accept, worded(ofType(accept), messages?.accept)));
  return maxSize === undefined
    ? typed
    : typed.check(Schema.isMaxSize(maxSize, worded(ofSize(maxSize), messages?.maxSize)));
};

/**
 * The schema of a list of files from one `<input type="file" multiple>`,
 * which may be empty unless `minItems` says otherwise. The list's own field
 * has the messages about each file, which start with the file's name.
 *
 * @example
 * ```ts
 * import * as Schema from "effect/Schema"
 * import { Constraints, FileField } from "@thomasfosterau/effect-forms"
 *
 * const Report = Schema.Struct({
 *   attachments: FileField.many({ accept: ["application/pdf"], maxItems: 5 }),
 * })
 * console.log(Constraints.constraintsFromSchema(Report))
 * // { attachments: { type: "file", accept: "application/pdf", multiple: true, required: false } }
 * ```
 */
export const many = (options: FilesOptions = {}): Schema.$Array<Schema.File> => {
  const { accept, minItems, maxItems, messages } = options;
  const formInput: Types.Mutable<FormInput> = { type: "file", multiple: true };
  if (accept !== undefined) formInput.accept = accept.join(",");
  const files = Schema.Array(Schema.File).check(
    Schema.makeFilter((chosen: ReadonlyArray<File>) => fileIssues(chosen, options), {
      identifier: "areFilesAllowed",
      title: "areFilesAllowed",
      description: "files of an allowed type and size",
    }),
  );
  const atLeast =
    minItems === undefined
      ? files
      : files.check(
          Schema.isMinLength(minItems, worded(`at least ${count(minItems)}`, messages?.minItems)),
        );
  const atMost =
    maxItems === undefined
      ? atLeast
      : atLeast.check(
          Schema.isMaxLength(maxItems, worded(`at most ${count(maxItems)}`, messages?.maxItems)),
        );
  return atMost.annotate({ formInput });
};
