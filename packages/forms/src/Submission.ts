/**
 * What a submission's outcome does to a form: the {@link FormUpdate} a
 * {@link FormActionResult} implies, and how the response's data lands on the
 * form's data and its tainted baseline. Pure; {@link
 * module:effect-forms/Controller} applies them.
 *
 * @module effect-forms/Submission
 */

import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import type * as Types from "effect/Types";
import type { FormErrors } from "./Errors.ts";
import type { FormActionResult } from "./Result.ts";
import type { FormState } from "./State.ts";

/**
 * A submission that produced no result: whatever sent it failed, or applying
 * the result did. `message` is what the form reports.
 */
export class SubmissionFailed extends Schema.TaggedError<
  SubmissionFailed,
  { readonly brand: unique symbol }
>()("SubmissionFailed", { message: Schema.String }) {}

/** Wrap whatever a submission step threw: an `Error` keeps its message. */
export const submissionFailed = (cause: unknown): SubmissionFailed =>
  new SubmissionFailed({ message: Predicate.isError(cause) ? cause.message : "Submission failed" });

/** The mutation a {@link FormActionResult} implies for the store. */
export interface FormUpdate<A, Message> {
  readonly data?: A;
  readonly errors?: FormErrors;
  readonly message?: Message;
  readonly redirect?: string;
  readonly error?: string;
  readonly isValid?: boolean;
}

/** The update a submitted {@link FormState} implies: its data, errors and (when set) message. */
const stateUpdate = <A, Message>(
  state: FormState<A, Message>,
  isValid: boolean,
): FormUpdate<A, Message> => {
  const update: Types.Mutable<FormUpdate<A, Message>> = {
    data: state.data,
    errors: state.errors,
    isValid,
  };
  if (state.message !== undefined) update.message = state.message;
  return update;
};

/**
 * Compute the store update implied by a {@link FormActionResult}. Pure: the
 * caller applies the returned fields to its reactive state and acts on
 * `redirect` / `error`.
 */
export function resultToUpdate<A, Message>(
  result: FormActionResult<A, Message>,
): FormUpdate<A, Message> {
  return Match.valueTags(result, {
    Success: ({ state }) => stateUpdate(state, true),
    Failure: ({ state }) => stateUpdate(state, false),
    Redirect: ({ location }): FormUpdate<A, Message> => ({ redirect: location }),
    Error: ({ message }): FormUpdate<A, Message> => ({ error: message, isValid: false }),
  });
}

/** How a successful/failed submit's data should land on `data` and the tainted baseline. */
export interface DataApplication<A> {
  /** The next value for `data`, or `None` to leave it untouched (an auto-submit keeps local edits). */
  readonly data: Option.Option<A>;
  /** The next tainted baseline (`ControllerState.initial`), or `None` when this isn't a successful submit. */
  readonly rebaseTo: Option.Option<A>;
}

/**
 * Decide how a submit result's data applies to the store, given a defined
 * `update.data` (redirects/errors never reach this — see {@link resultToUpdate}). On a successful submit the tainted baseline
 * rebases to whatever was actually persisted, so `isTainted` goes back to
 * `false` for values that were just saved, not just the original seed. An
 * auto-submitting (live-save) form keeps its local `data` as the source of
 * truth while a request is in flight — adopting the server's echo would
 * discard keystrokes made during the round-trip — but on success rebases to
 * `submittedData` (the snapshot actually sent), not the live value, since the
 * user may have typed further edits that haven't been submitted yet.
 */
export function computeDataApplication<A>(params: {
  readonly isSuccess: boolean;
  readonly appliedData: A;
  readonly initial: A;
  readonly submittedData: A;
  readonly resetForm: boolean;
  readonly autoSubmit: boolean;
}): DataApplication<A> {
  const { isSuccess, appliedData, initial, submittedData, resetForm, autoSubmit } = params;
  if (resetForm && isSuccess) return { data: Option.some(initial), rebaseTo: Option.some(initial) };
  if (autoSubmit) {
    return {
      data: Option.none(),
      rebaseTo: isSuccess ? Option.some(submittedData) : Option.none(),
    };
  }
  return {
    data: Option.some(appliedData),
    rebaseTo: isSuccess ? Option.some(appliedData) : Option.none(),
  };
}
