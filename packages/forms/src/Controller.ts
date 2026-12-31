/**
 * A headless form: everything a reactive form store tracks and decides, with
 * no framework in it. {@link make} holds a {@link ControllerState} in a
 * `SubscriptionRef`; {@link FieldEvent}s (an edit, a blur, a reset, …) move it,
 * and async validators and debounced work run as fibers in the controller's
 * scope, a new run interrupting the previous one for the same key.
 *
 * A framework binding projects `state` into its own reactivity. One that owns
 * the live data itself (inputs bound straight to a reactive object) reports it
 * with {@link observe} / {@link adopt} instead of editing through the
 * controller.
 *
 * @module effect-forms/Controller
 */

import * as Array from "effect/Array";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Ref from "effect/Ref";
import * as SchemaParser from "effect/SchemaParser";
import type * as Scope from "effect/Scope";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as Errors from "./Errors.ts";
import type { Focus, HasPath } from "./Focus.ts";
import * as FormBuilder from "./FormBuilder.ts";
import * as FormBody from "./FormData.ts";
import type { FormIssue, FormPath, LeafFormatter } from "./Issues.ts";
import * as Mode from "./Mode.ts";
import * as Path from "./Path.ts";
import { keepFiles } from "./FileField.ts";
import type { FormActionResult } from "./Result.ts";
import type { FormState } from "./State.ts";
import * as Steps from "./Steps.ts";
import {
  computeDataApplication,
  type FormUpdate,
  resultToUpdate,
  type SubmissionFailed,
} from "./Submission.ts";
import { computeTainted, deepEqual, isAnyTainted, taintedLeafPaths } from "./Tainted.ts";
import {
  type BoundFieldValidators,
  type FieldTrigger,
  type ServiceFreeSchema,
  validateValueSync,
} from "./Validate.ts";

/** What an input itself finds wrong with the text in it: see {@link reportInput}. */
export interface InputIssue {
  readonly message: string;
  /**
   * Whether the input withholds the text (`12e` in a number input), so that
   * the form's data has a blank instead. The message then replaces what the
   * validators say of the blank; otherwise it shows only where they are
   * satisfied.
   */
  readonly isUnreadable: boolean;
}

/** What a field's own validators say of one value. */
export interface FieldFindings {
  /** The value they judged; the messages say nothing of any other. */
  readonly value: Path.FormValue;
  /** The messages of each validator that has run on it, keyed by the name it is registered under. */
  readonly messages: Readonly<Record<string, ReadonlyArray<string>>>;
}

/** Whether a field has been judged as it now stands. */
export interface Verdict {
  readonly path: FormPath;
  /** Whether it covers every field beneath `path` too (an edit, a whole-form validation), or `path` alone. */
  readonly isDeep: boolean;
  readonly isJudged: boolean;
}

/**
 * Where a field's validation stands: nothing has judged its current value,
 * its async validators are running, or its messages say it is valid or not.
 * The names are those of `effect/ui`'s `Validation`.
 */
export type FieldStatus = "NotValidated" | "Validating" | "Valid" | "Invalid";

/** Everything a form tracks between renders. Plain and immutable: each change is a new value. */
export interface ControllerState<A, Message = unknown> {
  /** The form's current data. */
  readonly data: A;
  /** The data whose changes have been handled; {@link observe} diffs against it. */
  readonly settled: A;
  /** The baseline a field is tainted against: the seed, or what the last successful submit saved. */
  readonly initial: A;
  /** The data the last submission sent. */
  readonly lastSubmitted: Option.Option<A>;
  /** The client and server error trees, kept apart. */
  readonly errors: Errors.SourcedErrors;
  /** Blurred flags, keyed by `Path.toString`. */
  readonly touched: Readonly<Record<string, boolean>>;
  /** Fields an edit ever changed away from the baseline, keyed by `Path.toString`; only a reset clears them. */
  readonly dirtied: Readonly<Record<string, boolean>>;
  /**
   * The async validator runs in flight, as run numbers keyed by {@link
   * validatorKey}, or `""` for the whole-form refinements.
   */
  readonly validating: Readonly<Record<string, number>>;
  /** What the inputs themselves find wrong, keyed by `Path.toString`: see {@link reportInput}. */
  readonly inputIssues: Readonly<Record<string, InputIssue>>;
  /**
   * What the fields' own validators say, keyed by `Path.toString`. It is part
   * of the client errors already; kept apart too, so that validating the whole
   * form replaces only what the schema says.
   */
  readonly fieldFindings: Readonly<Record<string, FieldFindings>>;
  /** Where the last refinements run reported issues, so the next can clear exactly those. */
  readonly refinementPaths: ReadonlyArray<FormPath>;
  /**
   * Which fields' messages are up to date, as of the last validation or
   * submission, or the last edit since: the latest verdict covering a path
   * applies. Read it with {@link fieldStatus}.
   */
  readonly verdicts: ReadonlyArray<Verdict>;
  /** Whether anything has judged the data yet (a pristine form isn't presumed invalid). */
  readonly hasValidated: boolean;
  /** Whether the last validation or submission found no errors. */
  readonly isValid: boolean;
  /** Whether the state came from a submission, one stopped by {@link refuse} included. */
  readonly isPosted: boolean;
  /** The status message, if any. */
  readonly message: Option.Option<Message>;
  /** The step on show, or `None` for a form without steps. */
  readonly step: Option.Option<string>;
  /** Whether a submission is in flight. */
  readonly submitting: boolean;
  /** Whether the submission in flight has passed {@link ControllerOptions.delay}. */
  readonly delayed: boolean;
  /** How many submissions have been attempted. */
  readonly submissionAttempts: number;
  /** How the last completed submission ended. */
  readonly lastSubmitOutcome: Option.Option<"success" | "failure">;
}

/**
 * A builder's `refineEffect` refinements as a whole-form client-side
 * validator: decode the form data, run the refinements on the decoded values,
 * and answer their issues (none while the data doesn't decode).
 */
export type FormRefinements<R> = (
  data: Path.FormValue,
) => Effect.Effect<ReadonlyArray<FormIssue>, never, R>;

/**
 * The {@link FormRefinements} of `builder`, or `None` when it has no
 * `refineEffect` refinements. The refinements are typed against the builder's
 * *decoded* values, and the server (`Form.fromBuilder`) runs them on decoded
 * data, so the form data is decoded first; data that doesn't decode runs no
 * refinements, exactly as on the server.
 */
export function refinementsOf<F extends { readonly [key: string]: ServiceFreeSchema }, RefineR>(
  builder: FormBuilder.FormBuilder<F, RefineR>,
): Option.Option<FormRefinements<RefineR>> {
  if (Array.isReadonlyArrayEmpty(FormBuilder.asyncRefinements(builder))) return Option.none();
  const schema = FormBuilder.buildSchema(builder);
  const decode = SchemaParser.decodeUnknownEffect(schema, { errors: "all" });
  return Option.some((data) =>
    decode(FormBody.readInputs(data, schema)).pipe(
      Effect.matchEffect({
        onFailure: (): Effect.Effect<ReadonlyArray<FormIssue>, never, RefineR> =>
          Effect.succeed([]),
        onSuccess: (values) => FormBuilder.runAsyncRefinements(builder, values),
      }),
    ),
  );
}

/** How a form with steps is validated in the browser: see {@link stepsOf}. */
export interface StepValidation<R = never> {
  /** The steps, in order. */
  readonly steps: Steps.StepList;
  /** What a step's schemas and synchronous refinements find wrong. */
  readonly fieldIssues: (
    step: string,
    data: Path.FormValue,
    format?: LeafFormatter,
  ) => Effect.Effect<ReadonlyArray<FormIssue>>;
  /** What its `refineEffect` refinements do, in a form with any. */
  readonly refinementIssues?: (
    step: string,
    data: Path.FormValue,
  ) => Effect.Effect<ReadonlyArray<FormIssue>, never, R>;
}

/** The {@link StepValidation} of `builder`, or `None` when it has no steps. */
export function stepsOf<F extends { readonly [key: string]: ServiceFreeSchema }, RefineR>(
  builder: FormBuilder.FormBuilder<F, RefineR>,
): Option.Option<StepValidation<RefineR>> {
  if (Array.isReadonlyArrayEmpty(builder.stepList)) return Option.none();
  const schema = FormBuilder.buildSchema(builder);
  const validation: StepValidation<RefineR> = {
    steps: builder.stepList,
    fieldIssues: (step, data, format) =>
      Steps.fieldIssues(builder, step, FormBody.readInputs(data, schema), format),
  };
  return Option.some(
    Array.isReadonlyArrayEmpty(FormBuilder.asyncRefinements(builder))
      ? validation
      : {
          ...validation,
          refinementIssues: (step, data) =>
            Steps.refinementIssues(builder, step, FormBody.readInputs(data, schema)),
        },
  );
}

/** What an {@link Edited} event did to the data. */
export interface Applied<A> {
  /** The data after the edit. */
  readonly data: A;
  /** Where the edited array's items moved, so per-item flags and errors follow them. */
  readonly indices: Option.Option<Path.IndexMap>;
  /** The paths to treat as changed: their server errors clear and their validators run. */
  readonly changed: ReadonlyArray<FormPath>;
}

/** A write through the controller, built by {@link set}, {@link append}, {@link removeItem} and the like. */
export interface Edited<A> {
  readonly _tag: "Edited";
  /** The written field's path. */
  readonly path: FormPath;
  /** The edit's effect on the data, or `None` when it doesn't apply (an index out of range). */
  readonly apply: (data: A) => Option.Option<Applied<A>>;
}

/** The binding's live data changed: see {@link observe}. */
export interface Observed<A> {
  readonly _tag: "Observed";
  readonly data: A;
}

/** The binding's live data, before an event that reads it: see {@link adopt}. */
export interface Adopted<A> {
  readonly _tag: "Adopted";
  readonly data: A;
}

/** A field lost focus: see {@link blur}. */
export interface Blurred {
  readonly _tag: "Blurred";
  readonly path: FormPath;
  /** Runs after the field's own validators and before any whole-form validation. */
  readonly listener: Effect.Effect<void>;
}

/** An input judged its own text: see {@link reportInput}. */
export interface InputReported {
  readonly _tag: "InputReported";
  readonly path: FormPath;
  readonly issue: Option.Option<InputIssue>;
}

/** A submission was stopped before it was sent: see {@link refuse}. */
export interface Refused {
  readonly _tag: "Refused";
}

/** A field's touched flag was set: see {@link touch}. */
export interface Touched {
  readonly _tag: "Touched";
  readonly path: FormPath;
  readonly touched: boolean;
}

/** Validate the whole form: see {@link validate}. */
export interface Validated {
  readonly _tag: "Validated";
}

/** Return to the step before: see {@link back}. */
export interface SteppedBack {
  readonly _tag: "SteppedBack";
}

/** Return to the baseline: see {@link reset}. */
export interface Reset<A> {
  readonly _tag: "Reset";
  readonly values: Option.Option<A>;
}

/** Return to the last submitted data: see {@link revert}. */
export interface Reverted {
  readonly _tag: "Reverted";
}

/** Take over a whole form state: see {@link hydrate}. */
export interface Hydrated<A, Message> {
  readonly _tag: "Hydrated";
  readonly state: FormState<A, Message>;
}

/** Stop everything running or pending: see {@link cancel}. */
export interface Cancelled {
  readonly _tag: "Cancelled";
}

/** What can happen to a form, short of a submission ({@link FormController.submit}). */
export type FieldEvent<A, Message = unknown> =
  | Edited<A>
  | Observed<A>
  | Adopted<A>
  | Blurred
  | Touched
  | Validated
  | Refused
  | SteppedBack
  | InputReported
  | Reset<A>
  | Reverted
  | Hydrated<A, Message>
  | Cancelled;

const edited = <A>(focus: HasPath, apply: (data: A) => Option.Option<Applied<A>>): Edited<A> => ({
  _tag: "Edited",
  path: focus.path,
  apply,
});

/** Write `value` at `focus`; where it finds nothing the data is unchanged. */
export const set = <A, V>(focus: Focus<A, V>, value: NoInfer<V>): Edited<A> =>
  edited(focus, (data) =>
    Option.some({
      data: focus.replace(value, data),
      indices: Option.none(),
      changed: [focus.path],
    }),
  );

/** Whether `index` is a valid position in an array of `length`. */
const inRange = (index: number, length: number): boolean => index >= 0 && index < length;

/** An edit of the array at `focus`: its next items and where the old ones went, or `None` to do nothing. */
const editedArray = <A, E>(
  focus: Focus<A, ReadonlyArray<E>>,
  edit: (items: ReadonlyArray<E>) => Option.Option<{
    readonly items: ReadonlyArray<E>;
    readonly indices: Option.Option<Path.IndexMap>;
  }>,
): Edited<A> =>
  edited(focus, (data) =>
    Option.map(
      edit(Option.getOrElse(focus.getOption(data), (): ReadonlyArray<E> => [])),
      ({ items, indices }) => ({
        data: focus.modify(() => items)(data),
        indices,
        changed: [focus.path],
      }),
    ),
  );

/** Append `value` to the array at `focus`. */
export const append = <A, E>(focus: Focus<A, ReadonlyArray<E>>, value: NoInfer<E>): Edited<A> =>
  editedArray(focus, (items) => Option.some({ items: [...items, value], indices: Option.none() }));

/**
 * Insert `value` into the array at `focus` at `index` (clamped to its bounds;
 * a non-finite `index` inserts at the end), shifting later items up by one.
 */
export const insertItem = <A, E>(
  focus: Focus<A, ReadonlyArray<E>>,
  index: number,
  value: NoInfer<E>,
): Edited<A> =>
  editedArray(focus, (items) => {
    const position = Math.max(
      0,
      Math.min(Number.isFinite(index) ? index : items.length, items.length),
    );
    return Option.some({
      items: [...items.slice(0, position), value, ...items.slice(position)],
      indices: Option.some(Path.insertAt(position)),
    });
  });

/**
 * Replace the item at `index` in the array at `focus`. That item's flags and
 * errors are dropped; the fields it changes count as changed themselves.
 */
export const replaceItem = <A extends Path.FormValue, E>(
  focus: Focus<A, ReadonlyArray<E>>,
  index: number,
  value: NoInfer<E>,
): Edited<A> => {
  const base = editedArray(focus, (items) =>
    inRange(index, items.length)
      ? Option.some({
          items: items.map((item, position) => (position === index ? value : item)),
          indices: Option.some(Path.replaceAt(index)),
        })
      : Option.none(),
  );
  return {
    ...base,
    apply: (data) =>
      Option.map(base.apply(data), (applied) => ({
        ...applied,
        changed: [focus.path, ...taintedLeafPaths(computeTainted(data, applied.data))],
      })),
  };
};

/** Remove every item from the array at `focus`. */
export const clearItems = <A, E>(focus: Focus<A, ReadonlyArray<E>>): Edited<A> =>
  editedArray(focus, () => Option.some({ items: [], indices: Option.some(Path.clearAll) }));

/** Remove the item at `index` from the array at `focus`, shifting later items down by one. */
export const removeItem = <A, E>(focus: Focus<A, ReadonlyArray<E>>, index: number): Edited<A> =>
  editedArray(focus, (items) =>
    inRange(index, items.length)
      ? Option.some({
          items: items.filter((_, position) => position !== index),
          indices: Option.some(Path.removeAt(index)),
        })
      : Option.none(),
  );

/** Swap two items in the array at `focus`. */
export const swap = <A, E>(
  focus: Focus<A, ReadonlyArray<E>>,
  indexA: number,
  indexB: number,
): Edited<A> =>
  editedArray(focus, (items) => {
    if (!inRange(indexA, items.length) || !inRange(indexB, items.length) || indexA === indexB) {
      return Option.none();
    }
    const first = Array.getUnsafe(items, indexA);
    const second = Array.getUnsafe(items, indexB);
    return Option.some({
      items: items.map((item, index) =>
        index === indexA ? second : index === indexB ? first : item,
      ),
      indices: Option.some(Path.swapAt(indexA, indexB)),
    });
  });

/** Move the item at `from` to `to` within the array at `focus`. */
export const move = <A, E>(
  focus: Focus<A, ReadonlyArray<E>>,
  from: number,
  to: number,
): Edited<A> =>
  editedArray(focus, (items) => {
    if (!inRange(from, items.length) || !inRange(to, items.length) || from === to) {
      return Option.none();
    }
    const rest = items.filter((_, index) => index !== from);
    return Option.some({
      items: [...rest.slice(0, to), Array.getUnsafe(items, from), ...rest.slice(to)],
      indices: Option.some(Path.moveAt(from, to)),
    });
  });

/**
 * Report the live data of a binding that owns it. Every leaf that differs from
 * the last handled data counts as changed; when none does, nothing happens.
 */
export const observe = <A>(data: A): Observed<A> => ({ _tag: "Observed", data });

/**
 * Hand over the live data of a binding that owns it without handling its
 * changes yet, so an event that reads the data (a blur, a validation, a
 * submission) sees it. A later {@link observe} still finds the changes.
 */
export const adopt = <A>(data: A): Adopted<A> => ({ _tag: "Adopted", data });

/**
 * The field at `focus` lost focus: mark it touched, run its blur validators,
 * then `listener`, then in `onBlur` mode validate the whole form.
 */
export const blur = (focus: HasPath, listener: Effect.Effect<void> = Effect.void): Blurred => ({
  _tag: "Blurred",
  path: focus.path,
  listener,
});

/** Set the touched flag of the field at `focus`. */
export const touch = (focus: HasPath, touched = true): Touched => ({
  _tag: "Touched",
  path: focus.path,
  touched,
});

/** Validate the whole form against its schema now, then start its refinements. */
export const validate: Validated = { _tag: "Validated" };

/**
 * Stop a submission before it is sent because the form is invalid: the form
 * counts as posted, so every error shows and fixing a field revalidates it.
 */
export const refuse: Refused = { _tag: "Refused" };

/** Show the step before, keeping the data and its errors; nothing at the first. */
export const back: SteppedBack = { _tag: "SteppedBack" };

/** Return the form to its baseline, or to `values` as the new baseline, interrupting its validators. */
export const reset = <A>(values: Option.Option<A> = Option.none()): Reset<A> => ({
  _tag: "Reset",
  values,
});

/** Return the data to what the last submission sent (nothing before the first). */
export const revert: Reverted = { _tag: "Reverted" };

/** Take over `state` as if the server had just answered it: its errors become the server errors. */
export const hydrate = <A, Message>(state: FormState<A, Message>): Hydrated<A, Message> => ({
  _tag: "Hydrated",
  state,
});

/** Interrupt every validator and all debounced work. The controller stays usable. */
export const cancel: Cancelled = { _tag: "Cancelled" };

/** The {@link ControllerState.validating} key of a field's async validator for `trigger`. */
export const validatorKey = (path: FormPath, trigger: FieldTrigger): string =>
  `${Path.toString(path)}:${trigger}`;

/**
 * Record what the input at `path` finds wrong with the text in it, or that it
 * no longer does. The issue counts as one of the field's client errors until
 * then, whatever its validators say meanwhile.
 */
export const reportInput = (path: FormPath, issue: Option.Option<InputIssue>): InputReported => ({
  _tag: "InputReported",
  path,
  issue,
});

/** Whether an async validator of the field at `path` is running. */
export const isValidatingAt = (
  validating: Readonly<Record<string, number>>,
  path: FormPath,
): boolean =>
  Record.has(validating, validatorKey(path, "change")) ||
  Record.has(validating, validatorKey(path, "blur"));

/** Whether the field at `path`, or anything beneath it, differs from the baseline. */
export const isTaintedAt = <A extends Path.FormValue, Message>(
  state: ControllerState<A, Message>,
  path: FormPath,
): boolean => !deepEqual(Path.getAt(state.initial, path), Path.getAt(state.data, path));

/**
 * Whether a field's errors should be displayed yet: always once posted; in
 * `onChange` mode once it is tainted; in `onBlur` mode once it is touched.
 */
export const shouldShowError = (
  mode: Mode.ParsedMode,
  field: {
    readonly isPosted: boolean;
    readonly isTainted: () => boolean;
    readonly isTouched: () => boolean;
  },
): boolean => {
  if (field.isPosted) return true;
  if (mode.validation === "onChange") return field.isTainted();
  return mode.validation === "onBlur" && field.isTouched();
};

/** Options for {@link make}. */
export interface ControllerOptions<A, R = never> {
  /** The schema whole-form validation runs. Without one, only validators and refinements do. */
  readonly schema?: ServiceFreeSchema;
  /** When the form validates and auto-submits. Defaults to `onSubmit`. */
  readonly mode?: Mode.FormMode;
  /** Per-field validators; {@link FormController.setFieldValidators} adds one later. */
  readonly validators?: ReadonlyArray<BoundFieldValidators<A, R>>;
  /** A whole-form async validator: see {@link refinementsOf}. */
  readonly refinements?: FormRefinements<R>;
  /**
   * The form's steps: see {@link stepsOf}. They replace `schema` and
   * `refinements` as what validates the form, which then covers the steps up to
   * the one on show: what a later step lacks is no error yet.
   */
  readonly steps?: StepValidation<R>;
  /** Overrides how schema issues are worded. */
  readonly validationFormat?: LeafFormatter;
  /** Return to the baseline after a successful submission. */
  readonly resetForm?: boolean;
  /** How long a submission runs before {@link ControllerState.delayed} turns on. Defaults to 500 ms. */
  readonly delay?: Duration.Input;
  /** Start a submission, in an `autoSubmit` mode, once a changed form validates. */
  readonly onAutoSubmit?: Effect.Effect<void>;
}

/** What {@link FormController.submit} reports as it goes. A failing hook fails the submission. */
export interface SubmitHooks<A, Message> {
  /** The result arrived. */
  readonly onResult?: (
    result: FormActionResult<A, Message>,
  ) => Effect.Effect<void, SubmissionFailed>;
  /** The result's update is about to be applied. */
  readonly onUpdate?: (
    update: FormUpdate<A, Message>,
    result: FormActionResult<A, Message>,
  ) => Effect.Effect<void, SubmissionFailed>;
  /** The update was applied to the state. */
  readonly onUpdated?: Effect.Effect<void, SubmissionFailed>;
  /** The result redirects. */
  readonly onRedirect?: (location: string) => Effect.Effect<void, SubmissionFailed>;
  /** The submission failed, or its result is an error. */
  readonly onError?: (message: string) => Effect.Effect<void>;
}

/** A headless form, built by {@link make}. */
export interface FormController<A, Message = unknown, R = never> {
  /** The form's state: read it, or subscribe to its changes. */
  readonly state: SubscriptionRef.SubscriptionRef<ControllerState<A, Message>>;
  /** Handle one event. Synchronous, except for the fibers it starts. */
  readonly dispatch: (event: FieldEvent<A, Message>) => Effect.Effect<void>;
  /** The messages on the field at `focus`, once the mode allows displaying them. */
  readonly visibleErrorsAt: (focus: HasPath) => Effect.Effect<ReadonlyArray<string>>;
  /** Register (or replace) one field's validators, for a field that didn't exist at first. */
  readonly setFieldValidators: (validators: BoundFieldValidators<A, R>) => Effect.Effect<void>;
  /**
   * Send the current data with `send` and apply its result. A failure is
   * reported through `onError` and the state, never raised.
   */
  readonly submit: <SendR = never>(
    send: Effect.Effect<FormActionResult<A, Message>, SubmissionFailed, SendR>,
    hooks?: SubmitHooks<A, Message>,
  ) => Effect.Effect<void, never, SendR>;
  /**
   * Validate the step on show, its `refineEffect` refinements included, and go
   * to the next if it passes. Answers whether it passed: at the last step, or in
   * a form without steps, it goes nowhere. A step that fails counts as posted, so
   * its errors show.
   */
  readonly next: Effect.Effect<boolean>;
  /** Run `effect` after `delay` in the controller's scope, replacing any run still pending under `key`. */
  readonly schedule: (
    key: string,
    delay: Duration.Input,
    effect: Effect.Effect<void>,
  ) => Effect.Effect<void>;
}

/** The {@link ControllerState.verdicts} of a form judged as a whole. */
const wholeForm: ReadonlyArray<Verdict> = [{ path: [], isDeep: true, isJudged: true }];

/** `messages`, the validators' for the field at `path`, with its input's own issue taken into account. */
const withInputIssue = (
  inputIssues: Readonly<Record<string, InputIssue>>,
  path: FormPath,
  messages: ReadonlyArray<string>,
): ReadonlyArray<string> =>
  Option.match(Record.get(inputIssues, Path.toString(path)), {
    onNone: () => messages,
    onSome: ({ message, isUnreadable }) =>
      isUnreadable || Array.isReadonlyArrayEmpty(messages) ? [message] : messages,
  });

/** The validators' `errors` for the whole form, with every input's own issue taken into account. */
const withInputIssues = (
  errors: Errors.FormErrors,
  inputIssues: Readonly<Record<string, InputIssue>>,
): Errors.FormErrors =>
  Array.reduce(Record.keys(inputIssues), errors, (tree, key) => {
    const path = Path.fromString(key);
    const messages = Option.getOrElse(Errors.getError(tree, path), () => []);
    return Errors.replaceAt(tree, path, withInputIssue(inputIssues, path, messages));
  });

/** What the own validators of the field at `path` say of the value it now has. */
const ownMessages = <A extends Path.FormValue, Message>(
  state: ControllerState<A, Message>,
  path: FormPath,
): ReadonlyArray<string> =>
  Record.get(state.fieldFindings, Path.toString(path)).pipe(
    Option.filter(({ value }) => deepEqual(value, Path.getAt(state.data, path))),
    Option.match({
      onNone: () => [],
      onSome: ({ messages }) => Array.flatten(Record.values(messages)),
    }),
  );

/** The client error tree where the schema finds `errors`: the fields' own validators' messages join them. */
const clientErrorsOf = <A extends Path.FormValue, Message>(
  state: ControllerState<A, Message>,
  errors: Errors.FormErrors,
): Errors.FormErrors =>
  withInputIssues(
    Array.reduce(Record.keys(state.fieldFindings), errors, (tree, key) => {
      const path = Path.fromString(key);
      const messages = Option.getOrElse(Errors.getError(tree, path), () => []);
      return Errors.replaceAt(tree, path, Array.dedupe([...messages, ...ownMessages(state, path)]));
    }),
    state.inputIssues,
  );

/** `state` with `messages` as what the validator `name` of the field at `path` says of its value. */
const withFinding = <A extends Path.FormValue, Message>(
  state: ControllerState<A, Message>,
  path: FormPath,
  name: string,
  messages: ReadonlyArray<string>,
): ControllerState<A, Message> => {
  const key = Path.toString(path);
  const value = Path.getAt(state.data, path);
  const others = Record.get(state.fieldFindings, key).pipe(
    Option.filter((found) => deepEqual(found.value, value)),
    Option.match({ onNone: () => ({}), onSome: (found) => found.messages }),
  );
  return {
    ...state,
    fieldFindings: {
      ...state.fieldFindings,
      [key]: { value, messages: { ...others, [name]: messages } },
    },
  };
};

/** Whether `verdict` says anything about the field at `path`. */
const covers = (verdict: Verdict, path: FormPath): boolean =>
  Path.isUnder(path, verdict.path) && (verdict.isDeep || path.length === verdict.path.length);

/** `state` with `verdict` its latest, dropping the earlier ones it supersedes. */
const withVerdict = <A, Message>(
  state: ControllerState<A, Message>,
  verdict: Verdict,
): ControllerState<A, Message> => ({
  ...state,
  verdicts: [
    ...Array.filter(
      state.verdicts,
      (last) => !covers(verdict, last.path) || (last.isDeep && !verdict.isDeep),
    ),
    verdict,
  ],
});

/** `state` with `messages` as all the client says of the field at `path`, which judges that field alone. */
const withFieldMessages = <A, Message>(
  state: ControllerState<A, Message>,
  path: FormPath,
  messages: ReadonlyArray<string>,
): ControllerState<A, Message> =>
  withVerdict(
    withClientMessages(
      state,
      path,
      withInputIssue(state.inputIssues, path, Array.dedupe(messages)),
    ),
    { path, isDeep: false, isJudged: true },
  );

/** {@link withFinding}, with the field's errors following: what else the client says of it stays. */
const withOwnMessages = <A extends Path.FormValue, Message>(
  state: ControllerState<A, Message>,
  path: FormPath,
  name: string,
  messages: ReadonlyArray<string>,
): ControllerState<A, Message> => {
  // What they said of an earlier value may still be on show, and goes too.
  const before = Option.match(Record.get(state.fieldFindings, Path.toString(path)), {
    onNone: () => [],
    onSome: ({ messages: last }) => Array.flatten(Record.values(last)),
  });
  const found = withFinding(state, path, name, messages);
  const input = Record.get(state.inputIssues, Path.toString(path));
  const rest = Array.filter(
    Option.getOrElse(Errors.getError(state.errors.client, path), () => []),
    (message) =>
      !Array.contains(before, message) &&
      !Option.exists(input, (issue) => issue.message === message),
  );
  return withFieldMessages(found, path, [...rest, ...ownMessages(found, path)]);
};

/** The {@link FieldStatus} of the field at `path`, by its own messages (shown or not). */
export const fieldStatus = (
  state: Pick<ControllerState<unknown>, "errors" | "validating" | "verdicts">,
  path: FormPath,
): FieldStatus => {
  if (isValidatingAt(state.validating, path)) return "Validating";
  const messages = Errors.getError(Errors.mergeSourced(state.errors), path);
  if (Option.exists(messages, Array.isReadonlyArrayNonEmpty)) return "Invalid";
  const verdict = Array.findLast(state.verdicts, (value) => covers(value, path));
  return Option.exists(verdict, (value) => value.isJudged) ? "Valid" : "NotValidated";
};

const initialState = <A, Message>(
  source: FormState<A, Message>,
  steps: Steps.StepList,
): ControllerState<A, Message> => ({
  step: Option.orElse(Steps.known(steps, Option.fromUndefinedOr(source.step)), () =>
    Option.orElse(Steps.withErrors(steps, source.errors), () => Steps.first(steps)),
  ),
  data: source.data,
  settled: source.data,
  initial: source.data,
  lastSubmitted: Option.none(),
  errors: { client: Errors.noErrors, server: source.errors },
  touched: {},
  dirtied: {},
  validating: {},
  inputIssues: {},
  fieldFindings: {},
  refinementPaths: [],
  verdicts: source.isPosted ? wholeForm : [],
  hasValidated: source.isPosted,
  isValid: source.isValid,
  isPosted: source.isPosted,
  message: Option.fromUndefinedOr(source.message),
  submitting: false,
  delayed: false,
  submissionAttempts: 0,
  lastSubmitOutcome: Option.none(),
});

/** `state` with `isValid` read back off its errors. */
const judged = <A, Message>(state: ControllerState<A, Message>): ControllerState<A, Message> => ({
  ...state,
  isValid: !Errors.hasErrors(state.errors.server) && !Errors.hasErrors(state.errors.client),
});

/** `state` with the client messages at `path` replaced. */
const withClientMessages = <A, Message>(
  state: ControllerState<A, Message>,
  path: FormPath,
  messages: ReadonlyArray<string>,
): ControllerState<A, Message> => ({
  ...state,
  errors: Errors.setSourceAt(state.errors, "client", path, messages),
});

/** The state after an {@link Applied} edit at `path`: the data, the dirty flag and any index remapping. */
const withApplied = <A extends Path.FormValue, Message>(
  state: ControllerState<A, Message>,
  path: FormPath,
  { data, indices }: Applied<A>,
): ControllerState<A, Message> => {
  const written = { ...state, data, settled: data };
  const key = Path.toString(path);
  const dirtied =
    state.dirtied[key] !== true && isTaintedAt(written, path)
      ? { ...state.dirtied, [key]: true }
      : state.dirtied;
  return Option.match(indices, {
    onNone: () => ({ ...written, dirtied }),
    onSome: (map) => ({
      ...written,
      dirtied: Path.remapKeyedRecord(dirtied, path, map),
      errors: {
        client: Errors.remapIndices(state.errors.client, path, map),
        server: Errors.remapIndices(state.errors.server, path, map),
      },
      touched: Path.remapKeyedRecord(state.touched, path, map),
      inputIssues: Path.remapKeyedRecord(state.inputIssues, path, map),
      fieldFindings: Path.remapKeyedRecord(state.fieldFindings, path, map),
    }),
  });
};

/** The state after a refinements run answered `issues`: the previous run's messages go, these come. */
const withRefinements = <A extends Path.FormValue, Message>(
  state: ControllerState<A, Message>,
  issues: ReadonlyArray<FormIssue>,
): ControllerState<A, Message> => {
  const cleared = Array.reduce(state.refinementPaths, state.errors.client, (client, path) =>
    Errors.replaceAt(client, path, ownMessages(state, path)),
  );
  return judged({
    ...state,
    errors: {
      ...state.errors,
      client: withInputIssues(
        Errors.mergeErrors(cleared, Errors.issuesToErrors(issues)),
        state.inputIssues,
      ),
    },
    refinementPaths: Array.map(issues, (issue) => issue.path),
  });
};

/** The state once run number `run` under `key` ends, unless a later run has taken the key. */
const withoutRun = <A, Message>(
  state: ControllerState<A, Message>,
  key: string,
  run: number,
): ControllerState<A, Message> =>
  state.validating[key] === run
    ? { ...state, validating: Record.remove(state.validating, key) }
    : state;

const afterReset = <A, Message>(
  state: ControllerState<A, Message>,
  values: Option.Option<A>,
  steps: Steps.StepList,
): ControllerState<A, Message> => {
  const data = Option.getOrElse(values, () => state.initial);
  return {
    ...state,
    step: Steps.first(steps),
    data,
    settled: data,
    initial: data,
    lastSubmitted: Option.none(),
    errors: Errors.emptySourced,
    touched: {},
    dirtied: {},
    validating: {},
    inputIssues: {},
    fieldFindings: {},
    refinementPaths: [],
    verdicts: [],
    hasValidated: false,
    isValid: false,
    isPosted: false,
    message: Option.none(),
    submissionAttempts: 0,
    lastSubmitOutcome: Option.none(),
  };
};

const afterHydrate = <A, Message>(
  state: ControllerState<A, Message>,
  from: FormState<A, Message>,
  steps: Steps.StepList,
): ControllerState<A, Message> => {
  const isRefused = from.isPosted && !from.isValid;
  const data = isRefused ? keepFiles(from.data, state.data) : from.data;
  return {
    ...state,
    step: Steps.known(steps, Option.fromUndefinedOr(from.step)).pipe(
      Option.orElse(() => Steps.withErrors(steps, from.errors)),
      Option.orElse(() => state.step),
    ),
    data,
    settled: data,
    errors: { client: Errors.noErrors, server: from.errors },
    inputIssues: {},
    fieldFindings: {},
    verdicts: from.isPosted ? wholeForm : [],
    hasValidated: from.isPosted,
    isValid: from.isValid,
    isPosted: from.isPosted,
    message: Option.fromUndefinedOr(from.message),
  };
};

/** What {@link afterStep} answers. */
interface StepJudgement<A, Message> {
  readonly state: ControllerState<A, Message>;
  readonly passed: boolean;
}

/**
 * The state once step `id` has been found to have `issues`, and whether it
 * passed. The other steps' errors stay; what the server said of this one stays
 * too, but doesn't hold the user back.
 */
const afterStep = <A extends Path.FormValue, Message>(
  state: ControllerState<A, Message>,
  issues: ReadonlyArray<FormIssue>,
  steps: Steps.StepList,
  id: string,
): StepJudgement<A, Message> => {
  const isHere = (path: FormPath): boolean => Option.contains(Steps.ofPath(steps, path), id);
  const passed =
    Array.isReadonlyArrayEmpty(issues) &&
    !Array.some(Record.keys(state.inputIssues), (key) => isHere(Path.fromString(key))) &&
    !Array.some(Record.keys(state.fieldFindings), (key) => {
      const path = Path.fromString(key);
      return isHere(path) && Array.isReadonlyArrayNonEmpty(ownMessages(state, path));
    });
  const elsewhere = Array.filter(
    Errors.flattenErrors(state.errors.client),
    ({ path }) => Array.isReadonlyArrayNonEmpty(path) && !isHere(path),
  );
  const client = clientErrorsOf(state, Errors.issuesToErrors([...elsewhere, ...issues]));
  const onward = passed ? Steps.after(steps, id) : Option.none();
  const errors = { ...state.errors, client };
  const verdictPaths: ReadonlyArray<FormPath> = Option.match(
    Array.findFirst(steps, (step) => step.id === id && !Steps.isLast(steps, id)),
    { onNone: () => [[]], onSome: ({ fields }) => Array.map(fields, (field) => [field]) },
  );
  return {
    passed,
    state: judged({
      ...Array.reduce(verdictPaths, state, (judging, path) =>
        withVerdict(judging, { path, isDeep: true, isJudged: true }),
      ),
      errors,
      hasValidated: true,
      refinementPaths: [],
      step: Option.orElse(onward, () => Option.some(id)),
      // The next step starts afresh, unless it already has something to show.
      isPosted: Option.isSome(onward)
        ? Errors.hasErrors(Errors.mergeSourced(errors))
        : !passed || state.isPosted,
    }),
  };
};

/** Whether the data holds changes no submission has sent. */
const hasUnsubmittedChanges = <A extends Path.FormValue, Message>(
  state: ControllerState<A, Message>,
): boolean =>
  isAnyTainted(
    computeTainted(
      Option.getOrElse(state.lastSubmitted, () => state.initial),
      state.data,
    ),
  );

/**
 * The state after a submission answered `update`. The answer supersedes what
 * the client last computed, so its errors become the only ones; each then
 * clears as its field changes. An auto-submitting form keeps its own data,
 * which may have moved on while the request was in flight.
 */
const afterSubmit = <A, Message>(
  state: ControllerState<A, Message>,
  update: FormUpdate<A, Message>,
  options: {
    readonly isSuccess: boolean;
    readonly resetForm: boolean;
    readonly autoSubmit: boolean;
    readonly steps: Steps.StepList;
  },
): ControllerState<A, Message> => {
  const applied =
    update.data === undefined
      ? { data: Option.none<A>(), rebaseTo: Option.none<A>() }
      : computeDataApplication({
          ...options,
          appliedData: options.isSuccess ? update.data : keepFiles(update.data, state.data),
          initial: state.initial,
          submittedData: Option.getOrElse(state.lastSubmitted, () => state.data),
        });
  const data = Option.getOrElse(applied.data, () => state.data);
  const isValid = update.isValid ?? state.isValid;
  const errors = update.errors ?? Errors.noErrors;
  const step =
    options.isSuccess && options.resetForm
      ? Steps.first(options.steps)
      : Option.orElse(Steps.withErrors(options.steps, errors), () => state.step);
  return {
    ...state,
    step,
    data,
    settled: Option.getOrElse(applied.data, () => state.settled),
    initial: Option.getOrElse(applied.rebaseTo, () => state.initial),
    touched: Option.isSome(applied.rebaseTo) ? {} : state.touched,
    errors: { client: Errors.noErrors, server: errors },
    fieldFindings: {},
    verdicts: wholeForm,
    hasValidated: true,
    message: Option.fromUndefinedOr(update.message),
    isValid,
    isPosted: true,
    lastSubmitOutcome: Option.some(isValid ? "success" : "failure"),
  };
};

/**
 * Start `stop` without awaiting it: an interrupted run may take its time
 * cleaning up, and one may be what dispatched the event.
 */
const interrupt = (stop: Effect.Effect<void>): Effect.Effect<void> =>
  Effect.asVoid(Effect.forkDetach(stop, { startImmediately: true }));

const messagesOf = (issues: ReadonlyArray<FormIssue>): ReadonlyArray<string> =>
  Array.map(issues, (issue) => issue.message);

/** The {@link FormController.schedule} key of the debounced whole-form validation. */
const VALIDATION_KEY = "validate";

/** The {@link ControllerState.validating} key of the refinements {@link FormController.next} awaits. */
const STEP_KEY = "step";

/**
 * A headless form over `source` (a server's state, or `Form.make(…).empty()`).
 * Its fibers live in the surrounding scope, and the services its validators
 * and refinements need come from the surrounding context.
 *
 * @example
 * ```ts
 * import { Controller, Focus, State } from "@thomasfosterau/effect-forms"
 * import * as Effect from "effect/Effect"
 * import * as Schema from "effect/Schema"
 * import * as SubscriptionRef from "effect/SubscriptionRef"
 *
 * const Signup = Schema.Struct({ name: Schema.String.check(Schema.isMinLength(2)) })
 * const name = Focus.root<typeof Signup.Type>().key("name")
 *
 * const program = Effect.gen(function* () {
 *   const form = yield* Controller.make(State.make({ name: "" }), {
 *     schema: Signup,
 *     mode: { validation: "onBlur" },
 *   })
 *   yield* form.dispatch(Controller.set(name, "A"))
 *   console.log(yield* form.visibleErrorsAt(name)) // []: not blurred yet
 *   yield* form.dispatch(Controller.blur(name))
 *   console.log((yield* form.visibleErrorsAt(name)).length) // 1
 *   console.log((yield* SubscriptionRef.get(form.state)).isValid) // false
 * })
 *
 * Effect.runSync(Effect.scoped(program))
 * ```
 */
export const make = <A extends Path.FormValue, Message = unknown, R = never>(
  source: FormState<A, Message>,
  options: ControllerOptions<A, R> = {},
): Effect.Effect<FormController<A, Message, R>, never, Scope.Scope | R> =>
  Effect.gen(function* () {
    type S = ControllerState<A, Message>;
    const services = yield* Effect.context<R>();
    const { steps } = options;
    const stepList = steps?.steps ?? [];
    const state = yield* SubscriptionRef.make(initialState(source, stepList));
    const fieldValidators = yield* Ref.make<Readonly<Record<string, BoundFieldValidators<A, R>>>>(
      Record.fromEntries(
        Array.map(options.validators ?? [], (bound) => [Path.toString(bound.path), bound] as const),
      ),
    );
    const runs = yield* Ref.make(0);
    const validators = yield* FiberMap.make<string, void>();
    const scheduled = yield* FiberMap.make<string, void>();
    const mode = Mode.parse(options.mode);
    const { schema, refinements } = options;

    const current = SubscriptionRef.get(state);
    const update = (transform: (state: S) => S): Effect.Effect<void> =>
      SubscriptionRef.update(state, transform);

    /** The issues `issuesOf` finds in each step the user has reached. */
    const reachedIssues = <Services>(
      step: Option.Option<string>,
      issuesOf: (id: string) => Effect.Effect<ReadonlyArray<FormIssue>, never, Services>,
    ): Effect.Effect<ReadonlyArray<FormIssue>, never, Services> =>
      Effect.map(
        Effect.forEach(
          Option.match(step, { onNone: () => [], onSome: (id) => Steps.upTo(stepList, id) }),
          issuesOf,
          { concurrency: "unbounded" },
        ),
        Array.flatten,
      );

    /**
     * The client error tree of the current data under the schema (empty without
     * one), or under the steps the user has reached.
     */
    const schemaErrors = Effect.fnUntraced(function* () {
      const { data, step } = yield* current;
      const format = options.validationFormat;
      if (steps !== undefined) {
        return Errors.issuesToErrors(
          yield* reachedIssues(step, (id) => steps.fieldIssues(id, data, format)),
        );
      }

      if (schema === undefined) return Errors.noErrors;
      const result = validateValueSync(schema, FormBody.readInputs(data, schema), format);
      return result.isValid ? Errors.noErrors : result.errors;
    });

    /** The whole-form async validation of `s`, if there is any. */
    const refine = (
      controllerState: S,
    ): Option.Option<Effect.Effect<ReadonlyArray<FormIssue>, never, R>> =>
      steps === undefined
        ? Option.map(Option.fromUndefinedOr(refinements), (run) => run(controllerState.data))
        : Option.map(Option.fromUndefinedOr(steps.refinementIssues), (run) =>
            reachedIssues(controllerState.step, (id) => run(id, controllerState.data)),
          );
    const hasSchema = schema !== undefined || steps !== undefined;

    const schedule: FormController<A, Message, R>["schedule"] = (key, delay, effect) =>
      FiberMap.run(scheduled, key, Effect.delay(effect, delay), { startImmediately: true });

    /** Run an async validator under `key`, a new run interrupting the last; its issues land through `apply`. */
    const runValidator = Effect.fnUntraced(function* (
      key: string,
      validator: Effect.Effect<ReadonlyArray<FormIssue>, never, R>,
      apply: (state: S, issues: ReadonlyArray<FormIssue>) => S,
    ) {
      const run = yield* Ref.updateAndGet(runs, (count) => count + 1);
      yield* update((controllerState) => ({
        ...controllerState,
        validating: { ...controllerState.validating, [key]: run },
      }));
      yield* FiberMap.run(
        validators,
        key,
        validator.pipe(
          Effect.provide(services),
          Effect.flatMap((issues) => update((controllerState) => apply(controllerState, issues))),
          Effect.ensuring(update((controllerState) => withoutRun(controllerState, key, run))),
        ),
        { startImmediately: true },
      );
    });

    /** Whether the whole form validates on a change: in `onChange` mode, once tainted or posted. */
    const validatesOnChange = (controllerState: S): boolean =>
      mode.validation === "onChange" &&
      (controllerState.isPosted ||
        isAnyTainted(computeTainted(controllerState.initial, controllerState.data)));
    const debounce = Option.filter(mode.debounce, (ms) => ms > 0);

    /**
     * Run the field's validators for `trigger`. The schema's messages for the
     * field join theirs where it is judged at once: in a posted form, when
     * `mode.revalidate` names the trigger, or in undebounced `onChange` mode.
     */
    const runTrigger = Effect.fnUntraced(function* (path: FormPath, trigger: FieldTrigger) {
      const before = yield* current;
      const run = Option.map(
        Record.get(yield* Ref.get(fieldValidators), Path.toString(path)),
        (bound) => bound.resolve(trigger, before.data),
      );
      const sync = Option.flatMap(run, (fieldRun) => fieldRun.sync);
      const found = Option.map(sync, messagesOf);
      const revalidates =
        before.isPosted && mode.revalidate === (trigger === "change" ? "onChange" : "onBlur");
      const isJudgedNow =
        trigger === "change" && Option.isNone(debounce) && validatesOnChange(before);
      if (Option.isSome(found) && trigger === "blur") {
        // The value is the one already judged, so what else is said of it stands.
        yield* update((controllerState) =>
          withOwnMessages(controllerState, path, trigger, found.value),
        );
      } else if (Option.isSome(found)) {
        yield* update((controllerState) => {
          const next = withFinding(controllerState, path, trigger, found.value);
          return withFieldMessages(next, path, ownMessages(next, path));
        });
      }
      const isJudged = hasSchema && (revalidates || isJudgedNow);
      if (isJudged) {
        const messages = Option.getOrElse(Errors.getError(yield* schemaErrors(), path), () => []);
        yield* update((controllerState) =>
          withFieldMessages(controllerState, path, [
            ...messages,
            ...ownMessages(controllerState, path),
          ]),
        );
      }
      const async = Option.flatMap(run, (fieldRun) => fieldRun.async);
      if (isJudged || Option.isSome(found) || Option.isSome(async)) {
        yield* update((controllerState) => ({ ...controllerState, hasValidated: true }));
      }
      if (Option.isSome(async)) {
        const value = Path.getAt(before.data, path);
        yield* runValidator(validatorKey(path, trigger), async.value, (controllerState, issues) =>
          // An array edit may have put another row at `path` meanwhile.
          deepEqual(value, Path.getAt(controllerState.data, path))
            ? judged(withOwnMessages(controllerState, path, `${trigger}Async`, messagesOf(issues)))
            : controllerState,
        );
      }
      yield* update(judged);
    });

    /** A field changed: its server error is superseded, and its change validators run. */
    const changed = (path: FormPath): Effect.Effect<void> =>
      Effect.andThen(
        update((controllerState) => ({
          ...controllerState,
          errors: Errors.clearSourceAt(controllerState.errors, "server", path),
        })),
        runTrigger(path, "change"),
      );

    const validateNow = Effect.fnUntraced(function* () {
      if (hasSchema) {
        const errors = yield* schemaErrors();
        yield* update((controllerState) =>
          judged({
            ...controllerState,
            errors: { ...controllerState.errors, client: clientErrorsOf(controllerState, errors) },
            verdicts: wholeForm,
            hasValidated: true,
          }),
        );
      }
      const refinement = refine(yield* current);
      if (Option.isSome(refinement)) yield* runValidator("", refinement.value, withRefinements);
    });

    /** Whether the form is at its last step, or has none: only then is there a form to submit. */
    const isComplete = (controllerState: S): boolean =>
      Option.match(controllerState.step, {
        onNone: () => true,
        onSome: (id) => Steps.isLast(stepList, id),
      });

    /** What step `id` of `steps` finds wrong with `data`: its refinements run once its fields are valid. */
    const stepIssues = Effect.fnUntraced(function* (
      { fieldIssues, refinementIssues }: StepValidation<R>,
      id: string,
      data: A,
    ) {
      const own = yield* fieldIssues(id, data, options.validationFormat);
      if (Array.isReadonlyArrayNonEmpty(own) || refinementIssues === undefined) return own;
      const run = yield* Ref.updateAndGet(runs, (count) => count + 1);
      yield* update((controllerState) => ({
        ...controllerState,
        validating: { ...controllerState.validating, [STEP_KEY]: run },
      }));
      return yield* refinementIssues(id, data).pipe(
        Effect.provide(services),
        Effect.ensuring(update((controllerState) => withoutRun(controllerState, STEP_KEY, run))),
      );
    });

    const advance: () => Effect.Effect<boolean> = Effect.fnUntraced(function* () {
      const { data, step } = yield* current;
      if (steps === undefined || Option.isNone(step)) {
        yield* validateNow();
        return !Errors.hasErrors((yield* current).errors.client);
      }
      const issues = yield* stepIssues(steps, step.value, data);
      const now = yield* current;
      // Something else moved the form on meanwhile, or an edit outdated the answer.
      if (!Option.contains(now.step, step.value)) return false;
      if (now.data !== data) return yield* advance();
      const judgement = afterStep(now, issues, stepList, step.value);
      yield* SubscriptionRef.set(state, judgement.state);

      return judgement.passed;
    });

    /** In an `autoSubmit` mode, submit a valid form holding changes no submission has sent. */
    const autoSubmit = Effect.fnUntraced(function* () {
      const currentValue = yield* current;
      if (
        mode.autoSubmit &&
        isComplete(currentValue) &&
        currentValue.isValid &&
        hasUnsubmittedChanges(currentValue)
      ) {
        yield* options.onAutoSubmit ?? Effect.void;
      }
    });

    /**
     * Handle a change at each of `paths`. In `onChange` mode a tainted or
     * posted form also validates as a whole, after the debounce or at once; the
     * auto-submit comes after that and the fields' own validators.
     */
    const handleChange = Effect.fnUntraced(function* (paths: ReadonlyArray<FormPath>) {
      yield* update((before) =>
        Array.reduce(paths, before, (next, path) =>
          withVerdict(next, { path, isDeep: true, isJudged: false }),
        ),
      );
      const validates = validatesOnChange(yield* current);
      if (validates) {
        yield* Option.match(debounce, {
          onNone: () => validateNow(),
          onSome: (ms) => schedule(VALIDATION_KEY, ms, Effect.andThen(validateNow(), autoSubmit())),
        });
      }
      yield* Effect.forEach(paths, changed, { concurrency: 1, discard: true });
      if (validates && Option.isNone(debounce)) yield* autoSubmit();
    });

    const dispatch = (event: FieldEvent<A, Message>): Effect.Effect<void> =>
      Match.valueTags(event, {
        Edited: ({ path, apply }) =>
          Effect.gen(function* () {
            const applied = apply((yield* current).data);
            if (Option.isNone(applied)) return;
            yield* update((controllerState) => withApplied(controllerState, path, applied.value));
            yield* handleChange(applied.value.changed);
          }),
        Observed: ({ data }) =>
          Effect.gen(function* () {
            const { settled } = yield* current;
            yield* update((controllerState) => ({ ...controllerState, data, settled: data }));
            const changes = taintedLeafPaths(computeTainted(settled, data));
            if (Array.isReadonlyArrayNonEmpty(changes)) yield* handleChange(changes);
          }),
        Adopted: ({ data }) =>
          update((controllerState) =>
            controllerState.data === data ? controllerState : { ...controllerState, data },
          ),
        Blurred: ({ path, listener }) =>
          Effect.gen(function* () {
            yield* update((controllerState) => ({
              ...controllerState,
              touched: { ...controllerState.touched, [Path.toString(path)]: true },
            }));
            yield* runTrigger(path, "blur");
            yield* listener;
            if (mode.validation === "onBlur") {
              yield* validateNow();
              yield* autoSubmit();
            }
          }),
        Touched: ({ path, touched }) =>
          update((controllerState) => ({
            ...controllerState,
            touched: { ...controllerState.touched, [Path.toString(path)]: touched },
          })),
        Validated: () => validateNow(),
        InputReported: ({ path, issue }) =>
          Effect.gen(function* () {
            const key = Path.toString(path);
            const { inputIssues, isPosted } = yield* current;
            if (Option.isNone(issue) && !Record.has(inputIssues, key)) return;
            const validates = isPosted || mode.validation !== "onSubmit";
            const messages = validates
              ? Option.getOrElse(Errors.getError(yield* schemaErrors(), path), () => [])
              : [];
            yield* update((controllerState) =>
              judged({
                ...withFieldMessages(
                  {
                    ...controllerState,
                    inputIssues: Option.match(issue, {
                      onNone: () => Record.remove(controllerState.inputIssues, key),
                      onSome: (found) => Record.set(controllerState.inputIssues, key, found),
                    }),
                  },
                  path,
                  [...messages, ...ownMessages(controllerState, path)],
                ),
                hasValidated: true,
              }),
            );
          }),
        Refused: () => update((controllerState) => ({ ...controllerState, isPosted: true })),
        SteppedBack: () =>
          update((controllerState) => {
            const before = Option.flatMap(controllerState.step, (id) => Steps.before(stepList, id));
            return Option.isSome(before) ? { ...controllerState, step: before } : controllerState;
          }),
        Reset: ({ values }) =>
          interrupt(FiberMap.clear(validators)).pipe(
            Effect.andThen(interrupt(FiberMap.remove(scheduled, VALIDATION_KEY))),
            Effect.andThen(
              update((controllerState) => afterReset(controllerState, values, stepList)),
            ),
          ),
        Reverted: () =>
          update((controllerState) =>
            Option.match(controllerState.lastSubmitted, {
              onNone: () => controllerState,
              onSome: (data) => ({
                ...controllerState,
                data,
                settled: data,
                errors: Errors.emptySourced,
                fieldFindings: {},
                verdicts: [],
              }),
            }),
          ),
        Hydrated: ({ state: from }) =>
          update((controllerState) => afterHydrate(controllerState, from, stepList)),
        Cancelled: () =>
          Effect.andThen(
            interrupt(FiberMap.clear(validators)),
            interrupt(FiberMap.clear(scheduled)),
          ),
      });

    const failed = (message: string, hooks: SubmitHooks<A, Message>): Effect.Effect<void> =>
      Effect.andThen(
        update((controllerState) => ({
          ...controllerState,
          lastSubmitOutcome: Option.some("failure"),
        })),
        hooks.onError?.(message) ?? Effect.void,
      );

    const applyResult = Effect.fnUntraced(function* (
      result: FormActionResult<A, Message>,
      hooks: SubmitHooks<A, Message>,
    ) {
      yield* hooks.onResult?.(result) ?? Effect.void;
      const implied = resultToUpdate(result);
      yield* hooks.onUpdate?.(implied, result) ?? Effect.void;
      if (implied.redirect !== undefined) {
        yield* update((controllerState) => ({
          ...controllerState,
          lastSubmitOutcome: Option.some("success"),
        }));
        yield* hooks.onRedirect?.(implied.redirect) ?? Effect.void;
        return;
      }
      if (implied.error !== undefined) {
        yield* failed(implied.error, hooks);
        return;
      }
      yield* update((controllerState) =>
        afterSubmit(controllerState, implied, {
          isSuccess: Predicate.isTagged(result, "Success"),
          resetForm: options.resetForm ?? false,
          autoSubmit: mode.autoSubmit,
          steps: stepList,
        }),
      );
      yield* hooks.onUpdated ?? Effect.void;
    });

    const submit: FormController<A, Message, R>["submit"] = (send, hooks = {}) =>
      Effect.gen(function* () {
        yield* update((controllerState) => ({
          ...controllerState,
          lastSubmitted: Option.some(controllerState.data),
          submissionAttempts: controllerState.submissionAttempts + 1,
          submitting: true,
        }));
        yield* Effect.forkScoped(
          Effect.delay(
            update((controllerState) => ({ ...controllerState, delayed: true })),
            options.delay ?? "500 millis",
          ),
          { startImmediately: true },
        );
        yield* applyResult(yield* send, hooks);
      }).pipe(
        Effect.catchTag("SubmissionFailed", ({ message }) => failed(message, hooks)),
        Effect.scoped,
        Effect.ensuring(
          update((controllerState) => ({ ...controllerState, submitting: false, delayed: false })),
        ),
        Effect.withSpan("effect-forms/Controller.submit"),
        // An auto-submitting form can't send an edit made while it was sending.
        Effect.andThen(
          Effect.flatMap(current, (controllerState) =>
            mode.autoSubmit && hasUnsubmittedChanges(controllerState)
              ? handleChange([])
              : Effect.void,
          ),
        ),
      );

    return {
      state,
      dispatch,
      visibleErrorsAt: (focus) =>
        Effect.map(current, (controllerState) =>
          shouldShowError(mode, {
            isPosted: controllerState.isPosted,
            isTainted: () => isTaintedAt(controllerState, focus.path),
            isTouched: () => controllerState.touched[Path.toString(focus.path)] === true,
          })
            ? Option.getOrElse(
                Errors.getError(Errors.mergeSourced(controllerState.errors), focus.path),
                () => [],
              )
            : [],
        ),
      setFieldValidators: (bound) =>
        Ref.update(fieldValidators, (all) => ({ ...all, [Path.toString(bound.path)]: bound })),
      submit,
      next: Effect.suspend(advance),
      schedule,
    };
  });
