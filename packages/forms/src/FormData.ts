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
 * `File` values pass through untouched; a repeated name collapses into an
 * array. All-index nodes become compacted arrays unless the schema expects a
 * record there. The parser is total and never throws.
 *
 * Field names are untrusted input, so an entry whose path names
 * `__proto__`, `constructor` or `prototype` is dropped, as is an array index
 * above {@link maxArrayIndex}, and the walk only ever descends into nodes the
 * parser built itself.
 *
 * @module effect-forms/FormData
 */

import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as R from "effect/Record";
import type * as Schema from "effect/Schema";
import * as SchemaAST from "effect/SchemaAST";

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

const isIndexToken = (token: string): boolean => /^\d+$/.test(token);

/**
 * The largest explicit array index (`a[1000]`) the parser accepts; a larger
 * one is dropped where the parser builds an array. Arrays are compacted, so
 * an index only orders items and never allocates a sparse array. Appending
 * (`a[]`) is unbounded, and under a record schema an all-digit token is a key,
 * not an index, so it isn't capped.
 */
export const maxArrayIndex = 1000;

/** Path tokens that would reach an object's prototype chain. */
const unsafeTokens: ReadonlyArray<string> = ["__proto__", "constructor", "prototype"];

/** Whether a path may be assigned: no prototype-reaching token. */
const isSafePath = (tokens: ReadonlyArray<string>): boolean =>
  !Arr.some(tokens, (token) => Arr.contains(unsafeTokens, token));

/** A posted value, or the values of a name posted more than once. */
class Leaf {
  constructor(readonly values: Array<FormDataEntryValue>) {}
}

/**
 * A node the path notation built, before it's known to be an array or an
 * object: its keyed children (own keys only; unsafe tokens never reach it)
 * and its appended (`a[]`) ones.
 */
class Branch {
  readonly keyed: Record<string, Slot> = R.empty();
  readonly appended: Array<Slot> = [];
}

type Slot = Leaf | Branch;

/**
 * Assign `value` deep into `root` along `tokens`, creating branches as needed.
 * A path that runs through a leaf replaces it with a branch, and a leaf posted
 * where a branch stands replaces the branch: the later entry wins. A name
 * posted again, bare or indexed, collects its values.
 */
function assign(
  root: Branch,
  tokens: Arr.NonEmptyReadonlyArray<string>,
  value: FormDataEntryValue,
): void {
  const last = Arr.lastNonEmpty(tokens);
  const node = Arr.reduce(Arr.initNonEmpty(tokens), root, (parent, token): Branch => {
    const existing = token === "" ? Option.none() : R.get(parent.keyed, token);
    if (Option.isSome(existing) && existing.value instanceof Branch) return existing.value;
    const created = new Branch();
    if (token === "") parent.appended.push(created);
    else parent.keyed[token] = created;
    return created;
  });
  if (last === "") {
    node.appended.push(new Leaf([value]));
    return;
  }
  const existing = R.get(node.keyed, last);
  if (Option.isSome(existing) && existing.value instanceof Leaf) existing.value.values.push(value);
  else node.keyed[last] = new Leaf([value]);
}

/** The members of an encoded AST that are objects or arrays: unions flattened, suspensions forced. */
function containersOf(ast: SchemaAST.AST): Array<SchemaAST.Objects | SchemaAST.Arrays> {
  if (SchemaAST.isSuspend(ast)) return containersOf(SchemaAST.toEncoded(ast.thunk()));
  if (SchemaAST.isUnion(ast)) return Arr.flatMap(ast.types, containersOf);
  return SchemaAST.isObjects(ast) || SchemaAST.isArrays(ast) ? [ast] : [];
}

/** The encoded AST expected under `token` (`""` for an appended item), if the schema says. */
const encodedChild = (
  encoded: Option.Option<SchemaAST.AST>,
  token: string,
): Option.Option<SchemaAST.AST> =>
  Option.flatMap(encoded, (ast) =>
    Arr.findFirst(containersOf(ast), (member): Option.Option<SchemaAST.AST> => {
      if (SchemaAST.isArrays(member)) {
        const positional = token === "" ? undefined : member.elements[Number(token)];
        return Option.fromUndefinedOr(positional ?? member.rest[0] ?? member.elements[0]);
      }
      return Arr.findFirst(member.propertySignatures, (ps) => String(ps.name) === token).pipe(
        Option.map((ps) => ps.type),
        Option.orElse(() =>
          Option.map(Arr.head(member.indexSignatures), (signature) => signature.type),
        ),
      );
    }),
  );

/** Whether the schema expects an object here and no array, so all-digit tokens stay keys. */
const expectsRecord = (encoded: Option.Option<SchemaAST.AST>): boolean =>
  Option.exists(encoded, (ast) => {
    const members = containersOf(ast);
    return Arr.some(members, SchemaAST.isObjects) && !Arr.some(members, SchemaAST.isArrays);
  });

function finaliseSlot(slot: Slot, encoded: Option.Option<SchemaAST.AST>): FormBodyValue {
  if (slot instanceof Branch) return finaliseBranch(slot, encoded);
  return slot.values.length === 1 ? slot.values[0] : [...slot.values];
}

const byIndex = Order.mapInput(Order.Number, ([key]: readonly [string, Slot]) => Number(key));

/**
 * Turn a branch into an array when every key is an index (unless the schema
 * expects a record there), compacted in index order with appended items
 * last; otherwise into an object.
 */
function finaliseBranch(branch: Branch, encoded: Option.Option<SchemaAST.AST>): FormBodyValue {
  const keyed = R.toEntries(branch.keyed);
  const appended = Arr.map(branch.appended, (slot) =>
    finaliseSlot(slot, encodedChild(encoded, "")),
  );
  if (Arr.every(keyed, ([key]) => isIndexToken(key)) && !expectsRecord(encoded)) {
    const items = Arr.sort(
      Arr.filter(keyed, ([key]) => Number(key) <= maxArrayIndex),
      byIndex,
    );
    return [
      ...Arr.map(items, ([key, slot]) => finaliseSlot(slot, encodedChild(encoded, key))),
      ...appended,
    ];
  }
  return finaliseRecord(keyed, appended, encoded);
}

/** An object node: appended items take numeric keys after the largest index already there. */
function finaliseRecord(
  keyed: ReadonlyArray<readonly [string, Slot]>,
  appended: ReadonlyArray<FormBodyValue>,
  encoded: Option.Option<SchemaAST.AST>,
): FormBodyRecord {
  const firstFree = Arr.reduce(keyed, 0, (next, [key]) =>
    isIndexToken(key) ? Math.max(next, Number(key) + 1) : next,
  );
  return R.fromEntries([
    ...Arr.map(
      keyed,
      ([key, slot]) => [key, finaliseSlot(slot, encodedChild(encoded, key))] as const,
    ),
    ...Arr.map(appended, (value, i) => [String(firstFree + i), value] as const),
  ]);
}

/** Normalise a source into `[name, value]` entries. */
function entriesOf(source: FormBodySource): Iterable<readonly [string, FormDataEntryValue]> {
  if (source instanceof FormData || source instanceof URLSearchParams) return source.entries();
  return source;
}

/**
 * Parse a form body into a nested object / array tree. Field names use dot or
 * bracket path notation (see {@link parseFieldPath}); a name posted more than
 * once (bare or indexed) collects its values into an array; `File` values
 * pass through. A node whose keys are all indexes becomes an array,
 * compacted in index order (a row removed client-side leaves no hole), unless
 * `schema`'s encoded side expects an object there (a `Schema.Record` keyed by
 * numeric ids), when the indexes stay keys. A node mixing indexes and names
 * stays an object, so nothing posted is dropped. The result is ready to hand
 * to `Schema.decodeUnknown` with a schema whose leaves coerce the string
 * inputs.
 *
 * @example
 * ```ts
 * import * as Schema from "effect/Schema"
 * import { FormData } from "@thomasfosterau/effect-forms"
 *
 * const body = new URLSearchParams([
 *   ["author.name", "Ada"],
 *   ["tags[]", "math"],
 *   ["tags[]", "engines"],
 * ])
 * console.log(FormData.formDataToObject(body))
 * // { author: { name: "Ada" }, tags: ["math", "engines"] }
 *
 * const Basket = Schema.Struct({ qty: Schema.Record(Schema.String, Schema.String) })
 * console.log(FormData.formDataToObject(new URLSearchParams([["qty[1042]", "3"]]), Basket))
 * // { qty: { "1042": "3" } }
 * ```
 */
export function formDataToObject(source: FormBodySource, schema?: Schema.Top): FormBodyRecord {
  const root = Arr.reduce(entriesOf(source), new Branch(), (branch, [name, value]) => {
    const tokens = parseFieldPath(name);
    if (Arr.isReadonlyArrayNonEmpty(tokens) && isSafePath(tokens)) assign(branch, tokens, value);
    return branch;
  });
  const encoded = Option.map(Option.fromUndefinedOr(schema), (s) => SchemaAST.toEncoded(s.ast));
  return finaliseRecord(
    R.toEntries(root.keyed),
    Arr.map(root.appended, (slot) => finaliseSlot(slot, encodedChild(encoded, ""))),
    encoded,
  );
}

/**
 * Read and parse a `Request`'s form body, shaped by `schema` as in
 * {@link formDataToObject}. Errors (e.g. wrong content-type) reject.
 */
export async function requestToObject(
  request: Request,
  schema?: Schema.Top,
): Promise<FormBodyRecord> {
  const formData = await request.formData();
  return formDataToObject(formData, schema);
}
