/**
 * Tainted-field tracking: which fields differ from the values a form was
 * seeded with. {@link computeTainted} diffs two data trees into a nested
 * boolean tree mirroring their shape, for "unsaved changes" displays,
 * navigation guards and change detection.
 *
 * @module effect-forms/Tainted
 */

import * as Array from "effect/Array";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import type { FormPath } from "./Issues.ts";
import { type FormValue, isBlob } from "./Path.ts";

/** A nested tree mirroring the form data, `true` where a leaf has changed. */
export interface TaintedFields {
  readonly [key: string]: boolean | TaintedFields | undefined;
}

/**
 * A form-data object or array read through its own string keys: each own
 * enumerable key of a {@link FormValue} container holds a `FormValue`.
 */
type Indexable = { readonly [key: string]: FormValue };

/** An object or array holding children (a `Date` or `Blob` is a leaf), indexable by its own string keys. */
const isObject = <V extends FormValue>(value: V): value is V & Indexable =>
  Predicate.isObjectOrArray(value) && !Predicate.isDate(value) && !isBlob(value);

/** What identifies a `File` (or `Blob`) short of reading it: a structured clone keeps all of these. */
const blobIdentity = (blob: Blob): ReadonlyArray<string | number> => [
  blob.size,
  blob.type,
  ...(Predicate.hasProperty(blob, "name") ? [String(blob.name)] : []),
  ...(Predicate.hasProperty(blob, "lastModified") ? [Number(blob.lastModified)] : []),
];

/** The union of both containers' own enumerable keys, `left`'s first. */
const unionKeys = (left: Indexable, right: Indexable): Array<string> =>
  Array.union(Record.keys(left), Record.keys(right));

/**
 * Structural deep equality for form data trees of the same type. `Date`s
 * compare by time, and `Blob`s / `File`s by size, type, name and modification
 * time (their content is not read).
 */
export function deepEqual<A extends FormValue>(left: A, right: A): boolean {
  if (left === right) return true;
  if (Predicate.isDate(left) && Predicate.isDate(right))
    return Object.is(left.getTime(), right.getTime());
  if (isBlob(left) && isBlob(right)) return deepEqual(blobIdentity(left), blobIdentity(right));
  if (globalThis.Array.isArray(left) && globalThis.Array.isArray(right)) {
    return (
      left.length === right.length && left.every((item, index) => deepEqual(item, right[index]))
    );
  }
  if (isObject(left) && isObject(right)) {
    return Array.every(unionKeys(left, right), (key) => deepEqual(left[key], right[key]));
  }
  return false;
}

/** Whether two containers are the same kind (both arrays, or both plain objects). */
const sameKind = <A extends FormValue>(left: A, right: A): boolean =>
  globalThis.Array.isArray(left) === globalThis.Array.isArray(right);

/**
 * Compare `current` against `original`, returning the nested tainted tree.
 * A changed scalar leaf is `true`; an unchanged leaf is omitted; nested objects
 * **and arrays** recurse (array elements keyed by index), so a single changed
 * row taints only that index — `taintedAt(["items", 2, "name"])` stays precise.
 * Keys present in either side are considered.
 */
export function computeTainted<A extends FormValue>(original: A, current: A): TaintedFields {
  if (original === current) return {};
  if (!isObject(original) || !isObject(current) || !sameKind(original, current)) return {};

  return Record.fromEntries(
    Array.flatMap(
      unionKeys(original, current),
      (key): Array<readonly [string, boolean | TaintedFields]> => {
        const before = original[key];
        const after = current[key];
        if (isObject(before) && isObject(after) && sameKind(before, after)) {
          const nested = computeTainted(before, after);
          return Record.isEmptyReadonlyRecord(nested) ? [] : [[key, nested]];
        }
        return deepEqual(before, after) ? [] : [[key, true]];
      },
    ),
  );
}

/** Whether anything in the tree is tainted. */
export function isAnyTainted(tainted: TaintedFields): boolean {
  return Array.some(Record.values(tainted), (value) =>
    Predicate.isUndefined(value) ? false : Predicate.isBoolean(value) ? value : isAnyTainted(value),
  );
}

/** Whether the field at `path` (or anything beneath it) is tainted. */
export function isTaintedAt(tainted: TaintedFields, path: FormPath): boolean {
  const go = (node: Option.Option<boolean | TaintedFields>, rest: FormPath): boolean =>
    Option.exists(node, (present) =>
      Array.match(rest, {
        onEmpty: () => (Predicate.isBoolean(present) ? present : isAnyTainted(present)),
        onNonEmpty: (segments) =>
          Predicate.isBoolean(present)
            ? present
            : go(
                Option.fromUndefinedOr(present[String(Array.headNonEmpty(segments))]),
                Array.tailNonEmpty(segments),
              ),
      }),
    );
  return go(Option.some(tainted), path);
}

/**
 * Flatten a {@link TaintedFields} tree into the list of leaf {@link FormPath}s
 * that actually changed, in depth-first order — the per-field-changed events
 * a reactive store needs to run per-field validators / clear a superseded
 * server error at exactly the field that moved (as opposed to `isAnyTainted`,
 * which only says *something* changed).
 */
export function taintedLeafPaths(tainted: TaintedFields): FormPath[] {
  const walk = (node: TaintedFields, path: Array<string | number>): FormPath[] =>
    Array.flatMap(Record.toEntries(node), ([key, value]): FormPath[] => {
      if (Predicate.isUndefined(value)) return [];
      const segment: string | number = /^\d+$/.test(key) ? Number(key) : key;
      if (Predicate.isBoolean(value)) return value ? [[...path, segment]] : [];
      return walk(value, [...path, segment]);
    });

  return walk(tainted, []);
}
