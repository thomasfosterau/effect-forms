/**
 * Structured encoding and parsing of an HTML form body.
 *
 * Browsers flatten structured data into `name=value` pairs using bracket /
 * dot path notation (`author.name`, `author[name]`, `tags[0]`, `tags[]`).
 * {@link encode} / {@link toEntries} flatten a form value into that notation
 * and {@link formDataToObject} builds a nested object / array tree from it.
 * Coercion (strings → numbers / booleans / dates) is the schema's job: decode
 * the parsed result with a schema built from coercing leaves
 * (`Schema.FiniteFromString`, `Schema.BooleanFromString`, the {@link
 * module:effect-forms/Coerce} helpers, …).
 *
 * Literal record keys use quoted brackets when dot / bracket notation would
 * be ambiguous (`settings["v1.2"]`). The encoder also quotes an array's parent
 * key (`["rows"][0]`), which tells the parser to preserve that array's explicit
 * indices. Unquoted HTML names keep the compacting behaviour. `File` values
 * pass through untouched; a repeated name collapses into an array. The parser
 * is total and never throws.
 *
 * Field names are untrusted input, so an entry whose path names
 * `__proto__`, `constructor` or `prototype` is dropped, as is an array index
 * above {@link maxArrayIndex}, and the walk only ever descends into nodes the
 * parser built itself.
 *
 * @module effect-forms/FormData
 */

import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as HashSet from "effect/HashSet";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";
import * as SchemaAST from "effect/SchemaAST";
import type * as Path from "./Path.ts";

/** A flattened form-body name and value. */
export type FormBodyEntry = readonly [string, FormDataEntryValue | Blob];

/** Anything that can be parsed into a structured form object. */
export type FormBodySource = FormData | URLSearchParams | Iterable<FormBodyEntry>;

/** A value in a parsed form body: a posted entry, or a container the path notation built. */
export type FormBodyValue = FormDataEntryValue | Blob | FormBodyRecord | Array<FormBodyValue>;

/** An object node of a parsed form body, keyed by path token — what {@link formDataToObject} returns. */
export interface FormBodyRecord {
  [token: string]: FormBodyValue;
}

/** A path token and whether quoted brackets made it a literal record key. */
interface FieldToken {
  readonly value: string;
  readonly quoted: boolean;
}

/** Pending unquoted path tokens, dropped when empty. */
const nonEmptyTokens = (buffer: string): Array<FieldToken> =>
  buffer === "" ? [] : [{ value: buffer, quoted: false }];

/** Encode and decode the JSON strings used by quoted bracket keys. */
const encodeJsonString = Schema.encodeSync(Schema.fromJsonString(Schema.String));
const decodeJsonString = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.String));

/** Read a JSON-string bracket key and the index of its closing bracket. */
function readQuotedKey(
  name: string,
  start: number,
): Option.Option<{ readonly value: string; readonly end: number }> {
  if (name[start + 1] !== '"') return Option.none();
  const scanned = Array.reduce(
    Array.fromIterable(name.slice(start + 2)),
    { escaped: false, done: false, end: -1 },
    (state, char, offset) => {
      if (state.done) return state;
      const index = start + 2 + offset;
      if (state.escaped) return { ...state, escaped: false };
      if (char === "\\") return { ...state, escaped: true };
      if (char !== '"') return state;
      return name[index + 1] === "]"
        ? { ...state, done: true, end: index + 1 }
        : { ...state, done: true };
    },
  );
  return scanned.end < 0
    ? Option.none()
    : Option.map(decodeJsonString(name.slice(start + 1, scanned.end)), (value) => ({
        value,
        end: scanned.end,
      }));
}

/** Split a field name without discarding literal-key metadata. */
function fieldTokens(name: string): Array<FieldToken> {
  const scanned = Array.reduce(
    Array.fromIterable(name),
    { tokens: Array.empty<FieldToken>(), buffer: "", inBracket: false, resumeAt: 0 },
    (state, char, index) => {
      if (index < state.resumeAt) return state;
      if (char === "[") {
        const quoted = readQuotedKey(name, index);
        if (Option.isSome(quoted)) {
          return {
            tokens: [
              ...state.tokens,
              ...nonEmptyTokens(state.buffer),
              { value: quoted.value.value, quoted: true },
            ],
            buffer: "",
            inBracket: false,
            resumeAt: quoted.value.end + 1,
          };
        }
        return {
          ...state,
          tokens: [...state.tokens, ...nonEmptyTokens(state.buffer)],
          buffer: "",
          inBracket: true,
        };
      }
      if (char === "]") {
        return {
          ...state,
          tokens: [...state.tokens, { value: state.buffer, quoted: false }],
          buffer: "",
          inBracket: false,
        };
      }
      if (char === "." && !state.inBracket) {
        return {
          ...state,
          tokens: [...state.tokens, ...nonEmptyTokens(state.buffer)],
          buffer: "",
        };
      }
      return { ...state, buffer: state.buffer + char };
    },
  );
  const tokens = [...scanned.tokens, ...nonEmptyTokens(scanned.buffer)];
  if (tokens.length <= 1) return tokens;
  const first = Array.getUnsafe(tokens, 0);
  return first.value === "" && !first.quoted ? tokens.slice(1) : tokens;
}

/**
 * Split a flat field name into its path tokens. Supports dot notation
 * (`a.b`), bracket notation (`a[b]`, `a[0]`), quoted literal keys
 * (`a["b.c"]`), and the trailing append form (`a[]`, represented by an
 * empty-string token). `"a[b][0]"` → `["a","b","0"]`; `"a.b[]"` →
 * `["a","b",""]`.
 */
export function parseFieldPath(name: string): string[] {
  return Array.map(fieldTokens(name), (token) => token.value);
}

const isIndexToken = (token: string): boolean => /^\d+$/.test(token);

/**
 * The largest explicit array index (`a[1000]`) the parser accepts; a larger
 * one is dropped where the parser builds an array. Ordinary HTML arrays are
 * compacted, while encoder-produced arrays preserve gaps up to this bound.
 * Appending (`a[]`) is unbounded, and under a record schema an all-digit token
 * is a key, not an index, so it isn't capped.
 */
export const maxArrayIndex = 1000;

/** Path tokens that would reach an object's prototype chain. */
const unsafeTokens: ReadonlyArray<string> = ["__proto__", "constructor", "prototype"];

/** Whether a path may be assigned: no prototype-reaching token. */
const isSafePath = (tokens: ReadonlyArray<FieldToken>): boolean =>
  !Array.some(tokens, (token) => Array.contains(unsafeTokens, token.value));

/** A posted value, or the values of a name posted more than once. */
class Leaf {
  constructor(readonly values: Array<FormDataEntryValue | Blob>) {}
}

/**
 * A node the path notation built, before it's known to be an array or an
 * object: its keyed children (own keys only; unsafe tokens never reach it)
 * and its appended (`a[]`) ones.
 */
class Branch {
  readonly keyed: Record<string, Slot> = Record.empty();
  readonly appended: Array<Slot> = [];
  quotedKeys = HashSet.empty<string>();
  preserveGaps = false;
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
  tokens: Array.NonEmptyReadonlyArray<FieldToken>,
  value: FormDataEntryValue | Blob,
): void {
  const last = Array.lastNonEmpty(tokens);
  const node = Array.reduce(Array.initNonEmpty(tokens), root, (parent, token): Branch => {
    const appending = token.value === "" && !token.quoted;
    const existing = appending ? Option.none() : Record.get(parent.keyed, token.value);
    if (Option.isSome(existing) && existing.value instanceof Branch) {
      if (parent.preserveGaps || token.quoted) existing.value.preserveGaps = true;
      if (token.quoted) parent.quotedKeys = HashSet.add(parent.quotedKeys, token.value);
      return existing.value;
    }
    const created = new Branch();
    created.preserveGaps = parent.preserveGaps || token.quoted;
    if (appending) parent.appended.push(created);
    else {
      parent.keyed[token.value] = created;
      if (token.quoted) parent.quotedKeys = HashSet.add(parent.quotedKeys, token.value);
    }
    return created;
  });
  if (last.value === "" && !last.quoted) {
    node.appended.push(new Leaf([value]));
    return;
  }
  const existing = Record.get(node.keyed, last.value);
  if (Option.isSome(existing) && existing.value instanceof Leaf) existing.value.values.push(value);
  else node.keyed[last.value] = new Leaf([value]);
  if (last.quoted) node.quotedKeys = HashSet.add(node.quotedKeys, last.value);
}

/** The members of an encoded AST that are objects or arrays: unions flattened, suspensions forced. */
function containersOf(ast: SchemaAST.AST): Array<SchemaAST.Objects | SchemaAST.Arrays> {
  if (SchemaAST.isSuspend(ast)) return containersOf(SchemaAST.toEncoded(ast.thunk()));
  if (SchemaAST.isUnion(ast)) return Array.flatMap(ast.types, containersOf);
  return SchemaAST.isObjects(ast) || SchemaAST.isArrays(ast) ? [ast] : [];
}

/** The encoded AST expected under `token` (`""` for an appended item), if the schema says. */
const encodedChild = (
  encoded: Option.Option<SchemaAST.AST>,
  token: string,
): Option.Option<SchemaAST.AST> =>
  Option.flatMap(encoded, (ast) =>
    Array.findFirst(containersOf(ast), (member): Option.Option<SchemaAST.AST> => {
      if (SchemaAST.isArrays(member)) {
        const positional = token === "" ? undefined : member.elements[Number(token)];
        return Option.fromUndefinedOr(positional ?? member.rest[0] ?? member.elements[0]);
      }
      return Array.findFirst(member.propertySignatures, (ps) => String(ps.name) === token).pipe(
        Option.map((ps) => ps.type),
        Option.orElse(() =>
          Option.map(Array.head(member.indexSignatures), (signature) => signature.type),
        ),
      );
    }),
  );

/** Whether the schema expects an object here and no array, so all-digit tokens stay keys. */
const expectsRecord = (encoded: Option.Option<SchemaAST.AST>): boolean =>
  Option.exists(encoded, (ast) => {
    const members = containersOf(ast);
    return Array.some(members, SchemaAST.isObjects) && !Array.some(members, SchemaAST.isArrays);
  });

/** Whether `value` is what a browser posts for a file input with nothing chosen. */
const isEmptyFile = (value: FormDataEntryValue | Blob): boolean =>
  !Predicate.isUndefined(globalThis.File) &&
  value instanceof File &&
  value.name === "" &&
  value.size === 0;

/** Whether the schema reads a list here and nothing a single posted value could be. */
const expectsList = (encoded: Option.Option<SchemaAST.AST>): boolean =>
  Option.exists(encoded, (ast) => {
    const leaves = Array.filter(
      leavesOf(ast),
      (leaf) => !SchemaAST.isUndefined(leaf) && !SchemaAST.isNull(leaf),
    );
    return Array.isReadonlyArrayNonEmpty(leaves) && Array.every(leaves, SchemaAST.isArrays);
  });

/** The value of `slot`, or `None` for a file input with nothing chosen. */
function finaliseSlot(
  slot: Slot,
  encoded: Option.Option<SchemaAST.AST>,
): Option.Option<FormBodyValue> {
  if (slot instanceof Branch) return Option.some(finaliseBranch(slot, encoded));
  const values = Array.filter(slot.values, (value) => !isEmptyFile(value));
  if (expectsList(encoded) || values.length > 1) return Option.some(values);
  return Array.head(values);
}

const byIndex = Order.mapInput(Order.Number, ([key]: readonly [string, Slot]) => Number(key));

/**
 * Turn a branch into an array when every unquoted key is an index (unless the
 * schema expects a record there). Ordinary names are compacted in index order;
 * encoder-produced arrays keep their explicit indices and gaps. Appended items
 * go last; otherwise the branch becomes an object.
 */
function finaliseBranch(branch: Branch, encoded: Option.Option<SchemaAST.AST>): FormBodyValue {
  const keyed = Record.toEntries(branch.keyed);
  const appended = Array.getSomes(
    Array.map(branch.appended, (slot) => finaliseSlot(slot, encodedChild(encoded, ""))),
  );
  if (
    Array.every(keyed, ([key]) => isIndexToken(key) && !HashSet.has(branch.quotedKeys, key)) &&
    !expectsRecord(encoded)
  ) {
    const items = Array.sort(
      Array.filter(keyed, ([key]) => Number(key) <= maxArrayIndex),
      byIndex,
    );
    if (branch.preserveGaps) {
      const lastIndex = Array.reduce(items, -1, (last, [key]) => Math.max(last, Number(key)));
      const sparse: Array<FormBodyValue> = [];
      sparse.length = lastIndex + 1;
      Array.forEach(items, ([key, slot]) => {
        const value = finaliseSlot(slot, encodedChild(encoded, key));
        if (Option.isSome(value)) sparse[Number(key)] = value.value;
      });
      sparse.push(...appended);
      return sparse;
    }
    return [
      ...Array.getSomes(
        Array.map(items, ([key, slot]) => finaliseSlot(slot, encodedChild(encoded, key))),
      ),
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
  const firstFree = Array.reduce(keyed, 0, (next, [key]) =>
    isIndexToken(key) ? Math.max(next, Number(key) + 1) : next,
  );
  return Record.fromEntries([
    ...Array.getSomes(
      Array.map(keyed, ([key, slot]) =>
        Option.map(
          finaliseSlot(slot, encodedChild(encoded, key)),
          (value) => [key, value] as const,
        ),
      ),
    ),
    ...Array.map(appended, (value, index) => [String(firstFree + index), value] as const),
  ]);
}

/** Normalise a source into `[name, value]` entries. */
function entriesOf(source: FormBodySource): Iterable<FormBodyEntry> {
  if (source instanceof FormData || source instanceof URLSearchParams) return source.entries();
  return source;
}

/**
 * Parse a form body into a nested object / array tree. Field names use dot or
 * bracket path notation (see {@link parseFieldPath}); a name posted more than
 * once (bare or indexed) collects its values into an array, as does one posted
 * once where `schema` reads only a list; `File` values pass through, and a file
 * input with nothing chosen reads as absent (or as an empty list). A node whose unquoted keys are all indexes becomes an array,
 * compacted in index order unless a quoted parent key marks it as encoder-
 * produced, when explicit indices and gaps are preserved. If `schema`'s
 * encoded side expects an object there (a `Schema.Record` keyed by numeric
 * ids), the indexes stay keys. A node mixing indexes and names stays an
 * object, so nothing posted is dropped. The result is ready to hand to
 * `Schema.decodeUnknown` with a schema whose leaves coerce the string inputs.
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
  const root = Array.reduce(entriesOf(source), new Branch(), (branch, [name, value]) => {
    const tokens = fieldTokens(name);
    if (Array.isReadonlyArrayNonEmpty(tokens) && isSafePath(tokens)) assign(branch, tokens, value);
    return branch;
  });
  const encoded = Option.map(Option.fromUndefinedOr(schema), (top) => SchemaAST.toEncoded(top.ast));
  return finaliseRecord(
    Record.toEntries(root.keyed),
    Array.getSomes(
      Array.map(root.appended, (slot) => finaliseSlot(slot, encodedChild(encoded, ""))),
    ),
    encoded,
  );
}

/** The leaf members of an encoded AST: unions flattened, suspensions forced. */
function leavesOf(ast: SchemaAST.AST): Array<SchemaAST.AST> {
  if (SchemaAST.isUnion(ast)) return Array.flatMap(ast.types, leavesOf);
  return SchemaAST.isSuspend(ast) ? leavesOf(SchemaAST.toEncoded(ast.thunk())) : [ast];
}

/** Whether a string is all the schema reads here, of what a number input can give. */
const readsOnlyText = (leaves: ReadonlyArray<SchemaAST.AST>): boolean =>
  Array.some(leaves, SchemaAST.isString) &&
  !Array.some(
    leaves,
    (leaf) =>
      SchemaAST.isNumber(leaf) ||
      SchemaAST.isUnknown(leaf) ||
      SchemaAST.isAny(leaf) ||
      (SchemaAST.isLiteral(leaf) && Predicate.isNumber(leaf.literal)),
  );

/** Whether the schema reads a file here, and nothing else a control holds. */
const readsOnlyFile = (leaves: ReadonlyArray<SchemaAST.AST>): boolean =>
  Array.some(leaves, isFile) &&
  Array.every(
    leaves,
    (leaf) => isFile(leaf) || SchemaAST.isNull(leaf) || SchemaAST.isUndefined(leaf),
  );

const isFile = (ast: SchemaAST.AST): boolean => {
  const representation = SchemaAST.isDeclaration(ast)
    ? ast.annotations?.["representation"]
    : undefined;
  return Predicate.hasProperty(representation, "id") && representation.id === "effect/schema/File";
};

/** What an emptied number input's `null` means under `ast`: `null` where that is allowed, else absent, else blank. */
const readNull = (ast: SchemaAST.AST): Path.FormValue => {
  const leaves = leavesOf(ast);
  if (
    Array.some(
      leaves,
      (leaf) => SchemaAST.isNull(leaf) || SchemaAST.isUnknown(leaf) || SchemaAST.isAny(leaf),
    )
  )
    return null;
  if (ast.context?.isOptional === true || Array.some(leaves, SchemaAST.isUndefined))
    return undefined;
  return readsOnlyText(leaves) ? "" : null;
};

const isFormList = (value: Path.FormValue): value is ReadonlyArray<Path.FormValue> =>
  Array.isArray(value);

const readInput = (
  value: Path.FormValue,
  encoded: Option.Option<SchemaAST.AST>,
): Path.FormValue => {
  if (Option.isNone(encoded)) return value;
  // A blank, or the descriptor of a file sent to a server, is no file.
  if (!isBlob(value) && readsOnlyFile(leavesOf(encoded.value))) return undefined;
  if (value === null) return readNull(encoded.value);
  if (Predicate.isNumber(value))
    return readsOnlyText(leavesOf(encoded.value)) ? String(value) : value;
  if (isFormList(value)) {
    return Array.map(value, (item, index) => readInput(item, encodedChild(encoded, String(index))));
  }
  if (!Predicate.isObject(value) || value instanceof Date || isBlob(value)) return value;
  const read = Array.map(
    Record.toEntries<string, Path.FormValue>(value),
    ([key, child]) => [key, child, readInput(child, encodedChild(encoded, key))] as const,
  );
  // An absent optional key, not one holding `undefined`, which an exact optional rejects.
  const kept = Array.filter(read, ([, child, next]) => next !== undefined || child === undefined);
  return Record.fromEntries(Array.map(kept, ([key, , next]) => [key, next] as const));
};

/**
 * `data` as the body it posts would read, where a bound number input holds
 * something else: a number becomes a string where `schema` reads only text
 * (`Schema.FiniteFromString`), and the `null` of an emptied one becomes the
 * absent or blank value the schema expects. Where the schema reads a file,
 * anything else counts as none chosen. Client-side validation decodes
 * this, so it agrees with the server.
 *
 * @example
 * ```ts
 * import * as Schema from "effect/Schema"
 * import { FormData } from "@thomasfosterau/effect-forms"
 *
 * const Person = Schema.Struct({
 *   age: Schema.FiniteFromString,
 *   height: Schema.optional(Schema.Finite),
 * })
 * console.log(FormData.readInputs({ age: 36, height: null }, Person)) // { age: "36" }
 * ```
 */
export function readInputs(data: Path.FormValue, schema: Schema.Top): Path.FormValue {
  return readInput(data, Option.some(SchemaAST.toEncoded(schema.ast)));
}

/** Whether the schema reads a boolean here, and nothing else a checkbox could leave. */
const readsOnlyFlag = (ast: SchemaAST.AST): boolean =>
  Array.every(
    leavesOf(ast),
    (leaf) =>
      SchemaAST.isBoolean(leaf) || (SchemaAST.isLiteral(leaf) && Predicate.isBoolean(leaf.literal)),
  );

const fillUnticked = (
  value: Path.FormValue,
  encoded: Option.Option<SchemaAST.AST>,
): Path.FormValue => {
  if (Option.isNone(encoded)) return value;
  if (value === undefined) return readsOnlyFlag(encoded.value) ? false : value;
  if (isFormList(value)) {
    // `Array.from` reads the gap an unticked item leaves as `undefined`.
    return Array.map(globalThis.Array.from(value), (item, index) =>
      fillUnticked(item, encodedChild(encoded, String(index))),
    );
  }
  if (!Predicate.isObject(value) || value instanceof Date || isBlob(value)) return value;
  const posted = Record.map(value, (child: Path.FormValue, key) =>
    fillUnticked(child, encodedChild(encoded, key)),
  );
  // Which of several objects a post is can't be told by what it lacks.
  const containers = containersOf(encoded.value);
  const flags = containers.flatMap((ast) =>
    containers.length === 1 && SchemaAST.isObjects(ast)
      ? Array.filter(
          ast.propertySignatures,
          ({ name, type }) =>
            !Predicate.hasProperty(value, name) &&
            type.context?.isOptional !== true &&
            readsOnlyFlag(type),
        )
      : [],
  );
  return {
    ...Record.fromEntries(Array.map(flags, ({ name }) => [String(name), false])),
    ...posted,
  };
};

/**
 * `data`, as posted, with `false` for each boolean `schema` requires that it
 * lacks: an unticked checkbox posts nothing. An optional one stays absent.
 *
 * @example
 * ```ts
 * import * as Schema from "effect/Schema"
 * import { FormData } from "@thomasfosterau/effect-forms"
 *
 * const Post = Schema.Struct({ title: Schema.String, isDraft: Schema.Boolean })
 * console.log(FormData.readUnticked({ title: "Engines" }, Post)) // { isDraft: false, title: "Engines" }
 * ```
 */
export function readUnticked(data: Path.FormValue, schema: Schema.Top): Path.FormValue {
  return fillUnticked(data, Option.some(SchemaAST.toEncoded(schema.ast)));
}

/** Whether a value is a `Blob` (a `File` is one), including runtimes without a global `Blob`. */
const isBlob = (value: Path.FormValue): value is Blob =>
  !Predicate.isUndefined(globalThis.Blob) && value instanceof Blob;

/** Encode a `Date` as its UTC calendar day, or `None` for an invalid `Date`. */
const encodeDate = (value: Date): Option.Option<string> => {
  if (Number.isNaN(value.getTime())) return Option.none();
  const iso = value.toISOString();
  return Option.some(iso.slice(0, iso.indexOf("T")));
};

/** Whether dot / bracket notation would change the meaning of a record key. */
const needsQuotedKey = (key: string): boolean =>
  key === "" || isIndexToken(key) || /[.[\]"\\]/.test(key);

/** Append a literal record key to an encoded path. */
const appendKey = (prefix: string, key: string, quoted: boolean): string =>
  quoted ? `${prefix}[${encodeJsonString(key)}]` : prefix ? `${prefix}.${key}` : key;

/** Append the entries for one named value to `out`, recursing into containers. */
function appendEntries(out: Array<FormBodyEntry>, key: string, value: Path.FormValue): void {
  if (value === null) {
    out.push([key, ""]);
  } else if (isBlob(value)) {
    out.push([key, value]);
  } else if (value instanceof Date) {
    const encoded = encodeDate(value);
    if (Option.isSome(encoded)) out.push([key, encoded.value]);
  } else if (globalThis.Array.isArray(value)) {
    value.forEach((item, index) => appendEntries(out, `${key}[${index}]`, item));
  } else if (Predicate.isObject(value)) {
    appendFields(out, value, key);
  } else if (
    Predicate.isString(value) ||
    Predicate.isNumber(value) ||
    Predicate.isBoolean(value) ||
    Predicate.isBigInt(value)
  ) {
    out.push([key, String(value)]);
  }
}

/** Append an object's own enumerable fields to `out`. */
function appendFields(
  out: Array<FormBodyEntry>,
  data: Record.ReadonlyRecord<string, Path.FormValue>,
  prefix: string,
): void {
  Array.forEach(Record.toEntries(data), ([key, value]) =>
    appendEntries(
      out,
      appendKey(prefix, key, globalThis.Array.isArray(value) || needsQuotedKey(key)),
      value,
    ),
  );
}

/** Quote an already-parsed prefix when the value at it is an array. */
const quotePrefix = (prefix: string): string =>
  Array.map(fieldTokens(prefix), (token) =>
    token.value === "" && !token.quoted
      ? "[]"
      : !token.quoted && isIndexToken(token.value)
        ? `[${token.value}]`
        : `[${encodeJsonString(token.value)}]`,
  ).join("");

/** Flatten `data` into form-body entries, `Blob` / `File` leaves included. */
function toBodyEntries(data: Path.FormValue, prefix: string): Array<FormBodyEntry> {
  const out: Array<FormBodyEntry> = [];
  if (prefix)
    appendEntries(out, globalThis.Array.isArray(data) ? quotePrefix(prefix) : prefix, data);
  else if (Predicate.isObject(data)) appendFields(out, data, "");
  return out;
}

/**
 * Flatten a nested form value into `[name, value]` entries using path notation.
 * Objects use dotted names and arrays use indexed names. A record key that is
 * empty, numeric, or contains `.`, `[`, `]`, a quote or a backslash uses quoted
 * brackets so it remains one literal key. An array's parent key is also quoted,
 * allowing {@link formDataToObject} to preserve omitted items' indices.
 *
 * Strings, numbers, booleans and bigints are stringified; `null` becomes `""`.
 * A `Date` becomes the `YYYY-MM-DD` of its UTC calendar day, and an invalid
 * `Date` is omitted. `Blob` / `File` leaves pass through. `undefined` leaves
 * and empty containers contribute no entries.
 */
export function toEntries(data: Path.FormValue, prefix = ""): Array<FormBodyEntry> {
  return toBodyEntries(data, prefix);
}

/** Serialise a nested form value into a {@link FormData} body for submission. */
export function encode(data: Path.FormValue): FormData {
  const formData = new FormData();
  Array.forEach(toEntries(data), ([key, value]) => formData.append(key, value));
  return formData;
}

/**
 * A `Request` whose body can't be read as a form (e.g. a JSON body, or a wrong
 * content-type). `cause` is the platform's original rejection (from
 * `request.formData()`).
 */
export class UnreadableBody extends Schema.TaggedError<
  UnreadableBody,
  { readonly brand: unique symbol }
>()("UnreadableBody", {
  cause: Schema.Defect(),
}) {}

/**
 * Read and parse a `Request`'s form body, shaped by `schema` as in
 * {@link formDataToObject}.
 */
export const requestToObject = (
  request: Request,
  schema?: Schema.Top,
): Effect.Effect<FormBodyRecord, UnreadableBody> =>
  Effect.map(
    Effect.tryPromise({
      try: () => request.formData(),
      catch: (cause) => new UnreadableBody({ cause }),
    }),
    (formData) => formDataToObject(formData, schema),
  );
