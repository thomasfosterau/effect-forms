/**
 * Structured parsing of an HTML form body into a plain object the schema can
 * decode.
 *
 * Browsers flatten structured data into `name=value` pairs using bracket /
 * dot path notation (`author.name`, `author[name]`, `tags[0]`, `tags[]`).
 * {@link formDataToObject} reverses that into a nested object / array tree —
 * the framework-neutral step that turns a form body into structured data, before handing it
 * to a validator. Coercion (strings → numbers / booleans / dates) is then the
 * schema's job: decode the result with a schema built from coercing leaves
 * (`Schema.FiniteFromString`, `Schema.BooleanFromString`, the {@link
 * module:effect-forms/Coerce} helpers, …).
 *
 * `File` values pass through untouched; repeated bare keys collapse into an
 * array. The parser is total and never throws.
 *
 * Field names are untrusted input, so an entry whose path names
 * `__proto__`, `constructor` or `prototype`, or an array index above
 * {@link maxArrayIndex}, is dropped, and the walk only ever descends into
 * containers the parser built itself.
 *
 * @module effect-forms/FormData
 */

import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as P from "effect/Predicate";
import * as R from "effect/Record";

/** Anything that can be parsed into a structured form object. */
export type FormBodySource =
  | FormData
  | URLSearchParams
  | Iterable<readonly [string, FormDataEntryValue | string]>;

/** A value in a parsed form body: a posted entry, or a container the path notation built. */
export type FormBodyValue = FormDataEntryValue | FormBodyRecord | Array<FormBodyValue>;

/** An object node of a parsed form body, keyed by path token — what {@link formDataToObject} returns. */
export interface FormBodyRecord {
  [token: string]: FormBodyValue;
}

/** A node the path notation descends into: an object or an array. */
type Container = FormBodyRecord | Array<FormBodyValue>;

/**
 * Whether a parsed value is a container to descend into. A posted `File` is a
 * leaf, like a string: a later path that runs through it replaces it.
 */
const isContainer = (value: FormBodyValue): value is Container =>
  Arr.isArray(value) || (P.isObject(value) && !(value instanceof File));

/** A pending path token, dropped when empty. */
const nonEmpty = (buffer: string): ReadonlyArray<string> => (buffer === "" ? [] : [buffer]);

/**
 * Split a flat field name into its path tokens. Supports dot notation
 * (`a.b`), bracket notation (`a[b]`, `a[0]`), and the trailing append form
 * (`a[]`, represented by an empty-string token). `"a[b][0]"` → `["a","b","0"]`;
 * `"a.b[]"` → `["a","b",""]`.
 */
export function parseFieldPath(name: string): string[] {
  const scanned = Arr.reduce(
    Arr.fromIterable(name),
    { tokens: Arr.empty<string>(), buffer: "", inBracket: false },
    ({ tokens, buffer, inBracket }, char) => {
      if (char === "[") {
        return { tokens: [...tokens, ...nonEmpty(buffer)], buffer: "", inBracket: true };
      }
      if (char === "]") return { tokens: [...tokens, buffer], buffer: "", inBracket: false };
      if (char === "." && !inBracket) {
        return { tokens: [...tokens, ...nonEmpty(buffer)], buffer: "", inBracket };
      }
      return { tokens, buffer: buffer + char, inBracket };
    },
  );
  const tokens = [...scanned.tokens, ...nonEmpty(scanned.buffer)];
  // A leading empty token can appear for names like `[0]`; drop it.
  return tokens.length > 1 && tokens[0] === "" ? tokens.slice(1) : tokens;
}

const isIndexToken = (token: string): boolean => token === "" || /^\d+$/.test(token);

/**
 * The largest explicit array index (`a[1000]`) the parser accepts; an entry
 * with a larger one is dropped, so a posted name can't allocate a huge sparse
 * array. Appending (`a[]`) is unbounded.
 */
export const maxArrayIndex = 1000;

/** Path tokens that would reach an object's prototype chain. */
const unsafeTokens: ReadonlyArray<string> = ["__proto__", "constructor", "prototype"];

/** Whether a path may be assigned: no prototype-reaching token, no oversized index. */
const isSafePath = (tokens: ReadonlyArray<string>): boolean =>
  Arr.every(
    tokens,
    (token) =>
      !Arr.contains(unsafeTokens, token) &&
      (token === "" || !isIndexToken(token) || Number(token) <= maxArrayIndex),
  );

/** Create the container a token should live in: array for index/append tokens. */
const makeContainer = (nextToken: string): Container => (isIndexToken(nextToken) ? [] : {});

const setOnContainer = (container: Container, token: string, value: FormBodyValue): void => {
  if (Arr.isArray(container)) {
    if (token === "") container.push(value);
    else container[Number(token)] = value;
  } else {
    container[token] = value;
  }
};

/** The value already at `token` in `container`, if any: own entries only, never inherited ones. */
const getFromContainer = (container: Container, token: string): Option.Option<FormBodyValue> =>
  Arr.isArray(container)
    ? Option.fromUndefinedOr(container[Number(token)])
    : R.get<string, FormBodyValue>(container, token);

/** Assign `value` deep into `root` along `tokens`, creating containers as needed. */
function assign(
  root: Container,
  tokens: Arr.NonEmptyReadonlyArray<string>,
  value: FormDataEntryValue,
): void {
  const last = Arr.lastNonEmpty(tokens);
  // Walk every token but the last, descending into (or creating) the
  // container each one names; `tokens[i + 1]` is the token after `token`.
  const node = Arr.reduce(Arr.initNonEmpty(tokens), root, (parent, token, i): Container => {
    const child = token === "" ? Option.none() : getFromContainer(parent, token);
    if (Option.isSome(child) && isContainer(child.value)) return child.value;
    const created = makeContainer(tokens[i + 1]);
    setOnContainer(parent, token, created);
    return created;
  });
  // A repeated bare key (no brackets) collapses into an array.
  if (last !== "" && !Array.isArray(node)) {
    const existing = getFromContainer(node, last);
    if (Option.isSome(existing)) {
      const arr = Array.isArray(existing.value) ? existing.value : [existing.value];
      arr.push(value);
      setOnContainer(node, last, arr);
      return;
    }
  }
  setOnContainer(node, last, value);
}

/** Normalise a source into `[name, value]` entries. */
function entriesOf(source: FormBodySource): Iterable<readonly [string, FormDataEntryValue]> {
  if (source instanceof FormData || source instanceof URLSearchParams) return source.entries();
  return source;
}

/**
 * Parse a form body into a nested object / array tree. Field names use dot or
 * bracket path notation (see {@link parseFieldPath}); repeated bare keys
 * become arrays; `File` values pass through. The result is ready to hand to
 * `Schema.decodeUnknown` with a schema whose leaves coerce the string inputs.
 *
 * @example
 * ```ts
 * import { FormData } from "@thomasfosterau/effect-forms"
 *
 * const body = new URLSearchParams([
 *   ["author.name", "Ada"],
 *   ["tags[]", "math"],
 *   ["tags[]", "engines"],
 * ])
 * console.log(FormData.formDataToObject(body))
 * // { author: { name: "Ada" }, tags: ["math", "engines"] }
 * ```
 */
export function formDataToObject(source: FormBodySource): FormBodyRecord {
  return Arr.reduce(entriesOf(source), R.empty<string, FormBodyValue>(), (root, [name, value]) => {
    const tokens = parseFieldPath(name);
    if (Arr.isReadonlyArrayNonEmpty(tokens) && isSafePath(tokens)) assign(root, tokens, value);
    return root;
  });
}

/** Read and parse a `Request`'s form body. Errors (e.g. wrong content-type) reject. */
export async function requestToObject(request: Request): Promise<FormBodyRecord> {
  const formData = await request.formData();
  return formDataToObject(formData);
}
