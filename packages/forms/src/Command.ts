/**
 * Derives form artefacts (Form-Input schema fields, blank defaults, tri-state
 * adapters) from a host app's create / update command structs. Fields are
 * classified by decode probes, since branded ids and date codecs erase to
 * strings; enums and nested structs by AST. Adapters emit the encoded command
 * payload.
 *
 * @module effect-forms/Command
 */

import * as Array from "effect/Array";
import * as Exit from "effect/Exit";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SchemaAST from "effect/SchemaAST";
import * as SchemaParser from "effect/SchemaParser";
import * as Struct from "effect/Struct";
import {
  emptyToCarryForward,
  emptyToClear,
  numberFromField,
  trimToCarryForward,
  trimToClear,
} from "./Coerce.ts";
import { constraintsFromSchema, type InputConstraint, isLeafConstraint } from "./Constraints.ts";
import * as TriState from "@thomasfosterau/effect-ext/TriState";
import type { ServiceFreeSchema } from "./Validate.ts";

/** How a command field renders and coerces at the form boundary. */
export type FieldKind =
  | "text"
  | "id"
  | "number"
  | "date"
  | "jsonArray"
  | "boolean"
  | "enum"
  | "structured";

/** One command field's derived plan, as plain data. */
export interface FieldPlan {
  readonly key: string;
  readonly kind: FieldKind;
  /** Present on the create struct. */
  readonly inCreate: boolean;
  /** The create struct refuses a payload that leaves the key out. */
  readonly createRequired: boolean;
  /** Present on the update struct. */
  readonly inUpdate: boolean;
  /** `optional(NullOr(...))` on the update struct — blank clears (`null`). */
  readonly updateClearable: boolean;
  /**
   * The field's literal option values, read off the AST — present only when
   * `kind` is `"enum"`. In declaration order, stringified (a `<select>`'s
   * option values are always strings at the form boundary, whatever the
   * decoded literal's own type).
   */
  readonly options?: readonly string[];
}

/** The derived plan for one entity's create/update command pair. */
export interface CommandPlan {
  /** Every field except `id`, in update-struct declaration order (create-only fields appended). */
  readonly fields: readonly FieldPlan[];
  /** The create struct carries an optional client-generated `id` (idempotent retries). */
  readonly clientId: boolean;
}

/**
 * Per-field adapter overrides — the escape hatch for genuinely irregular
 * coercion. An override reads the raw multipart value and returns the field's
 * `TriState` of a {@link CommandPayloadValue}, which the adapter encodes
 * exactly as it encodes a default coercion (`Assign` → the value, `Clear` →
 * `null`, `CarryForward` → the key is omitted). One that parses its value may
 * return a `Result` of that `TriState` instead, as {@link jsonRowsFromField}
 * does; its failure fails the adapter.
 */
export type AdaptOverrides = Readonly<
  Record<
    string,
    (
      raw: FormInputValue,
    ) =>
      | TriState.TriState<CommandPayloadValue>
      | Result.Result<TriState.TriState<CommandPayloadValue>, InvalidFieldPayload>
  >
>;

/**
 * The wire shape of one validated multipart field: a string, or `undefined`
 * for a field the submission left out (every derived field but a required
 * create field is `Schema.optional(Schema.String)`).
 */
const FormInputValue = Schema.UndefinedOr(Schema.String);

/** One validated multipart field's value: a string, or `undefined` when the field was absent. */
export type FormInputValue = typeof FormInputValue.Type;

/**
 * A Form-Input schema field: a service-free codec whose decoded and encoded
 * sides are both {@link FormInputValue}s, so the struct {@link formInputFields}
 * builds is a form schema over {@link FormInputRecord} — it decodes
 * synchronously, and its `Type` / `Encoded` are form values a form store can
 * hold. The derived fields are strings (min-length or UUID checked where the
 * plan requires it) or optional strings; an override may be any such schema.
 */
export type FormInputField = Schema.Codec<FormInputValue, FormInputValue>;

/** The wire shape of a validated all-string multipart input. */
const FormInputRecord = Schema.Record(Schema.String, FormInputValue);

/** A validated all-string multipart input, as the Form-Input schemas produce it. */
export type FormInputRecord = typeof FormInputRecord.Type;

/**
 * The wire shape of one encoded command field, as an adapter emits it: a JSON
 * value (a set value, or `null` to clear), a {@link JsonRow} list, or
 * `undefined` to skip (carry the stored value forward).
 */
const CommandPayloadValue = Schema.Union([
  Schema.UndefinedOr(Schema.Json),
  Schema.Array(Schema.suspend(() => JsonRow)),
]);

/** One encoded command field's value: a JSON value, a row list, or `undefined` to skip. */
export type CommandPayloadValue = typeof CommandPayloadValue.Type;

/** The wire shape of an encoded command payload, keyed by command field. */
const CommandPayload = Schema.Record(Schema.String, CommandPayloadValue);

/**
 * An encoded command payload, as {@link createAdapter} / {@link updateAdapter}
 * build it — ready for the command's own decode.
 */
export type CommandPayload = typeof CommandPayload.Type;

// ── errors ────────────────────────────────────────────────────────────

/**
 * A command field {@link plan} cannot classify into any {@link FieldKind}.
 * Thrown, not returned: a plan is declared at module load, and a struct it
 * can't read must fail there.
 */
class UnclassifiableFieldError extends Schema.TaggedError<
  UnclassifiableFieldError,
  { readonly brand: unique symbol }
>()("UnclassifiableFieldError", { message: Schema.String }) {}

/** A malformed `jsonArray` field payload, as {@link jsonRowsFromField} fails with. */
export class InvalidJsonRowsError extends Schema.TaggedError<
  InvalidJsonRowsError,
  { readonly brand: unique symbol }
>()("InvalidJsonRowsError", { message: Schema.String }) {}

/** A malformed `structured` field payload, as the adapters' default coercion fails with. */
export class InvalidStructuredJsonError extends Schema.TaggedError<
  InvalidStructuredJsonError,
  { readonly brand: unique symbol }
>()("InvalidStructuredJsonError", { message: Schema.String }) {}

/** Why {@link createAdapter} / {@link updateAdapter} could not read a posted field. */
export type InvalidFieldPayload = InvalidJsonRowsError | InvalidStructuredJsonError;

// ── probes ────────────────────────────────────────────────────────────

/**
 * A sample value a probe feeds a field schema: one representative input per
 * {@link FieldKind}, plus the absent values (`undefined`, `null`) the
 * required / clearable checks try.
 */
type ProbeInput =
  | ReadonlyArray<never>
  | Readonly<Record<string, never>>
  | boolean
  | number
  | string
  | null
  | undefined;

/**
 * Run one decode probe: whether the schema accepts the input, plus the decoded
 * value for instance checks (the date probe needs to see a `Date` come out,
 * not just a successful decode).
 */
const probe = (schema: ServiceFreeSchema, input: ProbeInput): Exit.Exit<unknown, unknown> =>
  // The decode runs to an `Exit`, so a schema that decodes asynchronously (or
  // throws) yields a failed `Exit` — which a probe reads as "does not decode",
  // exactly as it reads an ordinary schema issue.
  SchemaParser.decodeExit(schema)(input);

/** True when a schema decodes the given input without failing. */
const decodes = (schema: ServiceFreeSchema, input: ProbeInput): boolean =>
  Exit.isSuccess(probe(schema, input));

/**
 * True when a create payload may leave the field out: its key is optional
 * (`Schema.optionalKey`, a decoding default), or its value may be `undefined`.
 * Key optionality belongs to the struct rather than the field's own decode, so
 * it is probed through a struct that holds only this field.
 */
const isOmittable = (key: string, schema: ServiceFreeSchema): boolean =>
  decodes(schema, undefined) || decodes(Schema.Struct({ [key]: schema }), {});

/** A syntactically valid UUID no other field kind accepts as non-text. */
const PROBE_UUID = "9f8c1c2e-4b3a-4c5d-8e6f-0a1b2c3d4e5f";

/**
 * Peel exactly the `optional` / `NullOr` wrapper layers off a property's type
 * AST, stopping at the first union that isn't itself a pure wrapper. A wrapper
 * union carries exactly one non-`null`/`undefined` member (the wrapped type);
 * a union with zero or several such members is a real value-level union (an
 * `enum` field's own literal set, say) rather than another layer to peel, so
 * the loop stops there. Unlike {@link module:effect-forms/Constraints}'s
 * `unwrapOptional` (which only ever needs the *first* real member), this
 * walks every wrapper layer and preserves a multi-member union intact —
 * `enumOptions` below needs the full literal set, not just one branch of it.
 */
function unwrapWrapperUnion(ast: SchemaAST.AST): SchemaAST.AST {
  if (!SchemaAST.isUnion(ast)) return ast;
  const real = Array.filter(
    ast.types,
    (type) => !SchemaAST.isUndefined(type) && !SchemaAST.isNull(type),
  );
  if (real.length !== 1 || real.length === ast.types.length) return ast;
  return unwrapWrapperUnion(Array.getUnsafe(real, 0));
}

/**
 * The literal option values of a field shaped like `Schema.Literal(...)` or
 * `Schema.Literals([...])` (optionally `optional` / `NullOr`-wrapped) —
 * `None` when the field isn't literal-shaped. Stringified: a `<select>`'s
 * option values are strings at the form boundary regardless of the literal's
 * own type.
 */
function enumOptions(ast: SchemaAST.AST): Option.Option<readonly string[]> {
  const inner = unwrapWrapperUnion(ast);
  if (SchemaAST.isLiteral(inner)) return Option.some([String(inner.literal)]);
  if (SchemaAST.isUnion(inner)) {
    const literals = Array.filter(inner.types, SchemaAST.isLiteral);
    if (Array.isReadonlyArrayNonEmpty(literals) && literals.length === inner.types.length) {
      return Option.some(Array.map(literals, (literal) => String(literal.literal)));
    }
  }
  return Option.none();
}

/**
 * Whether a field is itself an object/struct schema (optionally `optional` /
 * `NullOr`-wrapped) — the `structured` kind's shape (inline / block ProseKit
 * JSON: `{ type, content }`). Mirrors {@link module:effect-forms/Field}'s and
 * {@link module:effect-forms/Constraints}'s own `SchemaAST.isObjects` struct
 * check. A `Schema.declare`d type (`UploadedDocument`, `Image`) has no
 * `Objects` AST node, so it is never caught here — the default-throw the
 * derivation relies on stays intact.
 */
function isStructured(ast: SchemaAST.AST): boolean {
  return SchemaAST.isObjects(unwrapWrapperUnion(ast));
}

/**
 * Whether a field's wire value is always a string, however narrow it is: a
 * pattern or a template literal that refuses the `text` probe, or a union of
 * strings, such as a blank or one of an enum's values.
 */
function isStringEncoded(ast: SchemaAST.AST): boolean {
  const isStringAst = (encoded: SchemaAST.AST): boolean => {
    const inner = unwrapWrapperUnion(encoded);
    if (SchemaAST.isUnion(inner)) {
      return Array.isReadonlyArrayNonEmpty(inner.types) && inner.types.every(isStringAst);
    }
    if (SchemaAST.isLiteral(inner)) return Predicate.isString(inner.literal);
    return SchemaAST.isString(inner) || SchemaAST.isTemplateLiteral(inner);
  };
  return isStringAst(SchemaAST.toEncoded(ast));
}

/** The `representation` id `Schema.Option`'s declaration carries (4.0.0 onward). */
const OPTION_REPRESENTATION_ID = "effect/schema/Option";

/**
 * The encoded side of an `Option`-decoding field — `Schema.OptionFromNullOr(X)`,
 * `OptionFromUndefinedOr(X)`, `OptionFromNullishOr(X)` and the rest of the
 * `OptionFrom*` family (optionally `optional` / `NullOr`-wrapped) — or
 * `None` when the field doesn't decode to an `Option`. Such a field's
 * type-side AST is the `Option` declaration, which hides the inner `X` from
 * the AST checks (`enum`, `structured`) and wraps the decoded value the
 * `date` probe inspects; its last encoding link leads to the wire shape
 * (`NullOr(X)`, …), which classifies exactly as the plain nullable spelling
 * does.
 */
function optionEncodedSide(ast: SchemaAST.AST): Option.Option<SchemaAST.AST> {
  const inner = unwrapWrapperUnion(ast);
  if (!SchemaAST.isDeclaration(inner) || inner.encoding === undefined) return Option.none();
  const representation = inner.annotations?.representation;
  if (
    !Predicate.hasProperty(representation, "id") ||
    representation.id !== OPTION_REPRESENTATION_ID
  ) {
    return Option.none();
  }
  return Option.some(Array.lastNonEmpty(inner.encoding).to);
}

/** One field's classification: its {@link FieldKind}, plus `options` for `"enum"`. */
interface Classification {
  readonly kind: FieldKind;
  readonly options?: readonly string[];
}

/**
 * The scalar kinds classified purely by what a schema decodes, with no AST
 * inspection: array → boolean → number → date → id → text. `None` when
 * the schema accepts none of them, so {@link classify} can fall through to
 * its AST-based checks (`enum`, `structured`).
 */
const probeKind = (schema: ServiceFreeSchema): Option.Option<FieldKind> => {
  if (decodes(schema, [])) return Option.some("jsonArray");
  if (decodes(schema, true)) return Option.some("boolean");
  if (decodes(schema, 42)) return Option.some("number");
  const date = probe(schema, "2024-01-02T03:04:05.000Z");
  if (Exit.isSuccess(date) && date.value instanceof Date) return Option.some("date");
  if (decodes(schema, PROBE_UUID) && !decodes(schema, "not-a-uuid")) return Option.some("id");
  if (decodes(schema, "plain text")) return Option.some("text");
  return Option.none();
};

/**
 * Classify one field schema: by its AST shape first, then by what it accepts.
 * `enum` is checked before {@link probeKind} rather than after, since a
 * decode probe can't tell "the literal set an enum accepts" from any other
 * shape (worse, a numeric-literal enum whose set happens to include the `42`
 * probe value would otherwise misclassify as `number`) — reading the literal
 * set off the AST is unambiguous, and it's needed anyway for the renderer.
 * An `OptionFrom*` field is classified by its encoded side first (see
 * {@link optionEncodedSide}), so it gets the same kind as the plain
 * `NullOr` / `UndefinedOr` spelling of the same wire value.
 * `structured` is checked last, after every probe has failed: an object
 * schema never decodes any of `probeKind`'s scalar probes, so there is no
 * real ordering hazard, but putting the broadest, AST-only check last keeps
 * every more specific kind first in line. A string that refused every probe
 * (its pattern is too narrow for them), or a union of such strings, is `text`. A field that matches nothing
 * (`Schema.declare`d — `UploadedDocument`, `Image`) throws at module load so
 * the gap surfaces when the plan is declared, not on a live submission.
 */
const classify = (key: string, schema: ServiceFreeSchema): Classification => {
  const encodedSide = optionEncodedSide(schema.ast);
  if (Option.isSome(encodedSide)) {
    // The encoded side is the tail of `schema`'s own encoding chain, so it
    // needs no decoding service `schema` itself doesn't.
    return classify(key, Schema.make<ServiceFreeSchema>(encodedSide.value));
  }
  const options = enumOptions(schema.ast);
  if (Option.isSome(options)) return { kind: "enum", options: options.value };
  const probed = probeKind(schema);
  if (Option.isSome(probed)) return { kind: probed.value };
  if (isStructured(schema.ast)) return { kind: "structured" };
  if (isStringEncoded(schema.ast)) return { kind: "text" };
  throw new UnclassifiableFieldError({
    message: `Command.plan: field "${key}" matches no known kind (text/id/number/date/jsonArray/boolean/enum/structured) — a Schema.declare'd type needs an explicit form-level treatment before it can derive`,
  });
};

// ── plan ──────────────────────────────────────────────────────────────

/** Minimal runtime shape of a command `Schema.Struct`. */
interface StructLike {
  readonly fields: Readonly<Record<string, ServiceFreeSchema>>;
}

/**
 * Read a create/update command struct pair into a {@link CommandPlan}.
 * Runs once at module load — probe cost is a handful of tiny decodes per
 * field, never per render or per request.
 */
export const plan = (create: StructLike, update: StructLike): CommandPlan => {
  const createFields = create.fields;
  const updateFields = update.fields;
  const keys = [
    ...Array.filter(Record.keys(updateFields), (key) => key !== "id"),
    ...Array.filter(Record.keys(createFields), (key) => key !== "id" && !(key in updateFields)),
  ];

  const fields = Array.map(keys, (key): FieldPlan => {
    const createField = createFields[key];
    const updateField = updateFields[key];
    const field = createField ?? updateField;
    if (field === undefined) {
      throw new UnclassifiableFieldError({
        message: `Command.plan: field "${key}" has no create or update schema`,
      });
    }
    const { kind, options } = classify(key, field);
    const fieldPlan: FieldPlan = {
      key,
      kind,
      inCreate: createField !== undefined,
      createRequired: createField !== undefined && !isOmittable(key, createField),
      inUpdate: updateField !== undefined,
      updateClearable: updateField !== undefined && decodes(updateField, null),
    };
    return options === undefined ? fieldPlan : { ...fieldPlan, options };
  });

  return { fields, clientId: "id" in createFields };
};

// ── Form-Input schema fields ──────────────────────────────────────────

/**
 * Derive the all-string Form-Input schema fields for one mode — every value is
 * a string at the multipart boundary. Create-required fields get a min-length
 * check so blankness surfaces as an inline field error; the update `id` gets
 * the UUID check. Spread into `Schema.Struct({ ...Command.formInputFields(plan,
 * "create") })`, with `overrides` spread last for irregular fields.
 */
export const formInputFields = (
  commandPlan: CommandPlan,
  mode: "create" | "update",
  overrides: Readonly<Record<string, FormInputField>> = {},
): Readonly<Record<string, FormInputField>> => {
  const idField: Array<readonly [string, FormInputField]> =
    mode === "update"
      ? [["id", Schema.String.check(Schema.isUUID())]]
      : commandPlan.clientId
        ? [["id", Schema.optional(Schema.String)]]
        : [];
  const planFields = Array.flatMap(
    commandPlan.fields,
    (field): Array<readonly [string, FormInputField]> => {
      if (mode === "create" ? !field.inCreate : !field.inUpdate) return [];
      return [
        [
          field.key,
          mode === "create" && field.createRequired
            ? Schema.String.check(Schema.isMinLength(1))
            : Schema.optional(Schema.String),
        ],
      ];
    },
  );
  // Overrides come last, so an override replaces a derived field in place.
  return Record.fromEntries([...idField, ...planFields, ...Record.toEntries(overrides)]);
};

/**
 * Blank string defaults for one mode's Form-Input shape. Client-id entities
 * override `id` at the call site (`{ ...blankDefaults(plan, "create"), id:
 * crypto.randomUUID() }`) so retries stay idempotent.
 */
export const blankDefaults = (
  commandPlan: CommandPlan,
  mode: "create" | "update",
): Record<string, string> => {
  const keys = [
    ...(mode === "update" || commandPlan.clientId ? ["id"] : []),
    ...Array.flatMap(commandPlan.fields, (field) =>
      (mode === "create" ? field.inCreate : field.inUpdate) ? [field.key] : [],
    ),
  ];
  return Record.fromEntries(Array.map(keys, (key) => [key, ""] as const));
};

/** The native attributes that limit what one text or number input accepts. */
export interface InputLimits extends Pick<
  InputConstraint,
  "minlength" | "maxlength" | "min" | "max" | "step"
> {}

/**
 * The {@link InputLimits} one command struct gives its `text` and `number`
 * fields, by key, read off their checks as {@link
 * module:effect-forms/Constraints} reads any schema. The Form-Input schema
 * can't say them, since its fields are bare strings. A field with no such
 * check has no entry.
 *
 * @example
 * ```ts
 * import * as Schema from "effect/Schema"
 * import { Command } from "@thomasfosterau/effect-forms"
 *
 * const CreatePlace = Schema.Struct({
 *   name: Schema.String.check(Schema.isMaxLength(200)),
 *   latitude: Schema.optional(Schema.Finite.check(Schema.isBetween({ minimum: -90, maximum: 90 }))),
 *   note: Schema.optional(Schema.String),
 * })
 * console.log(Command.inputLimits(CreatePlace))
 * // { name: { maxlength: 200 }, latitude: { min: -90, max: 90, step: "any" } }
 * ```
 */
export const inputLimits = (struct: StructLike): Readonly<Record<string, InputLimits>> =>
  Record.filterMap(struct.fields, (field, key) => {
    const { kind } = classify(key, field);
    if (kind !== "text" && kind !== "number") return Result.failVoid;
    const schema = Option.match(optionEncodedSide(field.ast), {
      onNone: () => field,
      onSome: (encoded) => Schema.make<ServiceFreeSchema>(encoded),
    });
    const { value = {} } = constraintsFromSchema(Schema.Struct({ value: schema }));
    const limits = isLeafConstraint(value)
      ? Struct.pick(value, ["minlength", "maxlength", "min", "max", "step"])
      : {};
    return isLeafConstraint(limits) ? Result.succeed(limits) : Result.failVoid;
  });

// ── adapters ──────────────────────────────────────────────────────────

/**
 * The wire shape of one row {@link jsonRowsFromField} parses: `id` /
 * `creditedName` are `undefined` unless the posted row carried a string.
 */
const JsonRow = Schema.Struct({
  id: Schema.optional(Schema.String),
  agentId: Schema.String,
  creditedName: Schema.optional(Schema.String),
  orderingPosition: Schema.Finite,
});

/** One row of a JSON-encoded row list, as {@link jsonRowsFromField} returns it. */
export type JsonRow = typeof JsonRow.Type;

/**
 * Parse a JSON-encoded row list (a contributor list) from a multipart form
 * field. A blank or absent field carries forward (`CarryForward` — leave the
 * existing list untouched); a list, an empty JSON array (`"[]"`) included, is
 * assigned (`Assign`), so `"[]"` empties the list. Never `Clear`s. Rows keep
 * `id` / `creditedName` when present; `orderingPosition` falls back to the
 * row's array index. A malformed payload is an {@link InvalidJsonRowsError}
 * failure; mapping that onto a framework response is the caller's concern.
 */
export const jsonRowsFromField = (
  raw: FormInputValue,
  label: string,
): Result.Result<TriState.TriState<ReadonlyArray<JsonRow>>, InvalidJsonRowsError> => {
  if (raw === undefined || raw.trim() === "") return Result.succeed(TriState.carryForward);
  return decodeJson(raw).pipe(
    Result.mapError(
      () => new InvalidJsonRowsError({ message: `Invalid ${label} payload — expected JSON array` }),
    ),
    Result.filterOrFail(
      isJsonArray,
      () => new InvalidJsonRowsError({ message: `Invalid ${label} payload — expected array` }),
    ),
    Result.flatMap((rows) =>
      Result.all(Array.map(rows, (row, index) => jsonRow(row, index, label))),
    ),
    Result.map((rows) => TriState.assign(rows)),
  );
};

/** Read one posted row: anything but its `agentId` may be missing or of the wrong type. */
const jsonRow = (
  row: Schema.Json,
  index: number,
  label: string,
): Result.Result<JsonRow, InvalidJsonRowsError> => {
  // A parsed JSON value is an object exactly when it is an array or a record.
  if (!Predicate.isObjectKeyword(row)) {
    return Result.fail(
      new InvalidJsonRowsError({ message: `Invalid ${label} entry at index ${index}` }),
    );
  }
  // A JSON array row has no named members.
  const member = (key: string): Option.Option<Schema.Json> =>
    isJsonArray(row) ? Option.none() : Record.get<string, Schema.Json>(row, key);
  const stringMember = (key: string): Option.Option<string> =>
    Option.filter(member(key), Predicate.isString);
  return Result.map(
    Result.fromOption(
      stringMember("agentId"),
      () =>
        new InvalidJsonRowsError({ message: `${label} entry at index ${index} missing agentId` }),
    ),
    (agentId) => ({
      id: Option.getOrUndefined(stringMember("id")),
      agentId,
      creditedName: Option.getOrUndefined(stringMember("creditedName")),
      orderingPosition: Option.getOrElse(
        Option.filter(member("orderingPosition"), Predicate.isNumber),
        () => index,
      ),
    }),
  );
};

/** Parse a JSON text (`JSON.parse` semantics). */
const decodeJson = SchemaParser.decodeUnknownResult(Schema.fromJsonString(Schema.Json));

/** Whether a parsed JSON value is an array. */
const isJsonArray = Schema.is(Schema.Array(Schema.Json));

/** Coercion context for one field in one mode. */
interface CoerceContext {
  /** Required at create: emit the raw value's canonical form, never skip. */
  readonly required: boolean;
  /** Blank clears (`Clear`) rather than carries forward (`CarryForward`). */
  readonly clearable: boolean;
  /** Trim before the create-mode blank check (dates trim only at create). */
  readonly trimCreate: boolean;
}

/** Text fields: trim always; required create fields never skip. */
const coerceText = (ctx: CoerceContext, raw: FormInputValue): TriState.TriState<string> =>
  ctx.required
    ? TriState.assign((raw ?? "").trim())
    : ctx.clearable
      ? trimToClear(raw)
      : trimToCarryForward(raw);

/**
 * Id fields: no trimming (pickers emit `""` or a UUID); required create FKs
 * pass through raw (an absent one carries forward, for the command's decode
 * to reject).
 */
const coerceId = (ctx: CoerceContext, raw: FormInputValue): TriState.TriState<string> =>
  ctx.required
    ? TriState.readNullOr(raw)
    : ctx.clearable
      ? emptyToClear(raw)
      : emptyToCarryForward(raw);

/** Numeric text fields: blank clears on the clearable path, carries forward otherwise. */
const coerceNumber = (ctx: CoerceContext, raw: FormInputValue): TriState.TriState<number> =>
  numberFromField(raw, { nullable: ctx.clearable });

/** Date fields stay encoded (`YYYY-MM-DD` strings); create trims, update passes through. */
const coerceDate = (ctx: CoerceContext, raw: FormInputValue): TriState.TriState<string> => {
  const value = ctx.trimCreate ? raw?.trim() : raw;
  return ctx.clearable ? emptyToClear(value) : emptyToCarryForward(value);
};

/**
 * Boolean fields: a `<select>`'s value set, not a checkbox — the only truthy
 * raw value is the literal string `"true"`, everything else (`"false"`,
 * blank, absent) reads as `false`. Create defaults an absent/blank field to
 * `false` (never skips); update carries absent/blank forward unless
 * clearable, in which case it clears instead — the create-defaults /
 * update-skips asymmetry the Content family already hand-writes.
 */
const coerceBoolean = (ctx: CoerceContext, raw: FormInputValue): TriState.TriState<boolean> => {
  const trimmed = raw?.trim();
  if (trimmed === undefined || trimmed === "") {
    return ctx.required
      ? TriState.assign(false)
      : ctx.clearable
        ? TriState.clear
        : TriState.carryForward;
  }
  return TriState.assign(trimmed === "true");
};

/**
 * Parse a JSON-encoded structured document (inline / block ProseKit JSON)
 * from a multipart field. Blank or absent carries forward or, on the
 * clearable path, clears; a present value is decoded as JSON and assigned
 * as-is — shape validation is the command's own decode's job,
 * exactly as {@link jsonRowsFromField} leaves row-shape validation to itself
 * rather than duplicating it here. Malformed JSON is an
 * {@link InvalidStructuredJsonError} failure.
 */
const structuredFromField = (
  raw: FormInputValue,
  clearable: boolean,
  label: string,
): Result.Result<TriState.TriState<Schema.Json>, InvalidStructuredJsonError> => {
  const trimmed = raw?.trim();
  if (trimmed === undefined || trimmed === "") {
    return Result.succeed(clearable ? TriState.clear : TriState.carryForward);
  }
  return Result.mapBoth(decodeJson(trimmed), {
    onSuccess: (value) => TriState.assign(value),
    onFailure: () =>
      new InvalidStructuredJsonError({ message: `Invalid ${label} payload — expected JSON` }),
  });
};

/** Build one field's {@link CoerceContext} for one mode. */
const coerceContextFor = (field: FieldPlan, mode: "create" | "update"): CoerceContext => ({
  required: mode === "create" && field.createRequired,
  clearable: mode === "update" && field.updateClearable,
  trimCreate: mode === "create",
});

/** The default coercion for one field in one mode, as the field's `TriState`. */
const coerce = (
  field: FieldPlan,
  mode: "create" | "update",
  raw: FormInputValue,
): Result.Result<TriState.TriState<CommandPayloadValue>, InvalidFieldPayload> => {
  const ctx = coerceContextFor(field, mode);
  return Match.value(field.kind).pipe(
    Match.withReturnType<
      Result.Result<TriState.TriState<CommandPayloadValue>, InvalidFieldPayload>
    >(),
    Match.when(Match.is("text", "enum"), () => Result.succeed(coerceText(ctx, raw))),
    Match.when("id", () => Result.succeed(coerceId(ctx, raw))),
    Match.when("number", () => Result.succeed(coerceNumber(ctx, raw))),
    Match.when("date", () => Result.succeed(coerceDate(ctx, raw))),
    Match.when("jsonArray", () => jsonRowsFromField(raw, field.key)),
    Match.when("boolean", () => Result.succeed(coerceBoolean(ctx, raw))),
    Match.when("structured", () => structuredFromField(raw, ctx.clearable, field.key)),
    Match.exhaustive,
  );
};

/**
 * Encode one field's `TriState` onto the wire as payload
 * entries: `Assign` → `[key, value]`, `Clear` → `[key, null]`, `CarryForward`
 * → no entry, so the key is absent.
 */
const toWireEntries = (
  key: string,
  state: TriState.TriState<CommandPayloadValue>,
): Array<readonly [string, CommandPayloadValue]> =>
  TriState.match<CommandPayloadValue, Array<readonly [string, CommandPayloadValue]>>({
    onCarryForward: () => [],
    onClear: () => [[key, null]],
    onAssign: (value) => [[key, value]],
  })(state);

/** Entries of an encoded payload, or why a field of it could not be read. */
type WireEntries = Result.Result<
  Array<readonly [string, CommandPayloadValue]>,
  InvalidFieldPayload
>;

/**
 * Adapt every field of `commandPlan` present in `mode`, in plan order, to its
 * wire entries ({@link toWireEntries}): through the field's override when it
 * has one, else the default {@link coerce}. The first field that fails, fails
 * them all.
 */
const adaptFields = (
  commandPlan: CommandPlan,
  overrides: AdaptOverrides,
  mode: "create" | "update",
  input: FormInputRecord,
): WireEntries => {
  const present = Array.filter(commandPlan.fields, (field) =>
    mode === "create" ? field.inCreate : field.inUpdate,
  );
  const entries = Array.map(present, (field): WireEntries => {
    const override = overrides[field.key];
    const raw = input[field.key];
    const adapted = override ? override(raw) : coerce(field, mode, raw);
    return Result.map(Result.isResult(adapted) ? adapted : Result.succeed(adapted), (state) =>
      toWireEntries(field.key, state),
    );
  });
  return Result.map(Result.all(entries), Array.flatten);
};

/**
 * Derive the create adapter: validated all-string input → encoded create
 * command payload (a value for an assigned field; a field that carries
 * forward, blank or absent, is left out). `overrides` replace the default
 * per-field coercion for genuinely irregular fields (e.g. a create-time
 * fallback default).
 *
 * A `jsonArray` or `structured` field holding malformed JSON fails with an
 * {@link InvalidFieldPayload}: the all-string input schema doesn't look
 * inside it. Lift the result into a command with `Effect.fromResult`.
 */
export const createAdapter =
  (commandPlan: CommandPlan, overrides: AdaptOverrides = {}) =>
  (input: FormInputRecord): Result.Result<CommandPayload, InvalidFieldPayload> =>
    Result.map(adaptFields(commandPlan, overrides, "create", input), (entries) =>
      Record.fromEntries([
        ...(commandPlan.clientId ? toWireEntries("id", trimToCarryForward(input.id)) : []),
        ...entries,
      ]),
    );

/**
 * Derive the update adapter: validated all-string input → encoded update
 * command payload: an assigned value sets, `null` clears a clearable field,
 * and a field that carries forward is left out of the payload. The required
 * `id` passes through as-is — the command's canonical decode brands it. Fails
 * as {@link createAdapter}'s does.
 */
export const updateAdapter =
  (commandPlan: CommandPlan, overrides: AdaptOverrides = {}) =>
  (input: FormInputRecord): Result.Result<CommandPayload, InvalidFieldPayload> =>
    Result.map(adaptFields(commandPlan, overrides, "update", input), (entries) =>
      Record.fromEntries([["id", input.id] as const, ...entries]),
    );
