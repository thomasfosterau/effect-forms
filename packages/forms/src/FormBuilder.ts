/**
 * Compose a form schema one field at a time, with cross-field refinements.
 * {@link buildSchema} yields an ordinary `Schema.Struct` with every synchronous
 * refinement applied as a check; asynchronous `refineEffect` refinements stay
 * on the builder and run in the Effect-returning validate path.
 *
 * @module effect-forms/FormBuilder
 */

import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";
import type { FieldsRecord } from "./Field.ts";
import * as Field from "./Field.ts";
import type * as Issues from "./Issues.ts";
import type { FormIssue } from "./Issues.ts";
import { filterOutputToFormIssues as issuesFromFilterOutput } from "./Issues.ts";

/** Brand for a {@link FormBuilder}. */
export const TypeId: unique symbol = Symbol.for("@thomasfosterau/effect-forms/FormBuilder");
export type TypeId = typeof TypeId;

/** The decoded values of a builder over the struct fields `F`: what its refinements see. */
export type Values<F extends Schema.Struct.Fields> = Schema.Struct.Type<F>;

/** The decoded values of any builder: every builder's {@link Values} is one. */
export type AnyValues = Values<Schema.Struct.Fields>;

/** The encoded (form-input) values of a builder over the struct fields `F`. */
export type Encoded<F extends Schema.Struct.Fields> = Schema.Struct.Encoded<F>;

/** One step of a multi-step form: the fields it asks for, by name. See {@link FormBuilder.steps}. */
export interface Step<Id extends string = string, K extends string = string> {
  readonly id: Id;
  readonly fields: ReadonlyArray<K>;
}

/** Which fields a refinement reads, which decides the step it runs in. */
interface RefinementScope {
  /** The fields it reads: the ones it names, else every field the builder had when it was attached. */
  readonly fields: ReadonlyArray<string>;
  /** Whether it names them. One that doesn't belongs to the last step. */
  readonly isScoped: boolean;
}

/**
 * A synchronous cross-field refinement — becomes a struct-level schema check.
 * It accepts any later, wider builder's values: it first checks them against
 * the type side of the fields it was attached over (`Schema.is`), which a
 * successfully decoded value of a wider struct always passes, and only then
 * runs its predicate.
 */
interface SyncRefinement extends RefinementScope {
  readonly _tag: "sync";
  readonly run: (values: AnyValues) => Schema.FilterOutput;
  readonly annotations?: Schema.Annotations.Filter;
}

/**
 * An asynchronous cross-field refinement — run by the Effect validate path.
 * Accepts a wider builder's values the same way as {@link SyncRefinement}.
 */
interface AsyncRefinement<R> extends RefinementScope {
  readonly _tag: "async";
  readonly run: (values: AnyValues) => Effect.Effect<Schema.FilterOutput, never, R>;
}

/** Either refinement, with the services `R` an asynchronous one needs. */
type Refinement<R> = SyncRefinement | AsyncRefinement<R>;

/**
 * A form assembled field by field. `F` accumulates the `Schema.Struct` fields
 * (an array field as `Schema.Array(item)`), so {@link buildSchema} returns
 * `Schema.Struct<F>` with its own computed types; `RefineR` accumulates the
 * services the `refineEffect` refinements need, and `StepId` the ids of its
 * {@link FormBuilder.steps}. Immutable — every method
 * returns a new builder.
 */
export interface FormBuilder<
  F extends Schema.Struct.Fields,
  RefineR = never,
  StepId extends string = string,
> {
  readonly [TypeId]: TypeId;
  /** Each field's definition (a scalar or array field), keyed by name. */
  readonly fields: FieldsRecord;
  /** The `Schema.Struct` fields {@link buildSchema} collapses the builder to. */
  readonly structFields: F;
  /**
   * The refinements attached so far, in order. Each accepts this builder's
   * decoded values: one attached before a later field checks the wider value
   * against the fields it saw before its predicate runs.
   */
  readonly refinements: ReadonlyArray<Refinement<RefineR>>;
  /** The steps the form is filled in over, in order; none for a form shown whole. */
  readonly stepList: ReadonlyArray<Step<StepId>>;

  /** Add a scalar field from a key and schema. */
  addField<K extends string, S extends Schema.Top>(
    key: K,
    schema: S,
  ): FormBuilder<F & { readonly [key in K]: S }, RefineR, StepId>;

  /** Add an array field from a key and its item schema; the field is a list of items. */
  addArrayField<K extends string, S extends Schema.Top>(
    key: K,
    itemSchema: S,
  ): FormBuilder<F & { readonly [key in K]: Schema.$Array<S> }, RefineR, StepId>;

  /** Fold another builder's fields, refinements and steps into this one, its steps after these. */
  merge<F2 extends Schema.Struct.Fields, R2, StepId2 extends string>(
    other: FormBuilder<F2, R2, StepId2>,
  ): FormBuilder<F & F2, RefineR | R2, StepId | StepId2>;

  /**
   * Attach a synchronous whole-form validation. The predicate sees the decoded
   * values and returns a {@link Schema.FilterOutput} (`undefined` / `true` to
   * pass, a message / `{ path, issue }` / list to fail). `annotations`
   * (`identifier`, `title`, `description`, …) describe the check in the
   * resulting schema; without them the check stays anonymous.
   */
  refine(
    predicate: (values: Values<F>) => Schema.FilterOutput,
    annotations?: Schema.Annotations.Filter,
  ): FormBuilder<F, RefineR, StepId>;
  /**
   * {@link refine} over the named `fields` alone, which are all the predicate
   * sees. In a form with {@link steps} it runs in the step that completes them;
   * a refinement that names no fields runs in the last step.
   */
  refine<const K extends keyof F & string>(
    fields: ReadonlyArray<K>,
    predicate: (values: Values<Pick<F, K>>) => Schema.FilterOutput,
    annotations?: Schema.Annotations.Filter,
  ): FormBuilder<F, RefineR, StepId>;

  /** Attach an asynchronous whole-form validation (run by the validate path). */
  refineEffect<RD>(
    predicate: (values: Values<F>) => Effect.Effect<Schema.FilterOutput, never, RD>,
  ): FormBuilder<F, RefineR | RD, StepId>;
  /** {@link refineEffect} over the named `fields` alone, as {@link refine} takes them. */
  refineEffect<const K extends keyof F & string, RD>(
    fields: ReadonlyArray<K>,
    predicate: (values: Values<Pick<F, K>>) => Effect.Effect<Schema.FilterOutput, never, RD>,
  ): FormBuilder<F, RefineR | RD, StepId>;

  /**
   * Fill the form in over `steps`, in this order, replacing any it had. Each
   * is validated by itself ({@link module:effect-forms/Steps}); a field that
   * no step names belongs to the last. Throws when two steps share an id.
   */
  steps<const Id extends string>(
    steps: Array.NonEmptyReadonlyArray<Step<Id, keyof F & string>>,
  ): FormBuilder<F, RefineR, Id>;
}

/** Two steps of one form share an id, so a posted one would be ambiguous. */
class DuplicateStepError extends Schema.TaggedError<
  DuplicateStepError,
  { readonly brand: unique symbol }
>()("DuplicateStepError", { message: Schema.String }) {}

/** `steps`, once each has an id of its own. */
const distinctSteps = <Id extends string>(
  steps: ReadonlyArray<Step<Id>>,
): ReadonlyArray<Step<Id>> => {
  const ids = Array.map(steps, (step) => step.id);
  const repeated = Array.findFirst(ids, (id, index) => ids.indexOf(id) !== index);
  if (Option.isSome(repeated)) {
    throw new DuplicateStepError({ message: `Two steps of the form are "${repeated.value}"` });
  }
  return steps;
};

/** What {@link build} assembles a builder from. */
interface Parts<F extends Schema.Struct.Fields, RefineR, StepId extends string> {
  readonly fields: FieldsRecord;
  readonly structFields: F;
  readonly refinements: ReadonlyArray<Refinement<RefineR>>;
  readonly stepList: ReadonlyArray<Step<StepId>>;
}

/**
 * `predicate` over a wider builder's values: run on those that fit `fields`
 * (every successfully decoded value does), and answering `otherwise` for any
 * that don't.
 */
const guarded = <F extends Schema.Struct.Fields, O>(
  fields: F,
  predicate: (values: Values<F>) => O,
  otherwise: O,
): ((values: AnyValues) => O) => {
  const isValues = Schema.is(Schema.Struct(fields));
  return (values) => (isValues(values) ? predicate(values) : otherwise);
};

/** What {@link FormBuilder.refine} takes, for a predicate answering `O`: field names first, or none. */
type RefineArgs<F extends Schema.Struct.Fields, K extends keyof F & string, O> =
  | WholeArgs<F, O>
  | ScopedArgs<F, K, O>;
type WholeArgs<F extends Schema.Struct.Fields, O> = Parameters<
  (predicate: (values: Values<F>) => O, annotations?: Schema.Annotations.Filter) => void
>;
type ScopedArgs<F extends Schema.Struct.Fields, K extends keyof F & string, O> = Parameters<
  (
    fields: ReadonlyArray<K>,
    predicate: (values: Values<Pick<F, K>>) => O,
    annotations?: Schema.Annotations.Filter,
  ) => void
>;

/** Whether the refinement names its fields. */
const isScopedArgs = <F extends Schema.Struct.Fields, K extends keyof F & string, O>(
  args: RefineArgs<F, K, O>,
): args is ScopedArgs<F, K, O> => !Predicate.isFunction(args[0]);

/** A builder of `parts`, its methods closing over them. */
function build<F extends Schema.Struct.Fields, RefineR, StepId extends string>(
  parts: Parts<F, RefineR, StepId>,
): FormBuilder<F, RefineR, StepId> {
  const { fields, structFields, refinements, stepList } = parts;
  const withRefinement = <R2 = never>(
    refinement: Refinement<R2>,
  ): FormBuilder<F, RefineR | R2, StepId> =>
    build<F, RefineR | R2, StepId>({ ...parts, refinements: [...refinements, refinement] });
  const everyField: RefinementScope = { fields: Record.keys(structFields), isScoped: false };

  return {
    [TypeId]: TypeId,
    fields,
    structFields,
    refinements,
    stepList,
    addField: <K extends string, S extends Schema.Top>(key: K, schema: S) =>
      build<F & { readonly [key in K]: S }, RefineR, StepId>({
        ...parts,
        fields: { ...fields, ...Record.singleton(key, Field.makeField(key, schema)) },
        structFields: { ...structFields, ...Record.singleton(key, schema) },
      }),
    addArrayField: <K extends string, S extends Schema.Top>(key: K, itemSchema: S) =>
      build<F & { readonly [key in K]: Schema.$Array<S> }, RefineR, StepId>({
        ...parts,
        fields: { ...fields, ...Record.singleton(key, Field.makeArrayField(key, itemSchema)) },
        structFields: { ...structFields, ...Record.singleton(key, Schema.Array(itemSchema)) },
      }),
    merge: <F2 extends Schema.Struct.Fields, R2, StepId2 extends string>(
      other: FormBuilder<F2, R2, StepId2>,
    ) =>
      build<F & F2, RefineR | R2, StepId | StepId2>({
        fields: { ...fields, ...other.fields },
        structFields: { ...structFields, ...other.structFields },
        refinements: [...refinements, ...other.refinements],
        stepList: distinctSteps<StepId | StepId2>([...stepList, ...other.stepList]),
      }),
    refine: <const K extends keyof F & string>(...args: RefineArgs<F, K, Schema.FilterOutput>) => {
      const [scope, run, annotations] = isScopedArgs(args)
        ? [
            { fields: args[0], isScoped: true },
            guarded(Struct.pick(structFields, args[0]), args[1], undefined),
            args[2],
          ]
        : [everyField, guarded(structFields, args[0], undefined), args[1]];
      return withRefinement(
        annotations === undefined
          ? { _tag: "sync", ...scope, run }
          : { _tag: "sync", ...scope, run, annotations },
      );
    },
    refineEffect: <const K extends keyof F & string, RD>(
      ...args: RefineArgs<F, K, Effect.Effect<Schema.FilterOutput, never, RD>>
    ) => {
      const passes: Effect.Effect<Schema.FilterOutput, never, RD> = Effect.succeed(true);
      return withRefinement<RD>(
        isScopedArgs(args)
          ? {
              _tag: "async",
              fields: args[0],
              isScoped: true,
              run: guarded(Struct.pick(structFields, args[0]), args[1], passes),
            }
          : { _tag: "async", ...everyField, run: guarded(structFields, args[0], passes) },
      );
    },
    steps: <const Id extends string>(
      steps: Array.NonEmptyReadonlyArray<Step<Id, keyof F & string>>,
    ) => build<F, RefineR, Id>({ ...parts, stepList: distinctSteps(steps) }),
  };
}

/** Whether `input` is a {@link FormBuilder}. */
export const isFormBuilder = (
  input: unknown,
): input is FormBuilder<Schema.Struct.Fields, unknown> =>
  Predicate.isObjectOrArray(input) && Predicate.hasProperty(input, TypeId);

/** The struct fields of a builder with no fields yet — what {@link make} starts from. */
export type NoFields = { readonly [key in never]: Schema.Top };

/** The empty builder — the starting point for {@link FormBuilder.addField}. */
export const make: FormBuilder<NoFields, never, never> = build<NoFields, never, never>({
  fields: {},
  structFields: {},
  refinements: [],
  stepList: [],
});

/** Alias of {@link make} — the empty builder. */
export const empty = make;

/**
 * Collapse a builder into an Effect Schema: the `Schema.Struct` of its fields
 * (array fields as `Schema.Array(item)`) with every synchronous refinement
 * applied as a struct-level check. Ready for {@link module:effect-forms/Form}.
 * Its decoding services are the field schemas' own; the `refineEffect`
 * refinements' services are not part of it (see {@link runAsyncRefinements}).
 */
export function buildSchema<F extends Schema.Struct.Fields, RefineR>(
  self: FormBuilder<F, RefineR>,
): Schema.Struct<F> {
  // Checks leave `Type` and `Encoded` unchanged.
  return Array.reduce(self.refinements, Schema.Struct(self.structFields), (refined, refinement) =>
    Predicate.isTagged(refinement, "sync")
      ? refined.check(Schema.makeFilter(refinement.run, refinement.annotations))
      : refined,
  );
}

/** The asynchronous refinements carried on a builder, as bare predicates. */
export function asyncRefinements<F extends Schema.Struct.Fields, RefineR>(
  self: FormBuilder<F, RefineR>,
): ReadonlyArray<(values: Values<F>) => Effect.Effect<Schema.FilterOutput, never, RefineR>> {
  return Array.flatMap(self.refinements, (refinement) =>
    Predicate.isTagged(refinement, "async") ? [refinement.run] : [],
  );
}

/**
 * Normalise a filter predicate's `Schema.FilterOutput` into a flat list of
 * {@link FormIssue}s (empty on success).
 *
 * @deprecated Use `Issues.filterOutputToFormIssues`; this re-export remains
 * only for callers that imported it from `FormBuilder`.
 */
export const filterOutputToFormIssues: typeof Issues.filterOutputToFormIssues =
  issuesFromFilterOutput;

/**
 * Run every asynchronous refinement on `self` against `values` and collect
 * their failures as {@link FormIssue}s (empty when all pass). Runs them
 * concurrently; their services propagate on the `RefineR` channel.
 */
export function runAsyncRefinements<F extends Schema.Struct.Fields, RefineR>(
  self: FormBuilder<F, RefineR>,
  values: Values<F>,
): Effect.Effect<ReadonlyArray<FormIssue>, never, RefineR> {
  return Array.match(asyncRefinements(self), {
    onEmpty: (): Effect.Effect<ReadonlyArray<FormIssue>, never, RefineR> => Effect.succeed([]),
    onNonEmpty: (refinements) =>
      Effect.forEach(refinements, (fn) => fn(values), { concurrency: "unbounded" }).pipe(
        Effect.map((outputs) => Array.flatMap(outputs, issuesFromFilterOutput)),
        Effect.withSpan("effect-forms/FormBuilder.runAsyncRefinements"),
      ),
  });
}
