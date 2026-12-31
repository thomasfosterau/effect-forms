/**
 * Failure routing for **action-only** routes: a route with no page of its
 * own (a restore, a confirm) always answers a submission with a redirect, so
 * a *user-fixable* command failure rides back to the submitting page as
 * query parameters instead of a `fail()` (which would try to render the
 * action route's nonexistent page for a no-JS submitter). Everything else —
 * auth denials, infrastructure faults — stays a hard error at the caller.
 *
 * @module effect-forms-svelte/kit/ActionRedirect
 */

import * as Array from "effect/Array";
import * as HashSet from "effect/HashSet";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import { type Classify, detailOf, jsonapiFailure, message } from "./CommandFailure.ts";

/** The statuses whose failure the submitter can act on (the form layer's set). */
const USER_FIXABLE_STATUSES: HashSet.HashSet<number> = HashSet.make(400, 409, 422);

const defaultClassify =
  (fallback: string): Classify =>
  (cause) => {
    if (
      Predicate.isObjectOrArray(cause) &&
      Predicate.isTagged(cause, "HttpError") &&
      Predicate.hasProperty(cause, "status") &&
      cause.status === 400
    ) {
      return Option.some(
        message(
          400,
          Predicate.hasProperty(cause, "message") && Predicate.isString(cause.message)
            ? cause.message
            : fallback,
        ),
      );
    }
    return jsonapiFailure(cause);
  };

/**
 * A user-fixable failure's message; `None` takes the hard-error path.
 *
 * The optional `classify` defaults to {@link jsonapiFailure} composed with the
 * `HttpError`-tagged 400 case. A classified failure at 400 / 409 / 422 routes
 * its first error object's `detail`, else `title`, else `fallback`; a failure
 * with no error objects routes its own message. Anything else answers `None`.
 *
 * `Some("")` is a deliberate *present* answer: an error object carrying a
 * blank `detail` redirects with an empty parameter rather than escalating.
 */
export const userFixableMessage = <E = unknown>(
  cause: E,
  fallback: string,
  classify?: Classify<E>,
): Option.Option<string> =>
  (classify ?? defaultClassify(fallback))(cause).pipe(
    Option.filter((failure) => HashSet.has(USER_FIXABLE_STATUSES, failure.status)),
    Option.map((failure) =>
      Predicate.isTagged(failure, "Routed")
        ? Option.match(Array.head(failure.errors), {
            onNone: () => fallback,
            onSome: (error) => detailOf(error, fallback),
          })
        : failure.message,
    ),
  );

/**
 * Append the failure's query parameters to a same-origin return target,
 * answering the path and query only (never an origin).
 */
export const withFailureParams = (
  target: string,
  params: Readonly<Record<string, string>>,
): string => {
  const url = new URL(target, "http://localhost");
  Array.forEach(Record.toEntries(params), ([key, value]) => url.searchParams.set(key, value));
  return url.pathname + url.search;
};
