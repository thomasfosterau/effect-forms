/**
 * Pure plumbing for the `enhance` action: serialise the store's data back into
 * a form body, interpret a server response into a {@link FormActionResult}, and
 * compute the store update a result implies. Kept framework-free and side-
 * effect-free so it is unit-testable in isolation; the rune store
 * (`FormStore.svelte.ts`) wires these to the DOM.
 *
 * @module effect-forms-svelte/EnhanceCore
 */

import {
  Errors,
  FormData as FormBody,
  type Path,
  Result,
  State,
} from "@thomasfosterau/effect-forms";
import * as Arr from "effect/Array";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as P from "effect/Predicate";
import type * as Types from "effect/Types";

// Terse local aliases onto the namespaced core exports.
type FormActionResult<A, Message = unknown> = Result.FormActionResult<A, Message>;
type FormErrors = Errors.FormErrors;
type FormState<A, Message = unknown> = State.FormState<A, Message>;
const { failure, success } = Result;

/**
 * Flatten a nested data object into `[name, value]` string entries using the
 * core's {@link FormBody.toEntries} path encoding. `Blob` / `File` leaves are
 * omitted here; {@link objectToFormData} keeps them.
 */
export function objectToEntries(data: Path.FormValue, prefix = ""): Array<[string, string]> {
  return FormBody.toEntries(data, prefix).filter((entry): entry is [string, string] =>
    P.isString(entry[1]),
  );
}

/** Serialise the store's data with the core's {@link FormBody.encode}. */
export function objectToFormData(data: Path.FormValue): FormData {
  return FormBody.encode(data);
}

/** The `_tag`s of the four {@link FormActionResult} variants. */
const ACTION_RESULT_TAGS = ["Success", "Failure", "Redirect", "Error"] as const;

/**
 * Whether a value looks like a {@link FormActionResult} (carries a known
 * `_tag`). Only the tag is checked: `A` / `Message` are the caller's declared
 * expectation of the server's response, not verified here.
 */
function isActionResult<A, Message>(value: unknown): value is FormActionResult<A, Message> {
  return P.isObjectOrArray(value) && Arr.some(ACTION_RESULT_TAGS, (tag) => P.isTagged(value, tag));
}

/**
 * Whether a value looks like a bare {@link FormState}. Only the keys are
 * checked: `A` / `Message` are the caller's declared expectation, not verified.
 */
function isFormState<A, Message>(value: unknown): value is FormState<A, Message> {
  return P.isObjectOrArray(value) && "isValid" in value && "data" in value && "errors" in value;
}

/**
 * A form response body the store understands: a full {@link FormActionResult}
 * (`{ _tag, … }`) or a bare {@link FormState}.
 */
export type ActionResponse<A, Message> = FormActionResult<A, Message> | FormState<A, Message>;

/**
 * Whether a parsed JSON response body is an {@link ActionResponse} — the
 * check to run at the response boundary before {@link parseActionResult}.
 * Only the `_tag` (or a bare state's keys) is checked: `A` / `Message` are
 * the caller's declared expectation of the server's response, not verified
 * here.
 */
export function isActionResponse<A, Message>(body: unknown): body is ActionResponse<A, Message> {
  return isActionResult<A, Message>(body) || isFormState<A, Message>(body);
}

/**
 * Normalise an {@link ActionResponse} into a {@link FormActionResult}. A full
 * action result passes through; a bare {@link FormState} maps to `Success` /
 * `Failure` by its `isValid` flag, using `status` for the failure code. Check a
 * raw body with {@link isActionResponse} first.
 */
export function parseActionResult<A, Message>(
  body: ActionResponse<A, Message>,
  status = 200,
): FormActionResult<A, Message> {
  if ("_tag" in body) return body;
  return body.isValid ? success(body, status) : failure(body, status);
}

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
  /** The next tainted baseline (`#initial`), or `None` when this isn't a successful submit. */
  readonly rebaseTo: Option.Option<A>;
}

/**
 * Decide how a submit result's data applies to the store, given a defined
 * `update.data` (redirects/errors never reach this — see {@link resultToUpdate}).
 * Pure so the save-then-navigate baseline rebase is unit-testable without
 * compiling the rune store: on a successful submit the tainted baseline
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
