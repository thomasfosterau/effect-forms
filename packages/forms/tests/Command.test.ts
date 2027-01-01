import { assert, describe, expect, it } from "vite-plus/test";
import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import { flow } from "effect/Function";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import type { ServiceFreeSchema } from "../src/Validate.ts";
import {
  blankDefaults,
  createAdapter,
  type FieldPlan,
  formInputFields,
  inputLimits,
  type FormInputField,
  type InvalidFieldPayload,
  InvalidJsonRowsError,
  InvalidStructuredJsonError,
  jsonRowsFromField,
  plan,
  updateAdapter,
} from "../src/Command.ts";
import * as TriState from "@thomasfosterau/effect-ext/TriState";

/** The payload of an adapter whose every field can be read. */
const payloadOf = Result.getOrElse((error: InvalidFieldPayload) => assert.fail(error.message));
const createPayload = (...args: Parameters<typeof createAdapter>) =>
  flow(createAdapter(...args), payloadOf);
const updatePayload = (...args: Parameters<typeof updateAdapter>) =>
  flow(updateAdapter(...args), payloadOf);

// Synthetic command pair exercising every field kind and both tri-state
// shapes — mirrors the host app's flat Create*/Update* structs (required
// bare fields at create; `optional(NullOr(...))` = clearable at update).

const Uuid = Schema.String.check(Schema.isUUID());
const ParentId = Schema.String.check(Schema.isUUID()).pipe(Schema.brand("ParentId"));
const Row = Schema.Struct({
  id: Schema.optional(Uuid),
  agentId: Schema.String,
  creditedName: Schema.optional(Schema.String),
  orderingPosition: Schema.Finite,
});
// Mirrors `Visibility` (packages/models/src/models/content.ts) — a plain
// string-literal union, never nullable.
const Visibility = Schema.Literals(["public", "private", "unlisted"]);
// Mirrors `InlineDocumentShape` / `BlockDocumentShape` (@thomasfosterau/editor)
// structurally: a struct, not a `Schema.declare`.
const Doc = Schema.Struct({ type: Schema.Literal("doc"), text: Schema.String });

const CreateThing = Schema.Struct({
  id: Schema.optional(Uuid),
  title: Schema.String,
  parentId: ParentId,
  note: Schema.optional(Schema.String),
  count: Schema.optional(Schema.Finite),
  publishedOn: Schema.optional(Schema.DateFromString),
  rows: Schema.optional(Schema.Array(Row)),
  // Bare, like `CreateQuestion.pinned` — required at create, defaults `false`.
  isPinned: Schema.Boolean,
  visibility: Schema.optional(Visibility),
  // Bare, like `CreateQuestion.title` — required at create.
  caption: Doc,
  document: Schema.optional(Doc),
});

const UpdateThing = Schema.Struct({
  id: Uuid,
  title: Schema.optional(Schema.String),
  parentId: Schema.optional(Schema.NullOr(ParentId)),
  note: Schema.optional(Schema.NullOr(Schema.String)),
  count: Schema.optional(Schema.NullOr(Schema.Finite)),
  publishedOn: Schema.optional(Schema.NullOr(Schema.DateFromString)),
  rows: Schema.optional(Schema.Array(Row)),
  // Not `NullOr` — like `UpdateQuestion.pinned`, boolean fields skip rather
  // than clear.
  isPinned: Schema.optional(Schema.Boolean),
  visibility: Schema.optional(Visibility),
  caption: Schema.optional(Schema.NullOr(Doc)),
  document: Schema.optional(Schema.NullOr(Doc)),
});

const thing = plan(CreateThing, UpdateThing);
const plansByKey = Record.fromEntries(
  Array.map(thing.fields, (field) => [field.key, field] as const),
);
const planField = (key: string): FieldPlan => {
  const fieldPlan = Record.get(plansByKey, key);
  assert(Option.isSome(fieldPlan), `Missing field plan for ${key}`);
  return fieldPlan.value;
};
const byKey = {
  title: planField("title"),
  parentId: planField("parentId"),
  note: planField("note"),
  count: planField("count"),
  publishedOn: planField("publishedOn"),
  rows: planField("rows"),
  isPinned: planField("isPinned"),
  visibility: planField("visibility"),
  caption: planField("caption"),
  document: planField("document"),
};
const isoString = (date: Date) => date.toISOString();

/** A field that may be left blank. */
const orBlank = <S extends Schema.Top>(schema: S) =>
  Schema.optional(Schema.Union([Schema.Literal(""), schema]));

describe("Command.plan", () => {
  it("detects the client-generated create id", () => {
    expect(thing.clientId).toBe(true);
    const serverAssigned = plan(
      Schema.Struct({ title: Schema.String }),
      Schema.Struct({ id: Uuid, title: Schema.optional(Schema.String) }),
    );
    expect(serverAssigned.clientId).toBe(false);
  });

  it("keeps update-struct declaration order and excludes id", () => {
    expect(thing.fields.map((field) => field.key)).toEqual([
      "title",
      "parentId",
      "note",
      "count",
      "publishedOn",
      "rows",
      "isPinned",
      "visibility",
      "caption",
      "document",
    ]);
  });

  it("classifies kinds by decode probes (brands and date transforms included)", () => {
    expect(byKey.title.kind).toBe("text");
    expect(byKey.parentId.kind).toBe("id");
    expect(byKey.note.kind).toBe("text");
    expect(byKey.count.kind).toBe("number");
    expect(byKey.publishedOn.kind).toBe("date");
    expect(byKey.rows.kind).toBe("jsonArray");
  });

  it("classifies a bare Schema.Boolean field as boolean (decode probe)", () => {
    expect(byKey.isPinned.kind).toBe("boolean");
  });

  it("classifies a literal union as enum and reads its options off the AST", () => {
    expect(byKey.visibility.kind).toBe("enum");
    expect(byKey.visibility.options).toEqual(["public", "private", "unlisted"]);
    // Non-enum kinds carry no `options`.
    expect(byKey.title.options).toBeUndefined();
  });

  it("classifies a struct-shaped field (inline/block document JSON) as structured", () => {
    expect(byKey.caption.kind).toBe("structured");
    expect(byKey.document.kind).toBe("structured");
  });

  it("classifies a string whose pattern refuses every probe as text", () => {
    const Digits = Schema.String.check(Schema.isPattern(/^\d*$/));
    const Handle = Schema.TemplateLiteral(["@", Schema.String]);
    const create = Schema.Struct({ digits: Digits, handle: Schema.optional(Handle) });
    expect(plan(create, create).fields.map((field) => field.kind)).toEqual(["text", "text"]);
  });

  it("classifies a blank or something narrower as text, but not a union with a number", () => {
    const Rule = Schema.String.check(Schema.isPattern(/^FREQ=/));
    const create = Schema.Struct({
      rule: orBlank(Rule),
      kind: orBlank(Schema.Literals(["water", "prune"])),
      either: Schema.NullOr(Schema.Union([Rule, Schema.TemplateLiteral(["@", Schema.String])])),
    });
    expect(plan(create, create).fields.map((field) => field.kind)).toEqual([
      "text",
      "text",
      "text",
    ]);
    const mixed = Schema.Struct({ mixed: orBlank(Schema.Literals(["a", 1])) });
    expect(() => plan(mixed, mixed)).toThrow('field "mixed" matches no known kind');
  });

  it("still throws at plan time on a Schema.declare'd field (uploads, images)", () => {
    const Upload = Schema.declare(
      (input): input is { readonly bytes: Uint8Array } =>
        Predicate.isObjectOrArray(input) && "bytes" in input,
    );
    expect(() =>
      plan(
        Schema.Struct({ title: Schema.String, file: Upload }),
        Schema.Struct({ id: Uuid, file: Schema.optional(Upload) }),
      ),
    ).toThrow('field "file" matches no known kind');
  });

  it("passes required create ids through raw and never trims id fields", () => {
    const adaptCreate = createPayload(thing);
    expect(adaptCreate({ title: "T", parentId: " p1 " }).parentId).toBe(" p1 ");
    const adaptUpdate = updatePayload(thing);
    expect(adaptUpdate({ id: "u1", parentId: " p1 " }).parentId).toBe(" p1 ");
  });

  it("reads required-at-create and clearable-at-update off the struct shapes", () => {
    expect(byKey.title.createRequired).toBe(true);
    expect(byKey.parentId.createRequired).toBe(true);
    expect(byKey.note.createRequired).toBe(false);
    expect(byKey.note.updateClearable).toBe(true);
    expect(byKey.title.updateClearable).toBe(false);
    expect(byKey.rows.updateClearable).toBe(false);
    // Bare boolean/struct fields are create-required like any other bare field.
    expect(byKey.isPinned.createRequired).toBe(true);
    expect(byKey.isPinned.updateClearable).toBe(false);
    expect(byKey.visibility.createRequired).toBe(false);
    expect(byKey.visibility.updateClearable).toBe(false);
    expect(byKey.caption.createRequired).toBe(true);
    expect(byKey.caption.updateClearable).toBe(true);
    expect(byKey.document.createRequired).toBe(false);
    expect(byKey.document.updateClearable).toBe(true);
  });
});

// A create field the struct lets a payload leave out is not required, however
// the schema spells it.
describe("Command.plan — optional keys on create", () => {
  const omittable = [
    ["optionalKey(String)", Schema.optionalKey(Schema.String)],
    ["optionalKey(NullOr(String))", Schema.optionalKey(Schema.NullOr(Schema.String))],
    ["optional(String)", Schema.optional(Schema.String)],
    ["UndefinedOr(String)", Schema.UndefinedOr(Schema.String)],
    ["OptionFromOptionalKey(String)", Schema.OptionFromOptionalKey(Schema.String)],
    [
      "withDecodingDefaultKey(String)",
      Schema.String.pipe(Schema.withDecodingDefaultKey(Effect.succeed("en"))),
    ],
  ] as const;

  it.each(omittable)("leaves a blank %s out of the payload", (_name, field) => {
    const create = Schema.Struct({ id: Uuid, title: Schema.String, note: field });
    const commandPlan = plan(create, Schema.Struct({ id: Uuid }));
    expect(commandPlan.fields.map(({ createRequired, key }) => [key, createRequired])).toEqual([
      ["title", true],
      ["note", false],
    ]);
    expect(createPayload(commandPlan)({ title: "T", note: "" })).toEqual({ title: "T" });
  });
});

// The `OptionFrom*` family must classify as its inner type does under
// the plain `optional(NullOr(X))` spelling.
describe("Command.plan — OptionFrom* fields", () => {
  const inners = [
    ["String", Schema.String, "text"],
    ["Finite", Schema.Finite, "number"],
    ["DateFromString", Schema.DateFromString, "date"],
    ["Uuid", Uuid, "id"],
    ["branded id", ParentId, "id"],
    ["struct", Doc, "structured"],
    ["Literals", Visibility, "enum"],
  ] as const;
  const optionWrappers = [
    ["OptionFromNullOr", Schema.OptionFromNullOr],
    ["OptionFromUndefinedOr", Schema.OptionFromUndefinedOr],
    [
      "OptionFromNullishOr",
      (serviceFreeSchema: ServiceFreeSchema) => Schema.OptionFromNullishOr(serviceFreeSchema),
    ],
  ] as const;
  const fieldWrappers = [
    ["optional", Schema.optional],
    ["optionalKey", Schema.optionalKey],
  ] as const;

  const cases = Array.flatMap(inners, ([innerName, inner, kind]) =>
    Array.flatMap(optionWrappers, ([optionName, wrapOption]) =>
      Array.map(
        fieldWrappers,
        ([fieldName, wrapField]) =>
          [
            `${fieldName}(${optionName}(${innerName}))`,
            kind,
            wrapField(wrapOption(inner)),
          ] as const,
      ),
    ),
  );

  it.each(cases)("classifies %s as %s", (_name, kind, field) => {
    const fieldPlan = Array.getUnsafe(
      plan(Schema.Struct({ value: field }), Schema.Struct({ id: Uuid })).fields,
      0,
    );
    expect(fieldPlan.kind).toBe(kind);
  });

  it.each(inners)("matches the optional(NullOr(%s)) classification", (_name, inner) => {
    const viaNullOr = Array.getUnsafe(
      plan(
        Schema.Struct({ value: Schema.optional(Schema.NullOr(inner)) }),
        Schema.Struct({ id: Uuid, value: Schema.optional(Schema.NullOr(inner)) }),
      ).fields,
      0,
    );
    const viaOption = Array.getUnsafe(
      plan(
        Schema.Struct({ value: Schema.optional(Schema.OptionFromNullOr(inner)) }),
        Schema.Struct({ id: Uuid, value: Schema.optional(Schema.OptionFromNullOr(inner)) }),
      ).fields,
      0,
    );
    expect(viaOption).toEqual(viaNullOr);
  });

  it("reads enum options through the Option wrapper", () => {
    const fieldPlan = Array.getUnsafe(
      plan(
        Schema.Struct({ certainty: Schema.optional(Schema.OptionFromNullOr(Visibility)) }),
        Schema.Struct({ id: Uuid }),
      ).fields,
      0,
    );
    expect(fieldPlan.options).toEqual(["public", "private", "unlisted"]);
  });

  it("still throws on an Option of a Schema.declare'd type", () => {
    const Upload = Schema.declare(
      (input): input is { readonly bytes: Uint8Array } =>
        Predicate.isObjectOrArray(input) && "bytes" in input,
    );
    expect(() =>
      plan(
        Schema.Struct({ file: Schema.optional(Schema.OptionFromNullOr(Upload)) }),
        Schema.Struct({ id: Uuid }),
      ),
    ).toThrow('field "file" matches no known kind');
  });

  // End to end: the derived adapters' encoded payload decodes through the
  // command structs — a value to `Some`, blank to absent (create) or `None`
  // (update clear).
  const CreateEntry = Schema.Struct({
    startedAt: Schema.optional(Schema.OptionFromNullOr(Schema.DateFromString)),
    content: Schema.optional(Schema.OptionFromNullOr(Doc)),
    certainty: Schema.optional(Schema.OptionFromNullOr(Visibility)),
  });
  const UpdateEntry = Schema.Struct({
    id: Uuid,
    startedAt: Schema.optional(Schema.OptionFromNullOr(Schema.DateFromString)),
    content: Schema.optional(Schema.OptionFromNullOr(Doc)),
    certainty: Schema.optional(Schema.OptionFromNullOr(Visibility)),
  });
  const entry = plan(CreateEntry, UpdateEntry);
  const id = "9f8c1c2e-4b3a-4c5d-8e6f-0a1b2c3d4e5f";
  const filled = {
    startedAt: "2024-01-02",
    content: '{"type":"doc","text":"hi"}',
    certainty: "public",
  };

  it("derives clearable update fields", () => {
    expect(Array.map(entry.fields, (field) => [field.kind, field.updateClearable])).toEqual([
      ["date", true],
      ["structured", true],
      ["enum", true],
    ]);
  });

  it("decodes a filled create payload to Some", () => {
    const decoded = Schema.decodeSync(CreateEntry)(createPayload(entry)(filled));
    expect(Option.map(decoded.startedAt ?? Option.none(), isoString)).toEqual(
      Option.some("2024-01-02T00:00:00.000Z"),
    );
    expect(decoded.content).toEqual(Option.some({ type: "doc", text: "hi" }));
    expect(decoded.certainty).toEqual(Option.some("public"));
  });

  it("decodes a blank create payload to absent fields", () => {
    const blank = { startedAt: "", content: "", certainty: "" };
    const payload = createPayload(entry)(blank);
    // Carry-forward fields are left out of the payload entirely.
    expect(payload).toStrictEqual({});
    const decoded = Schema.decodeSync(CreateEntry)(payload);
    expect(decoded.startedAt ?? Option.none()).toEqual(Option.none());
    expect(decoded.content ?? Option.none()).toEqual(Option.none());
  });

  it("decodes a blank update payload to None (clear)", () => {
    const blank = { id, startedAt: "", content: "", certainty: "" };
    const decoded = Schema.decodeUnknownSync(UpdateEntry)(updatePayload(entry)(blank));
    expect(decoded.startedAt).toEqual(Option.none());
    expect(decoded.content).toEqual(Option.none());
    expect(decoded.certainty).toEqual(Option.none());
  });

  it("decodes a filled update payload to Some", () => {
    const decoded = Schema.decodeUnknownSync(UpdateEntry)(updatePayload(entry)({ id, ...filled }));
    expect(Option.map(decoded.startedAt ?? Option.none(), isoString)).toEqual(
      Option.some("2024-01-02T00:00:00.000Z"),
    );
    expect(decoded.certainty).toEqual(Option.some("public"));
  });
});

const decodeFormInput = (fields: { readonly [key: string]: FormInputField }) =>
  Schema.decodeUnknownSync(Schema.Struct(fields));

describe("Command.formInputFields / blankDefaults", () => {
  it("derives the all-string create shape with min-length on required fields", () => {
    const fields = formInputFields(thing, "create");
    const decode = decodeFormInput(fields);
    expect(() => decode({ title: "", parentId: "x", isPinned: "true", caption: "{}" })).toThrow(
      "Expected a value with a length of at least 1",
    );
    expect(
      decode({
        title: "T",
        parentId: "x",
        note: "n",
        isPinned: "true",
        caption: "{}",
      }),
    ).toMatchObject({ title: "T", parentId: "x", note: "n" });
  });

  it("derives the update shape keyed by a UUID id", () => {
    const fields = formInputFields(thing, "update");
    const decode = decodeFormInput(fields);
    expect(() => decode({ id: "not-a-uuid" })).toThrow("Expected a UUID");
    expect(decode({ id: "9f8c1c2e-4b3a-4c5d-8e6f-0a1b2c3d4e5f" })).toMatchObject({
      id: "9f8c1c2e-4b3a-4c5d-8e6f-0a1b2c3d4e5f",
    });
  });

  it("supports per-field schema overrides, spread last", () => {
    const fields = formInputFields(thing, "create", { title: Schema.optional(Schema.String) });
    const decode = decodeFormInput(fields);
    expect(decode({ parentId: "x", isPinned: "true", caption: "{}" })).toMatchObject({
      parentId: "x",
    });
  });

  it("emits blank defaults for every in-mode field", () => {
    expect(blankDefaults(thing, "create")).toEqual({
      id: "",
      title: "",
      parentId: "",
      note: "",
      count: "",
      publishedOn: "",
      rows: "",
      isPinned: "",
      visibility: "",
      caption: "",
      document: "",
    });
    expect(blankDefaults(thing, "update").id).toBe("");
  });
});

describe("Command.createAdapter", () => {
  const adapt = createPayload(thing);

  it("trims required text, skips blanks, passes required ids through raw", () => {
    expect(
      adapt({
        id: " u1 ",
        title: " T ",
        parentId: "p1",
        note: "  ",
        count: "",
        publishedOn: "",
        rows: "",
      }),
    ).toStrictEqual({
      id: "u1",
      title: "T",
      parentId: "p1",
      // Boolean create-required defaults `false`; the rest carry forward, so
      // their keys are absent — structured ignores required-ness, see
      // coerceBoolean / structuredFromField.
      isPinned: false,
    });
  });

  it("coerces numbers, trims dates, and parses row lists", () => {
    const out = adapt({
      title: "T",
      parentId: "p1",
      count: "7",
      publishedOn: " 2024-01-02 ",
      rows: '[{"agentId":"a1"}]',
    });
    expect(out.count).toBe(7);
    expect(out.publishedOn).toBe("2024-01-02");
    expect(out.rows).toEqual([
      { id: undefined, agentId: "a1", creditedName: undefined, orderingPosition: 0 },
    ]);
  });

  it("applies per-field overrides", () => {
    const withDefault = createPayload(thing, {
      title: (raw) => TriState.assign(raw?.trim() || "Untitled"),
    });
    expect(withDefault({ title: " ", parentId: "p1" }).title).toBe("Untitled");
  });

  it("encodes an override's Clear as null and its CarryForward as an absent key", () => {
    const adaptWithStates = createPayload(thing, {
      note: () => TriState.clear,
      count: () => TriState.carryForward,
    });
    const out = adaptWithStates({ title: "T", parentId: "p1", note: "n", count: "1" });
    expect(out.note).toBeNull();
    expect(out).not.toHaveProperty("count");
  });
});

describe("Command.updateAdapter", () => {
  const adapt = updatePayload(thing);

  it("encodes the tri-state: value sets, blank clears clearables, absent skips", () => {
    expect(
      adapt({ id: "u1", title: "", note: "", count: "", publishedOn: "", parentId: "" }),
    ).toStrictEqual({
      id: "u1",
      parentId: null,
      note: null,
      count: null,
      publishedOn: null,
      // Not clearable (title/rows/isPinned/visibility) carry forward, so their
      // keys are absent; clearable structured fields (caption/document) clear
      // on blank, unlike jsonArray's rows.
      caption: null,
      document: null,
    });
    expect(adapt({ id: "u1" })).toStrictEqual({
      id: "u1",
      caption: null,
      document: null,
    });
  });

  it("sets values and keeps dates encoded", () => {
    const out = adapt({ id: "u1", title: " T ", count: "3", publishedOn: "2024-01-02" });
    expect(out.title).toBe("T");
    expect(out.count).toBe(3);
    expect(out.publishedOn).toBe("2024-01-02");
  });
});

describe("Command.createAdapter / updateAdapter — boolean, enum, structured kinds", () => {
  const create = createPayload(thing);
  const update = updatePayload(thing);

  it("boolean: create defaults an absent/blank field to false, never skips", () => {
    expect(create({ title: "T", parentId: "p1" }).isPinned).toBe(false);
    expect(create({ title: "T", parentId: "p1", isPinned: "" }).isPinned).toBe(false);
    expect(create({ title: "T", parentId: "p1", isPinned: "true" }).isPinned).toBe(true);
    expect(create({ title: "T", parentId: "p1", isPinned: "false" }).isPinned).toBe(false);
  });

  it('boolean: update skips an absent field (carries forward); only the literal "true" reads true', () => {
    expect(update({ id: "u1" }).isPinned).toBeUndefined();
    expect(update({ id: "u1", isPinned: "true" }).isPinned).toBe(true);
    expect(update({ id: "u1", isPinned: "false" }).isPinned).toBe(false);
    // Not a checkbox — a bare "on" (the HTML checkbox default value) is not
    // truthy here, unlike Coerce.booleanFromCheckbox.
    expect(update({ id: "u1", isPinned: "on" }).isPinned).toBe(false);
  });

  it("enum: passes the raw select value through untouched — validity is the command's decode's job", () => {
    expect(create({ title: "T", parentId: "p1", visibility: "public" }).visibility).toBe("public");
    expect(create({ title: "T", parentId: "p1" }).visibility).toBeUndefined();
    expect(update({ id: "u1", visibility: "unlisted" }).visibility).toBe("unlisted");
  });

  it("structured: decodes a present value; blank skips (create) or clears (update, clearable)", () => {
    expect(
      create({ title: "T", parentId: "p1", caption: '{"type":"doc","text":"hi"}' }).caption,
    ).toEqual({ type: "doc", text: "hi" });
    expect(create({ title: "T", parentId: "p1", caption: "{}" }).document).toBeUndefined();
    expect(update({ id: "u1" }).caption).toBeNull();
    expect(update({ id: "u1", document: '{"type":"doc","text":"hi"}' }).document).toEqual({
      type: "doc",
      text: "hi",
    });
  });

  it("fails on a malformed structured or row-list field", () => {
    const input = { title: "T", parentId: "p1" };
    expect(createAdapter(thing)({ ...input, caption: "not json" })).toEqual(
      Result.fail(
        new InvalidStructuredJsonError({ message: "Invalid caption payload — expected JSON" }),
      ),
    );
    expect(updateAdapter(thing)({ id: "u1", rows: "{}" })).toEqual(
      Result.fail(new InvalidJsonRowsError({ message: "Invalid rows payload — expected array" })),
    );
  });

  it("takes an override's Result, failing with its failure", () => {
    const adapt = createAdapter(thing, { note: (raw) => jsonRowsFromField(raw, "people") });
    const input = { title: "T", parentId: "p1" };
    expect(Result.map(adapt({ ...input, note: "[]" }), (payload) => payload.note)).toEqual(
      Result.succeed([]),
    );
    expect(adapt({ ...input, note: "{}" })).toEqual(
      Result.fail(new InvalidJsonRowsError({ message: "Invalid people payload — expected array" })),
    );
  });
});

describe("Command.jsonRowsFromField", () => {
  it("carries blank forward, assigns an empty array, falls back to index ordering", () => {
    expect(jsonRowsFromField(undefined, "rows")).toEqual(Result.succeed(TriState.carryForward));
    expect(jsonRowsFromField("  ", "rows")).toEqual(Result.succeed(TriState.carryForward));
    expect(jsonRowsFromField("[]", "rows")).toEqual(Result.succeed(TriState.assign([])));
    expect(
      jsonRowsFromField('[{"agentId":"a","orderingPosition":4},{"agentId":"b"}]', "rows"),
    ).toEqual(
      Result.succeed(
        TriState.assign([
          { id: undefined, agentId: "a", creditedName: undefined, orderingPosition: 4 },
          { id: undefined, agentId: "b", creditedName: undefined, orderingPosition: 1 },
        ]),
      ),
    );
  });

  it.each([
    ["{not json", "Invalid rows payload — expected JSON array"],
    ["{}", "Invalid rows payload — expected array"],
    ["[1]", "Invalid rows entry at index 0"],
    ['[{"agentId":"a"},{"creditedName":"x"}]', "rows entry at index 1 missing agentId"],
  ])("fails on the malformed payload %s", (raw, message) => {
    expect(jsonRowsFromField(raw, "rows")).toEqual(
      Result.fail(new InvalidJsonRowsError({ message })),
    );
  });
});

describe("inputLimits", () => {
  it("reads the text and number checks through optional, nullable, branded and Option fields", () => {
    const Name = Schema.String.check(Schema.isBetweenLength(2, 80));
    const Latitude = Schema.Finite.check(Schema.isBetween({ minimum: -90, maximum: 90 }));
    const latitude = { min: -90, max: 90, step: "any" };
    expect(
      inputLimits(
        Schema.Struct({
          name: Name,
          branded: Name.pipe(Schema.brand("Name")),
          clearable: Schema.optional(Schema.NullOr(Name)),
          fromNull: Schema.OptionFromNullOr(Name),
          latitude: Schema.optional(Schema.NullOr(Latitude)),
          latitudeFromNull: Schema.OptionFromNullOr(Latitude),
        }),
      ),
    ).toEqual({
      name: { minlength: 2, maxlength: 80 },
      branded: { minlength: 2, maxlength: 80 },
      clearable: { minlength: 2, maxlength: 80 },
      fromNull: { minlength: 2, maxlength: 80 },
      latitude,
      latitudeFromNull: latitude,
    });
  });

  it("has no entry for an unlimited text field, nor for one whose limits are its items'", () => {
    expect(
      inputLimits(
        Schema.Struct({
          note: Schema.String,
          parentId: Uuid,
          tags: Schema.Array(Schema.String.check(Schema.isMaxLength(20))),
          status: Schema.Literals(["draft", "published"]),
        }),
      ),
    ).toEqual({});
  });
});
