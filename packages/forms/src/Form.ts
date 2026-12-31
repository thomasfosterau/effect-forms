/**
 * {@link make} — the core entry point: bind an Effect Schema to a form and
 * get back a validator and an empty-state factory.
 *
 * This is the framework-neutral validate-and-seed entry point,
 * expressed as a small object bound to one schema:
 *
 * - `validate(input)` parses an HTML form body (or a plain object) and decodes
 *   it through the schema, returning a {@link FormState} — valid with the
 *   decoded data, or invalid with the nested {@link FormErrors} and the posted
 *   values preserved so the form re-renders what the user typed. It is an
 *   `Effect`, so a schema requiring decoding services composes naturally; it
 *   has no error channel — validation failures live in the returned state.
 * - `empty()` seeds an unposted, invalid-by-default form from the supplied
 *   defaults — what a `load` returns to render a blank create form.
 *
 * Coercion (strings → numbers / booleans / dates) is the schema's job: build
 * the schema from coercing leaves (`Schema.FiniteFromString`, the
 * {@link module:effect-forms/Coerce} helpers, …) so a multipart body decodes
 * cleanly.
 *
 * @module effect-forms/Form
 */

import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";
import * as SchemaParser from "effect/SchemaParser";
import { constraintsFromSchema, type InputConstraints } from "./Constraints.ts";
import { blankValues, type Blanks } from "./Field.ts";
import { issuesToErrors } from "./Errors.ts";
import {
  buildSchema,
  type Encoded as BuilderEncoded,
  type FormBuilder,
  runAsyncRefinements,
  type Values,
} from "./FormBuilder.ts";
import { type FormBodyRecord, formDataToObject, requestToObject } from "./FormData.ts";
import { type FormIssue, type LeafFormatter, schemaIssuesToFormIssues } from "./Issues.ts";
import {
  type FormState,
  type InvalidFormState,
  make as makeFormState,
  invalid,
  valid,
  type MakeFormStateOptions,
  type ValidatedFormState,
} from "./State.ts";
import * as Steps from "./Steps.ts";

/**
 * Everything {@link Form.validate} accepts: a posted body (`FormData`,
 * `URLSearchParams`, or a `Request` carrying one), or an already-structured
 * object of the schema's `Encoded` type. Omitting the input means "no
 * submission".
 */
export type FormInput<Encoded> = FormData | URLSearchParams | Request | Encoded;

/** Options for {@link make}. */
export interface MakeFormOptions<S extends Schema.Top> {
  /** Distinguishes multiple forms on a page. Defaults to `"default"`. */
  readonly id?: string;
  /** The blank-form values — what {@link Form.empty} seeds and the merge base on failure. */
  readonly defaults: S["Type"];
  /** Override the per-leaf message rendering. */
  readonly leafFormatter?: LeafFormatter;
  /** Constraint overrides deep-merged over the AST-derived tree. */
  readonly constraints?: InputConstraints;
  /** Derive {@link InputConstraints} from the schema AST (default `true`). */
  readonly deriveConstraints?: boolean;
}

/**
 * A schema bound to a form: a validator plus an empty-state factory. `Blank`
 * is the type of the blank form's data ({@link make}'s `defaults`, the
 * schema's decoded type; a builder form's encoded defaults or derived
 * blanks), and `R` the services `validate` needs (the schema's decoding
 * services, plus a builder's `refineEffect` services).
 */
export interface Form<
  S extends Schema.Top,
  Message = unknown,
  Blank = S["Type"],
  R = S["DecodingServices"],
> {
  readonly schema: S;
  readonly id: string;
  readonly constraints: InputConstraints;
  /** Seed a blank, unposted form from the defaults. */
  empty(overrides?: MakeFormStateOptions<Message>): FormState<Blank, Message>;
  /**
   * Parse a form body (no decode) into a structured object; an
   * already-structured object passes through.
   */
  parse(input: FormData | URLSearchParams | S["Encoded"]): FormBodyRecord | S["Encoded"];
  /**
   * Validate a submission into a {@link FormState}. Never fails on the error
   * channel — schema failures become `errors` on the returned (invalid) state.
   * With no `input` (no submission) it answers the {@link Form.empty} state.
   * A `Request` whose body can't be read as a form dies with
   * {@link UnreadableBody}.
   */
  validate(
    input?: FormInput<S["Encoded"]>,
  ): Effect.Effect<ValidatedFormState<S["Type"], Blank, Message>, never, R>;
  /** The steps the form is filled in over, in order; empty for one shown whole. */
  readonly steps: Steps.StepList;
  /**
   * What a page does with a post: {@link validate} it, unless it comes from a
   * step before the last (as `Steps.fieldName` in the body says), which is
   * validated alone and answers {@link StepAnswered}.
   */
  submit(
    input: FormInput<S["Encoded"]>,
  ): Effect.Effect<Submitted<S["Type"], Blank, Message>, never, R>;
}

/** A step before the last was posted: `state` is the form to show next, at the step after it or at it again. */
export interface StepAnswered<D, Message = unknown> {
  readonly _tag: "StepAnswered";
  /** `isValid` says whether the step passed. The form as a whole hasn't been validated. */
  readonly state: FormState<D, Message>;
}

/** The whole form was posted: `state` is what {@link Form.validate} answers. */
export interface WholeValidated<A, Blank = A, Message = unknown> {
  readonly _tag: "WholeValidated";
  readonly state: ValidatedFormState<A, Blank, Message>;
}

/** What {@link Form.submit} answers. */
export type Submitted<A, Blank = A, Message = unknown> =
  | StepAnswered<A | Blank, Message>
  | WholeValidated<A, Blank, Message>;

/** {@link Form.submit} of a whole form, validated by `state`. */
const whole = <A, Blank, Message, R>(
  validated: Effect.Effect<ValidatedFormState<A, Blank, Message>, never, R>,
): Effect.Effect<Submitted<A, Blank, Message>, never, R> =>
  Effect.map(validated, (state) => ({ _tag: "WholeValidated", state }));

/** {@link Form.parse}: flatten a posted body shaped by `schema`, pass a plain record through. */
const parseInput =
  (schema: Schema.Top): Form<Schema.Top>["parse"] =>
  (input) =>
    input instanceof FormData || input instanceof URLSearchParams
      ? formDataToObject(input, schema)
      : input;

export {
  /**
   * The defect {@link Form.validate} dies with when a `Request`'s body can't be
   * read as a form: `validate` never fails, and an unreadable body is not a
   * validation failure but a caller bug. Read the body with
   * `FormData.requestToObject` first to handle it as a typed failure.
   */
  UnreadableBody,
} from "./FormData.ts";

/** The submission as a structured object, or `None` for no submission. */
const toStructured = <Encoded>(
  schema: Schema.Top,
  input?: FormInput<Encoded>,
): Effect.Effect<Option.Option<FormBodyRecord | Encoded>> => {
  if (input === undefined) return Effect.succeedNone;
  if (input instanceof Request) {
    return requestToObject(input, schema).pipe(Effect.asSome, Effect.orDie);
  }
  if (input instanceof FormData || input instanceof URLSearchParams) {
    return Effect.succeedSome(formDataToObject(input, schema));
  }
  return Effect.succeedSome(input);
};

/**
 * Bind `schema` to a form: `validate(input)` decodes a submission into a
 * {@link FormState} (it never fails — validation failures live in the state;
 * its requirements are the schema's decoding services) and `empty()` seeds a
 * blank form from `defaults`. The returned {@link Form} is stateless and
 * reusable across requests.
 *
 * @example
 * ```ts
 * import * as Effect from "effect/Effect"
 * import * as Schema from "effect/Schema"
 * import { Form } from "@thomasfosterau/effect-forms"
 *
 * const signup = Form.make(
 *   Schema.Struct({ name: Schema.String.check(Schema.isMinLength(2)) }),
 *   { id: "signup", defaults: { name: "" } },
 * )
 *
 * const state = Effect.runSync(signup.validate(new URLSearchParams({ name: "A" })))
 * console.log(state.isValid) // false
 * console.log(state.data) // { name: "A" } — the posted value, kept for re-render
 * ```
 */
export function make<S extends Schema.Top, Message = unknown>(
  schema: S,
  options: MakeFormOptions<S>,
): Form<S, Message> {
  return bind<S, Message, S["Type"]>(schema, options, options.defaults);
}

/** {@link make} over blank-form values `defaults` of any type `Blank`. */
function bind<S extends Schema.Top, Message, Blank>(
  schema: S,
  options: Omit<MakeFormOptions<S>, "defaults">,
  defaults: Blank,
): Form<S, Message, Blank> {
  const id = options.id ?? "default";
  const { leafFormatter } = options;
  const constraints =
    options.deriveConstraints === false
      ? (options.constraints ?? {})
      : constraintsFromSchema(schema, options.constraints ?? {});
  // `errors: "all"` collects every field failure (collect-all) rather
  // than stopping at the first, so the whole form lights up at once.
  const decode = SchemaParser.decodeUnknownEffect(schema, { errors: "all" });

  const empty: Form<S, Message, Blank>["empty"] = (overrides = {}) =>
    makeFormState<Blank, Message>(defaults, {
      id,
      isValid: false,
      isPosted: false,
      constraints,
      ...overrides,
    });

  const parse: Form<S, Message, Blank>["parse"] = parseInput(schema);

  const validate: Form<S, Message, Blank>["validate"] = (input) =>
    toStructured(schema, input).pipe(
      Effect.flatMap((submitted) =>
        Option.match(submitted, {
          onNone: () =>
            Effect.succeed<ValidatedFormState<S["Type"], Blank, Message>>({
              ...empty(),
              isValid: false,
            }),
          onSome: (object) =>
            decode(object).pipe(
              Effect.matchEffect({
                onSuccess: (data) =>
                  Effect.succeed(
                    valid<S["Type"], Message>(data, {
                      id,
                      isPosted: true,
                      constraints,
                    }),
                  ),
                onFailure: (issue) => {
                  // Only an object submission has properties to merge.
                  const postedFields = Predicate.isObjectOrArray(object) ? object : {};
                  // A failed decode holds the posted values merged over the blank (so
                  // the form re-renders what the user typed), typed as the blank. Only
                  // an object blank has properties to merge; any other blank is held
                  // as it is.
                  const posted: Blank = Predicate.isObjectKeyword(defaults)
                    ? { ...defaults, ...postedFields }
                    : defaults;
                  return Effect.succeed(
                    invalid<Blank, Message>(posted, {
                      id,
                      isPosted: true,
                      constraints,
                      errors: issuesToErrors(schemaIssuesToFormIssues(issue, leafFormatter)),
                    }),
                  );
                },
              }),
            ),
        }),
      ),
      Effect.withSpan("effect-forms/Form.validate", { attributes: { "form.id": id } }),
    );

  return {
    schema,
    id,
    constraints,
    empty,
    parse,
    validate,
    steps: [],
    submit: (input) => whole(validate(input)),
  };
}

/** Options for {@link fromBuilder}. Like {@link MakeFormOptions} but `defaults` is optional. */
export interface FromBuilderOptions<F extends Schema.Struct.Fields> {
  /** Distinguishes multiple forms on a page. Defaults to `"default"`. */
  readonly id?: string;
  /** Blank-form values. Defaults to a schema-derived blank per field ({@link Blanks}). */
  readonly defaults?: BuilderEncoded<F>;
  /** Override the per-leaf message rendering. */
  readonly leafFormatter?: LeafFormatter;
  /** Constraint overrides deep-merged over the AST-derived tree. */
  readonly constraints?: InputConstraints;
  /** Derive {@link InputConstraints} from the schema AST (default `true`). */
  readonly deriveConstraints?: boolean;
}

/**
 * The {@link Form} {@link fromBuilder} binds a builder over the struct fields
 * `F` to: its schema is the builder's `Schema.Struct<F>`, its blank data is
 * `Blank`, and `validate` needs the fields' decoding services plus the
 * `refineEffect` refinements' `RefineR`.
 */
export interface BuilderForm<
  F extends Schema.Struct.Fields,
  RefineR,
  Message,
  Blank,
  StepId extends string = string,
> extends Form<Schema.Struct<F>, Message, Blank, Schema.Struct<F>["DecodingServices"] | RefineR> {
  /**
   * Validate `step` alone: its fields, and the refinements it completes (see
   * {@link module:effect-forms/Steps}). When it passes, the state is valid and
   * at the next step, with nothing of that step reported yet; otherwise it is
   * at `step` still. Its data is what was posted over the blank, not decoded.
   */
  validateStep(
    step: StepId,
    input: FormInput<BuilderEncoded<F>>,
  ): Effect.Effect<
    FormState<BuilderEncoded<F> | Blank, Message>,
    never,
    Schema.Struct<F>["DecodingServices"] | RefineR
  >;
}

/**
 * Bind a {@link FormBuilder} to a {@link Form}. Collapses the builder to a
 * schema (see {@link buildSchema}), then behaves like {@link make} — except its
 * `validate` also runs the builder's *asynchronous* refinements after a
 * successful decode, folding any failures into the same nested error tree.
 *
 * Given `defaults` (encoded values), the blank form holds them. Without, it
 * holds a schema-derived blank per field, typed as what it is ({@link Blanks}:
 * `""`, `[]` or a struct of blanks), since a blank need not be a valid encoded
 * value.
 *
 * With {@link FormBuilder.steps}, every state says which step to show: the
 * first when blank, and after a failed `validate` the first with an error.
 */
export function fromBuilder<
  F extends Schema.Struct.Fields,
  RefineR,
  Message = unknown,
  StepId extends string = string,
>(
  builder: FormBuilder<F, RefineR, StepId>,
  options: FromBuilderOptions<F> & { readonly defaults: BuilderEncoded<F> },
): BuilderForm<F, RefineR, Message, BuilderEncoded<F>, StepId>;
export function fromBuilder<
  F extends Schema.Struct.Fields,
  RefineR,
  Message = unknown,
  StepId extends string = string,
>(
  builder: FormBuilder<F, RefineR, StepId>,
  options?: FromBuilderOptions<F> & { readonly defaults?: never },
): BuilderForm<F, RefineR, Message, Blanks<F>, StepId>;
export function fromBuilder<
  F extends Schema.Struct.Fields,
  RefineR,
  Message = unknown,
  StepId extends string = string,
>(
  builder: FormBuilder<F, RefineR, StepId>,
  options: FromBuilderOptions<F> = {},
): BuilderForm<F, RefineR, Message, BuilderEncoded<F> | Blanks<F>, StepId> {
  const schema = buildSchema(builder);
  const defaults: BuilderEncoded<F> | Blanks<F> =
    options.defaults ?? blankValues(builder.structFields);
  const base = bind<Schema.Struct<F>, Message, BuilderEncoded<F> | Blanks<F>>(
    schema,
    options,
    defaults,
  );

  const decode = SchemaParser.decodeUnknownEffect(schema, { errors: "all" });
  const steps = builder.stepList;
  const lastStep = Option.map(Array.last(steps), (step) => step.id);

  type Held = BuilderEncoded<F> | Blanks<F>;
  type Built = BuilderForm<F, RefineR, Message, Held, StepId>;
  type Services = Schema.Struct<F>["DecodingServices"] | RefineR;
  type Posted = FormBodyRecord | BuilderEncoded<F>;

  const snapshot = { id: base.id, isPosted: true, constraints: base.constraints };
  // On a failed validation the state carries the posted values merged over the
  // blank, so the form re-renders what the user typed.
  const failed = (
    object: Posted,
    issues: ReadonlyArray<FormIssue>,
  ): InvalidFormState<Held, Message> => {
    const errors = issuesToErrors(issues);
    return atStep(
      invalid<Held, Message>({ ...defaults, ...object }, { ...snapshot, errors }),
      Option.orElse(Steps.withErrors(steps, errors), () => lastStep),
    );
  };

  const empty: Built["empty"] = (overrides) =>
    base.empty(
      Option.match(Steps.first(steps), {
        onNone: () => ({ ...overrides }),
        onSome: (step) => ({ step, ...overrides }),
      }),
    );

  const validateWhole = (
    object: Posted,
  ): Effect.Effect<ValidatedFormState<Values<F>, Held, Message>, never, Services> =>
    decode(object).pipe(
      Effect.matchEffect({
        onSuccess: (data) =>
          Effect.map(runAsyncRefinements(builder, data), (issues) =>
            Array.isReadonlyArrayNonEmpty(issues)
              ? failed(object, issues)
              : atStep(valid<Values<F>, Message>(data, snapshot), lastStep),
          ),
        onFailure: (issue) =>
          Effect.succeed(failed(object, schemaIssuesToFormIssues(issue, options.leafFormatter))),
      }),
    );

  const validateOne = Effect.fnUntraced(function* (step: string, object: Posted) {
    const own = yield* Steps.fieldIssues(builder, step, object, options.leafFormatter);
    const issues = Array.isReadonlyArrayNonEmpty(own)
      ? own
      : yield* Steps.refinementIssues(builder, step, object);

    if (Array.isReadonlyArrayNonEmpty(issues)) {
      return atStep<FormState<Held, Message>>(failed(object, issues), Option.some(step));
    }
    const next = Steps.after(steps, step);
    return atStep(
      makeFormState<Held, Message>(
        { ...defaults, ...object },
        // The next step hasn't been posted, so what it lacks isn't yet an error.
        { ...snapshot, isPosted: Option.isNone(next) },
      ),
      Option.orElse(next, () => Option.some(step)),
    );
  });

  const postedStep = (object: Posted): Option.Option<string> =>
    Predicate.hasProperty(object, Steps.fieldName)
      ? Option.liftPredicate(object[Steps.fieldName], Predicate.isString)
      : Option.none();

  /** The posted object, and the step it says it comes from, if that is one of the form's. */
  const read = (
    input?: FormInput<BuilderEncoded<F>>,
  ): Effect.Effect<
    Option.Option<{ readonly object: Posted; readonly step: Option.Option<string> }>
  > =>
    Effect.map(
      toStructured(schema, input),
      Option.map((object) =>
        Array.isReadonlyArrayEmpty(steps)
          ? { object, step: Option.none() }
          : { object: withoutStep(object), step: Steps.known(steps, postedStep(object)) },
      ),
    );

  const validate: Built["validate"] = (input) =>
    read(input).pipe(
      Effect.flatMap(
        Option.match({
          onNone: () =>
            Effect.succeed<ValidatedFormState<Values<F>, Held, Message>>({
              ...empty(),
              isValid: false,
            }),
          onSome: ({ object }) => validateWhole(object),
        }),
      ),
      Effect.withSpan("effect-forms/Form.validate", { attributes: { "form.id": base.id } }),
    );

  const validateStep: Built["validateStep"] = (step, input) =>
    read(input).pipe(
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.succeed<FormState<Held, Message>>(empty()),
          onSome: ({ object }) => validateOne(step, object),
        }),
      ),
      Effect.withSpan("effect-forms/Form.validateStep", {
        attributes: { "form.id": base.id, "form.step": step },
      }),
    );

  const submit: Built["submit"] = (input) =>
    Effect.flatMap(
      read(input),
      Option.match({
        onNone: () => whole(validate()),
        onSome: ({ object, step }) =>
          Option.match(
            Option.filter(step, (id) => !Steps.isLast(steps, id)),
            {
              onNone: () => whole(validateWhole(object)),
              onSome: (id): Effect.Effect<Submitted<Values<F>, Held, Message>, never, Services> =>
                Effect.map(validateOne(id, object), (state) => ({ _tag: "StepAnswered", state })),
            },
          ),
      }),
    ).pipe(Effect.withSpan("effect-forms/Form.submit", { attributes: { "form.id": base.id } }));

  return { ...base, empty, validate, validateStep, submit, steps };
}

/** `state` at `step`, if there is one. */
const atStep = <S extends FormState<unknown>>(state: S, step: Option.Option<string>): S =>
  Option.match(step, { onNone: () => state, onSome: (id) => ({ ...state, step: id }) });

/** A posted object without its hidden step field, which is no data of the form's. */
function withoutStep<A>(object: A): A;
function withoutStep(object: FormBodyRecord): FormBodyRecord {
  return Record.filter(object, (_, key) => key !== Steps.fieldName);
}
