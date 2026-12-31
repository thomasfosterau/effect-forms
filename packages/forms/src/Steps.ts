/**
 * Multi-step forms: which step a field belongs to, and validating one step at
 * a time. The steps are a builder's ({@link FormBuilder.steps}); a step has
 * the fields it names, and the last one also has every field no step names.
 * A refinement that names its fields runs in the step that completes them;
 * any other runs in the last.
 *
 * `Form.fromBuilder` uses this on the server and {@link
 * module:effect-forms/Controller} in the browser.
 *
 * @module effect-forms/Steps
 */

import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";
import type * as SchemaIssue from "effect/SchemaIssue";
import * as SchemaParser from "effect/SchemaParser";
import * as Struct from "effect/Struct";
import { flattenErrors, type FormErrors } from "./Errors.ts";
import type { AnyValues, Encoded, FormBuilder, Step } from "./FormBuilder.ts";
import {
  filterOutputToFormIssues,
  type FormIssue,
  type FormPath,
  type LeafFormatter,
  schemaIssuesToFormIssues,
} from "./Issues.ts";
import type { FormBodyRecord } from "./FormData.ts";
import type * as Path from "./Path.ts";

export type { Step } from "./FormBuilder.ts";

/** The hidden field a multi-step form posts its current step in. */
export const fieldName = "__step";

/** A form's steps, in order; empty for a form shown whole. */
export type StepList = ReadonlyArray<Step>;

const indexOf = (steps: StepList, id: string): Option.Option<number> =>
  Array.findFirstIndex(steps, (step) => step.id === id);

const idAt = (steps: StepList, index: number): Option.Option<string> =>
  Option.map(Array.get(steps, index), (step) => step.id);

/** The first step's id, or `None` for a form shown whole. */
export const first = (steps: StepList): Option.Option<string> => idAt(steps, 0);

/** The id of the step after `id`, or `None` for the last. */
export const after = (steps: StepList, id: string): Option.Option<string> =>
  Option.flatMap(indexOf(steps, id), (index) => idAt(steps, index + 1));

/** The id of the step before `id`, or `None` for the first. */
export const before = (steps: StepList, id: string): Option.Option<string> =>
  Option.flatMap(indexOf(steps, id), (index) => idAt(steps, index - 1));

/** Whether `id` is the last step, whose submission completes the form. */
export const isLast = (steps: StepList, id: string): boolean =>
  Option.exists(Array.last(steps), (step) => step.id === id);

/** `id`, if it names one of `steps`: a posted or restored step may not. */
export const known = (steps: StepList, id: Option.Option<string>): Option.Option<string> =>
  Option.filter(id, (candidate) => Option.isSome(indexOf(steps, candidate)));

/** The steps up to and including `id`: the ones the user has reached. */
export const upTo = (steps: StepList, id: string): ReadonlyArray<string> =>
  Option.match(indexOf(steps, id), {
    onNone: () => [],
    onSome: (index) => Array.map(Array.take(steps, index + 1), (step) => step.id),
  });

/**
 * The id of the step the field at `path` belongs to. `None` for the form as a
 * whole (the empty path), and in a form without steps.
 *
 * @example
 * ```ts
 * import { Steps } from "@thomasfosterau/effect-forms"
 * import * as Option from "effect/Option"
 *
 * const steps = [
 *   { id: "account", fields: ["email"] },
 *   { id: "profile", fields: ["name"] },
 * ]
 * console.log(Option.getOrNull(Steps.ofPath(steps, ["email"]))) // "account"
 * console.log(Option.getOrNull(Steps.ofPath(steps, ["newsletter"]))) // "profile": no step names it
 * ```
 */
export const ofPath = (steps: StepList, path: FormPath): Option.Option<string> =>
  Option.flatMap(Array.head(path), (field) =>
    Array.findFirst(steps, (step) => Array.contains(step.fields, String(field))).pipe(
      Option.orElse(() => Array.last(steps)),
      Option.map((step) => step.id),
    ),
  );

/** The first step with an error on one of its fields: where to send the user back to. */
export const withErrors = (steps: StepList, errors: FormErrors): Option.Option<string> => {
  const failing = Array.getSomes(
    Array.map(flattenErrors(errors), (issue) => ofPath(steps, issue.path)),
  );
  return Option.map(
    Array.findFirst(steps, (step) => Array.contains(failing, step.id)),
    (step) => step.id,
  );
};

/** The struct of `fields` named by `keys`; it needs no service that a struct of them all wouldn't. */
function structOf<F extends Schema.Struct.Fields>(
  fields: F,
  keys: ReadonlyArray<string>,
): Schema.Codec<AnyValues, unknown, Schema.Struct<F>["DecodingServices"], unknown>;
function structOf(
  fields: Schema.Struct.Fields,
  keys: ReadonlyArray<string>,
): Schema.Codec<AnyValues, unknown, unknown, unknown> {
  return Schema.Struct(Struct.pick(fields, keys));
}

/** Whether `refinement` runs in step `id`: it completes the fields it names, or it is the last. */
const runsIn = (
  steps: StepList,
  id: string,
  refinement: { readonly fields: ReadonlyArray<string>; readonly isScoped: boolean },
): boolean => {
  if (!refinement.isScoped) return isLast(steps, id);
  const holding = Array.getSomes(Array.map(refinement.fields, (field) => ofPath(steps, [field])));
  return Option.exists(
    Array.findLast(steps, (step) => Array.contains(holding, step.id)),
    (step) => step.id === id,
  );
};

/** The encoded data of a form, or a posted object of it. */
type StepData<F extends Schema.Struct.Fields> = Path.FormValue | FormBodyRecord | Encoded<F>;

/** The values of the fields named by `keys`, decoded from `data`, or `None` if any is invalid. */
const valuesOf = <F extends Schema.Struct.Fields>(
  fields: F,
  keys: ReadonlyArray<string>,
  data: StepData<F>,
): Effect.Effect<Option.Option<AnyValues>, never, Schema.Struct<F>["DecodingServices"]> =>
  Effect.option(SchemaParser.decodeUnknownEffect(structOf(fields, keys))(data));

/**
 * What is wrong with step `id` of `builder` in the encoded `data`, by its
 * fields' schemas and its synchronous refinements. The other steps' fields may
 * be missing or invalid; a refinement runs once every field it reads is valid.
 */
export const fieldIssues = Effect.fnUntraced(function* <F extends Schema.Struct.Fields, RefineR>(
  builder: FormBuilder<F, RefineR>,
  id: string,
  data: StepData<F>,
  format?: LeafFormatter,
) {
  const { structFields, stepList } = builder;
  const own = Array.filter(Record.keys(structFields), (field) =>
    Option.contains(ofPath(stepList, [field]), id),
  );
  const issuesOf = <A, S>(decoded: Effect.Effect<A, SchemaIssue.Issue, S>) =>
    Effect.match(decoded, {
      onSuccess: (): ReadonlyArray<FormIssue> => [],
      onFailure: (issue) => schemaIssuesToFormIssues(issue, format),
    });
  const invalid = yield* issuesOf(
    SchemaParser.decodeUnknownEffect(structOf(structFields, own), { errors: "all" })(data),
  );
  const refined = yield* Effect.forEach(
    builder.refinements,
    (refinement) =>
      Effect.gen(function* () {
        if (!Predicate.isTagged(refinement, "sync") || !runsIn(stepList, id, refinement)) return [];
        const values = yield* valuesOf(structFields, refinement.fields, data);
        if (Option.isNone(values)) return [];
        // As the check it is in the whole form's schema, so its annotations word it alike.
        const check = Schema.declare(Predicate.isObject).check(
          Schema.makeFilter(refinement.run, refinement.annotations),
        );
        return yield* issuesOf(SchemaParser.decodeEffect(check)(values.value));
      }),
    { concurrency: 1 },
  );

  return [...invalid, ...Array.flatten(refined)];
});

/** What the `refineEffect` refinements of step `id` find wrong, each run once every field it reads is valid. */
export const refinementIssues = <F extends Schema.Struct.Fields, RefineR>(
  builder: FormBuilder<F, RefineR>,
  id: string,
  data: StepData<F>,
): Effect.Effect<ReadonlyArray<FormIssue>, never, Schema.Struct<F>["DecodingServices"] | RefineR> =>
  Effect.forEach(
    builder.refinements,
    (refinement) =>
      Effect.gen(function* () {
        if (!Predicate.isTagged(refinement, "async") || !runsIn(builder.stepList, id, refinement))
          return [];
        const values = yield* valuesOf(builder.structFields, refinement.fields, data);

        if (Option.isNone(values)) return [];
        return filterOutputToFormIssues(yield* refinement.run(values.value));
      }),
    { concurrency: "unbounded" },
  ).pipe(Effect.map(Array.flatten), Effect.withSpan("effect-forms/Steps.refinementIssues"));
