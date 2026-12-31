/**
 * Pure plumbing for the `enhance` action: serialise the store's data back into
 * a form body and interpret a server response into a {@link FormActionResult}.
 * The update a result implies is the core's {@link module:effect-forms/Submission},
 * re-exported here.
 *
 * @module effect-forms-svelte/EnhanceCore
 */

import {
  FormData as FormBody,
  type Path,
  Result,
  State,
  Submission,
} from "@thomasfosterau/effect-forms";
import * as Array from "effect/Array";
import * as Predicate from "effect/Predicate";

// Terse local aliases onto the namespaced core exports.
type FormActionResult<A, Message = unknown> = Result.FormActionResult<A, Message>;
type FormState<A, Message = unknown> = State.FormState<A, Message>;
const { failure, success } = Result;

/**
 * Flatten a nested data object into `[name, value]` string entries using the
 * core's {@link FormBody.toEntries} path encoding. `Blob` / `File` leaves are
 * omitted here; {@link objectToFormData} keeps them.
 */
export function objectToEntries(data: Path.FormValue, prefix = ""): Array<[string, string]> {
  return FormBody.toEntries(data, prefix).filter((entry): entry is [string, string] =>
    Predicate.isString(entry[1]),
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
  return (
    Predicate.isObjectOrArray(value) &&
    Array.some(ACTION_RESULT_TAGS, (tag) => Predicate.isTagged(value, tag))
  );
}

/**
 * Whether a value looks like a bare {@link FormState}. Only the keys are
 * checked: `A` / `Message` are the caller's declared expectation, not verified.
 */
function isFormState<A, Message>(value: unknown): value is FormState<A, Message> {
  return (
    Predicate.isObjectOrArray(value) && "isValid" in value && "data" in value && "errors" in value
  );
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
export type FormUpdate<A, Message> = Submission.FormUpdate<A, Message>;

/** How a successful/failed submit's data should land on `data` and the tainted baseline. */
export type DataApplication<A> = Submission.DataApplication<A>;

export const { computeDataApplication, resultToUpdate } = Submission;
