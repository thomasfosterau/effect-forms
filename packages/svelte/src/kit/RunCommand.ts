/**
 * Running a command and reading its failure, as {@link formAction} and
 * `remoteForm` both do. Internal to `/kit`.
 *
 * @module effect-forms-svelte/kit/RunCommand
 */

import type { Issues } from "@thomasfosterau/effect-forms";
import * as Array from "effect/Array";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import {
  type CommandFailure,
  CommandRejected,
  detailOf,
  type ErrorObject,
} from "./CommandFailure.ts";
import { pathFromPointer } from "./Pointer.ts";

/** What `run` answers, as an Effect: a rejection or a throw is a {@link CommandRejected}. */
export const toEffect = <O, E, R>(
  run: () => Promise<O> | Effect.Effect<O, E, R>,
): Effect.Effect<O, E | CommandRejected, R> =>
  Effect.flatten(
    Effect.try({
      try: (): Effect.Effect<O, E | CommandRejected, R> => {
        const out = run();
        return Effect.isEffect(out)
          ? out
          : Effect.tryPromise({
              try: () => out,
              catch: (cause) => new CommandRejected({ cause }),
            });
      },
      catch: (cause) => new CommandRejected({ cause }),
    }),
  );

/**
 * A Promise boundary's rejection: throw the squashed cause, unwrapping a
 * {@link CommandRejected} so the caller sees what the command rejected with.
 */
export const rethrow = <E>(cause: Cause.Cause<E>): never => {
  const squashed = Cause.squash(cause);
  throw squashed instanceof CommandRejected ? squashed.cause : squashed;
};

/**
 * The field path an error object's pointer routes to — the whole attribute
 * path, so a nested attribute's error lands on its own field — or `[]` (the
 * root).
 */
const fieldPath = (error: ErrorObject): Issues.FormPath =>
  Option.getOrElse(
    pathFromPointer(
      error.source !== undefined && "pointer" in error.source ? error.source.pointer : undefined,
    ),
    (): Issues.FormPath => [],
  );

/** A recognised failure as issues on the form: each error object on its field, a message on the root. */
export const issuesOf = (failure: CommandFailure): ReadonlyArray<Issues.FormIssue> =>
  Predicate.isTagged(failure, "Routed")
    ? Array.map(failure.errors, (error) => ({ path: fieldPath(error), message: detailOf(error) }))
    : [{ path: [], message: failure.message }];
