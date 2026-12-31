/**
 * The typed entity-form definition builder.
 * `defineEntityForm(commands, (f) => [...])` pairs a `Command.plan`
 * derivation (form-input schemas, blank defaults, tri-state adapters — see
 * `effect-forms/Command`) with an ordered list of typed field
 * entries: shared scalar primitives by kind, and arbitrary widget components
 * for the bespoke fields (pickers, contributor lists). One generic renderer
 * component walks `definition.entries`; per-entity code shrinks to one
 * definition module.
 *
 * Field keys are type-constrained to the command structs' keys, and the
 * builder enforces exhaustiveness at definition time (a runtime check, kept
 * deliberately simple over deep conditional types): every derivable command
 * field must be declared exactly once, so adding a field to a command struct
 * breaks the entity's definition module until the form declares it.
 *
 * `defineForm(inputs, (f) => [...])` is the same builder over the all-string
 * structs the form posts, for a form whose boxes aren't its command's fields.
 *
 * Labels and other message-bearing props are **thunks** (`() => string`,
 * e.g. an i18n message function) resolved at render time, never at
 * module scope — module-scope resolution would freeze the import-time locale.
 *
 * @module effect-forms-svelte/EntityForm
 */

import type { Component } from "svelte";
import { Command, type Validate } from "@thomasfosterau/effect-forms";
import type { FormSchema } from "./FormStore.svelte.ts";
import * as Array from "effect/Array";
import * as HashMap from "effect/HashMap";
import * as HashSet from "effect/HashSet";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";

/** A render-time message thunk — pass the message function itself, uncalled. */
export type MessageThunk = () => string;

/** Presentation options for a scalar text entry. */
export interface TextEntryOptions {
  readonly label: MessageThunk;
  /** A line of guidance shown with the field. */
  readonly hint?: MessageThunk;
  /**
   * The input's `type`. Omitted → text input. A `number` input takes its
   * `min` / `max` / `step` from {@link EntityFormDefinition.limitsFor}. A
   * `datetime-local` input holds and posts a local time with no offset
   * (`2026-01-31T09:00`), so seed it with one, and give the field an
   * `adaptOverrides` entry that turns it into the instant the command takes.
   */
  readonly type?: "text" | "url" | "number" | "date" | "datetime-local";
  /** Keyboard hint for numeric text fields; defaults from the field's derived kind. */
  readonly inputmode?: "numeric";
  /** Force required-ness (defaults to the schema-derived constraint). */
  readonly required?: boolean;
  readonly placeholder?: MessageThunk;
  /**
   * Native limits the struct's checks don't say, over the ones they do. A
   * {@link defineForm} field is a string, so its number boxes need their
   * `min` and `max` here; their `step` is `any` unless this sets it.
   */
  readonly limits?: Command.InputLimits;
}

/** A scalar field rendered by the shared text/textarea primitives. */
export interface ScalarEntry {
  readonly _tag: "scalar";
  readonly key: string;
  readonly multiline: boolean;
  readonly options: TextEntryOptions;
}

/** One option of a select whose options are supplied at render time. */
export interface SelectOption {
  readonly value: string;
  readonly label: string;
}

/** What every `<select>` entry can say, wherever its options come from. */
interface SelectPresentation {
  readonly label: MessageThunk;
  /** A line of guidance shown with the field. */
  readonly hint?: MessageThunk;
  readonly required?: boolean;
}

/** Options for a `<select>` whose values are its literal-union (`enum` kind) field's own. */
export interface EnumSelectOptions extends SelectPresentation {
  /**
   * Per-option render-time label thunks, keyed by the field's derived option
   * *value* (`Command.FieldPlan.options`, read via `fieldFor` — not declared
   * here). The definition throws if a derived value has no matching thunk.
   */
  readonly optionLabels: Readonly<Record<string, MessageThunk>>;
  readonly options?: never;
}

/** Options for a `<select>` whose values aren't in the schema, over a field of any kind. */
export interface SuppliedSelectOptions extends SelectPresentation {
  /**
   * The options, read when the form renders. Where they come from a page's
   * load, return `[]` here and pass them through the renderer's
   * `fieldProps[key].options`. Include the stored value, or the select can't
   * show it.
   */
  readonly options: () => ReadonlyArray<SelectOption>;
  readonly optionLabels?: never;
}

/** Options for a `<select>` entry: labels for its field's own values, or the options themselves. */
export type SelectEntryOptions = EnumSelectOptions | SuppliedSelectOptions;

/**
 * A `<select>` field. With `optionLabels`, its option *values* derive from the
 * field's plan, and the definition checks that the field is `enum`-kind and
 * that every derived value has a label. With `options`, the entry supplies
 * both when it renders.
 */
export interface SelectEntry {
  readonly _tag: "select";
  readonly key: string;
  readonly options: SelectEntryOptions;
}

/**
 * A command field the user doesn't choose: a parent the route fixes, a
 * baseline an update is compared with. The renderer posts its seeded value in
 * a hidden input, and shows its errors with the form-level ones, since it has
 * no control to show them at.
 */
export interface HiddenEntry {
  readonly _tag: "hidden";
  readonly key: string;
}

/** Options for a widget entry (picker / rows list). */
export interface WidgetEntryOptions {
  /** Gate the submit button while this field's value is empty (required pickers). */
  readonly gate?: boolean;
}

/**
 * A bespoke widget field. The renderer bridges the store to the widget through
 * the widget contract — `name`, `value`, `onChange`, `errors` — which
 * are **reserved keys**: the bridge is spread last, so a `props()` thunk or a
 * load-supplied field prop can never silently sever the store binding.
 */
export interface WidgetEntry<Props extends Record<string, any> = any> {
  readonly _tag: "widget";
  readonly key: string;
  /** `"value"` bridges a string FK; `"rows"` bridges a controlled row list. */
  readonly bridge: "value" | "rows";
  // reason: the renderer composes arbitrary widgets; per-widget prop checking
  // happens in the definition module via the builder's generic signature.
  readonly component: Component<Props>;
  /** The widget's own props, resolved at render time; the bridge keys are the renderer's. */
  readonly props: () => WidgetOwnProps<Props>;
  readonly options: WidgetEntryOptions;
}

/** The widget-contract keys the renderer supplies to every widget (see {@link WidgetEntry}). */
export type WidgetBridgeKey = "name" | "value" | "onChange" | "errors";

/**
 * The props a widget entry's `props()` thunk may supply: any of the
 * component's own props except the {@link WidgetBridgeKey}s, which the
 * renderer owns.
 */
export type WidgetOwnProps<Props> = Partial<Omit<Props, WidgetBridgeKey>>;

/** One ordered entry in an entity form definition. */
export type EntityFormEntry = ScalarEntry | WidgetEntry | SelectEntry | HiddenEntry;

/** The per-mode submit labels. */
export interface SubmitMessages {
  readonly create: MessageThunk;
  readonly update: MessageThunk;
}

/** The runtime shape `defineEntityForm` accepts for a command struct. */
export interface CommandStructLike {
  readonly fields: Readonly<Record<string, Validate.ServiceFreeSchema>>;
}

/**
 * The derived Form-Input schema of one mode: a {@link FormSchema} over
 * {@link Command.FormInputRecord}. A renderer seeds a store straight from
 * it — `createForm({ schema: definition.createInput, defaults:
 * definition.createDefaults })` — with no `FormStore` constructor and no casts.
 */
export type EntityFormInput = FormSchema & {
  readonly Type: Command.FormInputRecord;
  readonly Encoded: Command.FormInputRecord;
};

/**
 * Everything one renderer needs, whichever constructor made it: what
 * {@link defineForm} returns, and what {@link defineEntityForm} extends with
 * its command adapters.
 */
export interface FormDefinition {
  readonly entries: readonly EntityFormEntry[];
  readonly createInput: EntityFormInput;
  readonly updateInput: EntityFormInput;
  readonly createDefaults: Readonly<Record<string, string>>;
  readonly updateDefaults: Readonly<Record<string, string>>;
  readonly submit: SubmitMessages;
  /** The create struct carries a client-generated id (idempotent retries). */
  readonly clientId: boolean;
  /** Entries visible in one mode, in declaration order. */
  readonly entriesFor: (mode: "create" | "update") => readonly EntityFormEntry[];
  /**
   * The native length and range attributes of one mode's `text` and `number`
   * fields, by key, from the struct's own checks (see
   * {@link Command.inputLimits}).
   */
  readonly limitsFor: (mode: "create" | "update") => Readonly<Record<string, Command.InputLimits>>;
  /** The plan field behind an entry key. */
  readonly fieldFor: (key: string) => Command.FieldPlan;
}

/** The value `defineEntityForm` returns: the form, and its values' way back to the commands. */
export interface EntityFormDefinition extends FormDefinition {
  readonly plan: Command.CommandPlan;
  /** `Command.createAdapter` over the plan: the create payload, or why a posted field can't be read. */
  readonly adaptCreate: ReturnType<typeof Command.createAdapter>;
  /** `Command.updateAdapter` over the plan: the update payload, or why a posted field can't be read. */
  readonly adaptUpdate: ReturnType<typeof Command.updateAdapter>;
}

/** The writable command keys a definition may declare (the `id` key is renderer-owned). */
export type CommandKeys<C extends CommandStructLike, U extends CommandStructLike> = Exclude<
  Extract<keyof C["fields"] | keyof U["fields"], string>,
  "id"
>;

/** The entry builders handed to the definition callback, key-typed to the command pair. */
export interface EntryBuilders<K extends string> {
  /** A scalar field rendered by the shared `TextInputField`. */
  text(key: K, options: TextEntryOptions): EntityFormEntry;
  /** A scalar field rendered by the shared `TextAreaInputField`. */
  textarea(key: K, options: TextEntryOptions): EntityFormEntry;
  /**
   * A `<select>` field. Give `optionLabels` for a literal-union (`enum` kind)
   * field, whose values are derived from its plan, or `options` for values
   * known only when the form renders.
   */
  select(key: K, options: SelectEntryOptions): EntityFormEntry;
  /**
   * A field with no control, posted as it was seeded (a parent the route
   * fixes). Seed it through the renderer's initial values.
   */
  hidden(key: K): EntityFormEntry;
  /**
   * A bespoke string-valued widget (an FK picker). The renderer supplies
   * `name` / `value` / `onChange` / `errors`; `props()` supplies the rest at
   * render time (labels stay thunk-resolved). `Props` is inferred from
   * `component`; the entry keeps it as {@link WidgetEntry.component}.
   */
  custom<Props extends Record<string, any>>(
    key: K,
    component: Component<Props>,
    props: () => WidgetOwnProps<Props>,
    options?: WidgetEntryOptions,
  ): EntityFormEntry;
  /**
   * A bespoke row-list widget (a contributor list). The renderer owns the row
   * state and supplies `name` / `value` / `onChange` / `errors`; the widget
   * owns the wire serialisation (its hidden input). `Props` is inferred from
   * `component`, as for {@link EntryBuilders.custom}.
   */
  rows<Props extends Record<string, any>>(
    key: K,
    component: Component<Props>,
    props: () => WidgetOwnProps<Props>,
    options?: WidgetEntryOptions,
  ): EntityFormEntry;
}

/** Everything `defineEntityForm` needs beyond the entries. */
export interface DefineEntityFormOptions<C extends CommandStructLike, U extends CommandStructLike> {
  readonly create: C;
  readonly update: U;
  readonly submit: SubmitMessages;
  /**
   * Per-field adapter overrides, per mode — the irregular-coercion escape
   * hatch. Each returns the field's `TriState` from
   * `@thomasfosterau/effect-ext/TriState` (`TriState.assign(value)`,
   * `TriState.clear` or `TriState.carryForward`), which the adapter encodes
   * as the value, `null` or an absent key, or a `Result` of it for a value
   * that may not parse.
   */
  readonly adaptOverrides?: {
    readonly create?: Command.AdaptOverrides;
    readonly update?: Command.AdaptOverrides;
  };
  /** Per-field Form-Input schema overrides, per mode (e.g. an optional create title with a server default). */
  readonly inputOverrides?: {
    readonly create?: Readonly<Record<string, Command.FormInputField>>;
    readonly update?: Readonly<Record<string, Command.FormInputField>>;
  };
  /**
   * Command fields deliberately absent from the standalone form (a carve-out,
   * e.g. BookSeries' `editors` — managed through the Book form's inline-create
   * path instead). Omitted fields are stripped from the create/update field
   * records before `Command.plan` runs, so they need no entry, are never
   * classified (a kind-less omitted field can't throw at definition time),
   * and never appear in the derived input schema, defaults, or adapters.
   */
  readonly omit?: readonly CommandKeys<C, U>[];
}

/**
 * One mode's form-input struct for {@link defineForm}: a `Schema.Struct` whose
 * every field is a string, checks of the struct as a whole included.
 */
export type FormInputStruct = EntityFormInput & {
  readonly fields: Readonly<Record<string, Command.FormInputField>>;
};

/** Everything `defineForm` needs beyond the entries. */
export interface DefineFormOptions<C extends FormInputStruct, U extends FormInputStruct> {
  /**
   * What a create form posts. An `id` here is a client-generated one, minted
   * for each form, so a retried submission stays idempotent.
   */
  readonly create: C;
  /** What an update form posts, its `id` included if it has one. */
  readonly update: U;
  readonly submit: SubmitMessages;
}

const builders: EntryBuilders<string> = {
  text: (key, options) => ({ _tag: "scalar", key, multiline: false, options }),
  textarea: (key, options) => ({ _tag: "scalar", key, multiline: true, options }),
  select: (key, options) => ({ _tag: "select", key, options }),
  hidden: (key) => ({ _tag: "hidden", key }),
  custom: (key, component, props, options = {}) => ({
    _tag: "widget",
    key,
    bridge: "value",
    component,
    props,
    options,
  }),
  rows: (key, component, props, options = {}) => ({
    _tag: "widget",
    key,
    bridge: "rows",
    component,
    props,
    options,
  }),
};

/**
 * A definition-time error: the entries don't match the command structs. Thrown
 * synchronously from the constructors (and `fieldFor`), never as an Effect
 * failure — a definition module that doesn't match its commands must fail at
 * import.
 */
class EntityFormDefinitionError extends Schema.TaggedError<
  EntityFormDefinitionError,
  { readonly brand: unique symbol }
>()("EntityFormDefinitionError", { message: Schema.String }) {}

/**
 * Validate an `f.select` entry against its plan field at definition time. One
 * that supplies its own options fits any field. Otherwise the field must be
 * `enum`-kind (the only kind `Command.plan` derives option values for), and
 * every derived value must have a matching `optionLabels` thunk.
 */
const validateSelectEntry = (
  constructor: string,
  { key, options }: SelectEntry,
  field: Command.FieldPlan,
): void => {
  const { optionLabels } = options;
  if (optionLabels === undefined) return;
  if (field.kind !== "enum") {
    throw new EntityFormDefinitionError({
      message: `${constructor}: entry "${key}" is f.select but its field is "${field.kind}"-kind, not enum — give it options instead of optionLabels`,
    });
  }
  const missingLabels = (field.options ?? []).filter((value) => !Record.has(optionLabels, value));
  if (Array.isReadonlyArrayNonEmpty(missingLabels)) {
    throw new EntityFormDefinitionError({
      message: `${constructor}: entry "${key}" is missing optionLabels for: ${missingLabels.join(", ")}`,
    });
  }
};

/** The structs a definition covers, with their plan. */
interface PlannedStructs {
  readonly create: CommandStructLike;
  readonly update: CommandStructLike;
  readonly plan: Command.CommandPlan;
}

/** The members of a definition that follow from its structs and entries alone. */
type PlannedForm = Pick<
  FormDefinition,
  "entries" | "entriesFor" | "fieldFor" | "limitsFor" | "clientId"
>;

/**
 * One mode's native limits: the struct's own, under each entry's `limits`. A
 * number box over a string field takes any step, since the browser would
 * otherwise refuse a decimal.
 */
const limitsOf = (
  struct: CommandStructLike,
  entries: readonly EntityFormEntry[],
): Readonly<Record<string, Command.InputLimits>> => {
  const derived = Command.inputLimits(struct);
  const declared = Array.flatMap(entries, (entry): Array<[string, Command.InputLimits]> => {
    if (!Predicate.isTagged(entry, "scalar") || !Record.has(struct.fields, entry.key)) return [];
    const { limits, type } = entry.options;
    if (limits === undefined && type !== "number") return [];
    const step: Command.InputLimits = type === "number" ? { step: "any" } : {};
    return [[entry.key, { ...step, ...derived[entry.key], ...limits }]];
  });
  return { ...derived, ...Record.fromEntries(declared) };
};

/**
 * Check that the entries cover the plan's fields exactly, and look both up by
 * key. `constructor` names the caller in the errors.
 */
const planForm = (
  constructor: string,
  { create, update, plan }: PlannedStructs,
  entries: readonly EntityFormEntry[],
): PlannedForm => {
  const limits = { create: limitsOf(create, entries), update: limitsOf(update, entries) };
  const byKey = HashMap.fromIterable(
    Array.map(plan.fields, (field) => [field.key, field] as const),
  );
  const declared = Array.reduce(entries, HashSet.empty<string>(), (seen, entry) => {
    const field = HashMap.get(byKey, entry.key);
    if (Option.isNone(field)) {
      throw new EntityFormDefinitionError({
        message: `${constructor}: entry "${entry.key}" is not a field of either struct`,
      });
    }
    if (HashSet.has(seen, entry.key)) {
      throw new EntityFormDefinitionError({
        message: `${constructor}: entry "${entry.key}" is declared twice`,
      });
    }
    if (Predicate.isTagged(entry, "select")) validateSelectEntry(constructor, entry, field.value);
    return HashSet.add(seen, entry.key);
  });
  const missing = Array.map(
    Array.filter(plan.fields, (field) => !HashSet.has(declared, field.key)),
    (field) => field.key,
  );
  if (Array.isReadonlyArrayNonEmpty(missing)) {
    throw new EntityFormDefinitionError({
      message: `${constructor}: fields not declared by any entry: ${missing.join(", ")} — declare or explicitly widget them`,
    });
  }
  return {
    entries,
    clientId: plan.clientId,
    limitsFor: (mode) => limits[mode],
    entriesFor: (mode) =>
      Array.filter(entries, (entry) =>
        Option.exists(HashMap.get(byKey, entry.key), (field) =>
          mode === "create" ? field.inCreate : field.inUpdate,
        ),
      ),
    fieldFor: (key) =>
      Option.getOrThrowWith(
        HashMap.get(byKey, key),
        () => new EntityFormDefinitionError({ message: `${constructor}: unknown field "${key}"` }),
      ),
  };
};

/**
 * Build an entity-form definition from a command-struct pair and an ordered
 * entry list. Runs once at module load. Throws when the entries don't cover
 * the derivable command fields exactly (exhaustiveness) or name an unknown
 * key — a command-struct change must surface here, at definition time.
 */
export const defineEntityForm = <C extends CommandStructLike, U extends CommandStructLike>(
  options: DefineEntityFormOptions<C, U>,
  build: (f: EntryBuilders<CommandKeys<C, U>>) => readonly EntityFormEntry[],
): EntityFormDefinition => {
  const omitted = HashSet.fromIterable<string>(options.omit ?? []);
  const withoutOmitted = (struct: CommandStructLike): CommandStructLike =>
    HashSet.size(omitted) === 0
      ? struct
      : { fields: Record.filter(struct.fields, (_, key) => !HashSet.has(omitted, key)) };
  const create = withoutOmitted(options.create);
  const update = withoutOmitted(options.update);
  const plan = Command.plan(create, update);

  return {
    ...planForm("defineEntityForm", { create, update, plan }, build(builders)),
    plan,
    createInput: Schema.Struct(
      Command.formInputFields(plan, "create", options.inputOverrides?.create),
    ),
    updateInput: Schema.Struct(
      Command.formInputFields(plan, "update", options.inputOverrides?.update),
    ),
    createDefaults: Command.blankDefaults(plan, "create"),
    updateDefaults: Command.blankDefaults(plan, "update"),
    adaptCreate: Command.createAdapter(plan, options.adaptOverrides?.create),
    adaptUpdate: Command.updateAdapter(plan, options.adaptOverrides?.update),
    submit: options.submit,
  };
};

/**
 * Build a form definition from the all-string structs the form posts, rather
 * than from its commands: when several boxes make one command field, when a
 * value is the form's own, when the fields are known only once a page has
 * loaded, or when the commands can't reach the browser. The entries are
 * checked against the structs as {@link defineEntityForm} checks its
 * commands' fields, and one renderer takes either definition. The app maps the
 * posted values to its command itself.
 *
 * Give a form with one mode the same struct twice. A blank box posts `""`, so
 * a field that may be left blank must accept it. It keeps no state, so a
 * component or a `load` can call it with the fields it has just worked out.
 *
 * @example
 * ```ts skip-type-checking
 * const Place = Schema.Struct({
 *   name: Schema.String.check(Schema.isMinLength(1)),
 *   latitude: Schema.String,
 *   longitude: Schema.String,
 * });
 *
 * export const placeForm = defineForm(
 *   {
 *     create: Place,
 *     update: Schema.Struct({ ...Place.fields, id: Schema.String }),
 *     submit: { create: () => "Add place", update: () => "Save place" },
 *   },
 *   (f) => [
 *     f.text("name", { label: () => "Name", required: true }),
 *     f.text("latitude", { label: () => "Latitude", type: "number" }),
 *     f.text("longitude", { label: () => "Longitude", type: "number" }),
 *   ],
 * );
 * ```
 */
export const defineForm = <C extends FormInputStruct, U extends FormInputStruct>(
  { create, update, submit }: DefineFormOptions<C, U>,
  build: (f: EntryBuilders<CommandKeys<C, U>>) => readonly EntityFormEntry[],
): FormDefinition => {
  const plan = Command.plan(create, update);
  const blank = (input: FormInputStruct): Readonly<Record<string, string>> =>
    Record.map(input.fields, () => "");

  return {
    ...planForm("defineForm", { create, update, plan }, build(builders)),
    createInput: create,
    updateInput: update,
    createDefaults: blank(create),
    updateDefaults: blank(update),
    submit,
  };
};
