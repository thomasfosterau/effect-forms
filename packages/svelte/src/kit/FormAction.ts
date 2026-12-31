/**
 * Derive a SvelteKit page form action from an `@thomasfosterau/effect-forms`
 * form plus the command it submits to.
 *
 * {@link runFormAction} is the framework-neutral seam — validate the request
 * against the form's schema (every field error collected, posted values
 * retained), run the command on a valid submission, and describe the outcome
 * as a `Result.FormActionResult`. {@link formAction} maps that onto
 * SvelteKit's action protocol (`redirect()` / `fail()`), which the client
 * store applies back via `applyActionResult` / {@link enhanceForm}.
 *
 * A command is either a Promise-returning function (an API client call) or
 * an `Effect` with no requirements; a failure on either (a rejection as a
 * {@link CommandRejected}, an `Effect`'s typed failure as itself) is
 * classified by {@link CommandFailure.jsonapiFailure} (or a caller's own
 * classifier) and routed onto the form's fields by each JSON:API error's
 * `source.pointer`.
 *
 * @module effect-forms-svelte/kit/FormAction
 */

import { type ActionFailure, fail, redirect, type RequestEvent } from "@sveltejs/kit";
import * as Array from "effect/Array";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import { type Form, Result, State, type Validate } from "@thomasfosterau/effect-forms";
import {
  type Classify,
  type CommandFailure,
  CommandRejected,
  DEFAULT_MESSAGE,
  jsonapiFailure,
} from "./CommandFailure.ts";
import { describedFiles, redactSensitive } from "./Redact.ts";
import { issuesOf, rethrow, toEffect } from "./RunCommand.ts";
import {
  type EffectRunner,
  effectRunner,
  type NoRuntime,
  onRequest,
  type RequestRuntime,
  requestRuntime,
  type WithRuntime,
} from "./Runtime.ts";

export type { EffectRunner, NoRuntime, RequestRuntime, WithRuntime } from "./Runtime.ts";

type FormState<A, Message = unknown> = State.FormState<A, Message>;
type FormActionResult<A, Message = unknown> = Result.FormActionResult<A, Message>;
type FormActionData<A = unknown, Message = unknown> = Result.FormActionData<A, Message>;

/**
 * A schema whose decoding needs no services — what {@link runFormAction} and
 * {@link formAction} accept without a `runtime`. The core's
 * `Validate.ServiceFreeSchema`.
 */
export type ServiceFreeSchema = Validate.ServiceFreeSchema;

/**
 * A command: a Promise-returning function or one returning an `Effect` that
 * fails with `E` and needs the services `R` of the `runtime`. The request's signal is passed through so Promise
 * commands can abandon their own work.
 *
 * A Promise's rejection, or a synchronous throw, reaches the classifier as a
 * {@link CommandRejected} whose `cause` is the original value.
 */
export type Command<I, O, E = never, R = never> = (
  input: I,
  signal: AbortSignal,
) => Promise<O> | Effect.Effect<O, E, R>;

// ── Idempotent client-id create retry ──────────────────────────────────

/** A command input carrying the caller's own non-empty client-generated `id`. */
const SubmittedId = Schema.Struct({ id: Schema.NonEmptyString });

/** Decode a command input's own `id`, `None` when it carries no non-empty string `id`. */
const decodeSubmittedId = Schema.decodeUnknownOption(SubmittedId);

const retryOwnConflict = <I, O, E, F, R>(
  create: Command<I, O, E, R>,
  fetchExisting: (id: string, signal: AbortSignal) => Promise<O> | Effect.Effect<O, F, R>,
  input: I,
  signal: AbortSignal,
  classify: Classify<E | CommandRejected>,
): Effect.Effect<O, E | CommandRejected, R> =>
  toEffect(() => create(input, signal)).pipe(
    Effect.catch((error) =>
      Option.match(
        Option.filter(classify(error), (failure) => failure.status === 409).pipe(
          Option.flatMap(() => Option.map(decodeSubmittedId(input), ({ id }) => id)),
        ),
        {
          onNone: () => Effect.fail(error),
          // The re-fetch failing rethrows the ORIGINAL conflict, not its own error.
          onSome: (id) =>
            toEffect(() => fetchExisting(id, signal)).pipe(Effect.mapError(() => error)),
        },
      ),
    ),
  );

/**
 * Wrap a client-id create command so a 409 conflict on the caller's OWN
 * submitted `id` resolves as success instead of a form error — the
 * double-submit of a create whose id the client generated.
 *
 * On any classified 409, re-fetches `input.id` via `fetchExisting` and returns
 * that. This is deliberately unconditional on *why* the 409 fired: the
 * re-fetch is the proof, not the status. A 409 from an unrelated precondition
 * never left a row at `input.id`, so the re-fetch fails and the original
 * conflict rethrows unchanged. An input with no `id`, or any other failure,
 * rethrows as is. The optional classifier defaults to {@link jsonapiFailure}
 * and receives a rejection as a {@link CommandRejected}. The returned function
 * accepts an optional signal, forwarded to `create`, `fetchExisting`, and the
 * Effect runtime.
 *
 * `input.id` is read structurally rather than through a constraint on
 * `Input`: a constraint here would be used only contravariantly (as
 * `create`'s parameter), which makes TypeScript infer `Input` from the
 * constraint instead of from the command's own input type.
 */
export function idempotentCreate<Input, Output>(
  create: (input: Input, signal: AbortSignal) => Promise<Output>,
  fetchExisting: (id: string, signal: AbortSignal) => Promise<Output>,
  classify: Classify<CommandRejected> = jsonapiFailure,
): (input: Input, signal?: AbortSignal) => Promise<Output> {
  return async (input, signal = new AbortController().signal) => {
    if (signal.aborted) throw signal.reason;
    const exit = await Effect.runPromiseExit(
      retryOwnConflict<Input, Output, never, never, never>(
        create,
        fetchExisting,
        input,
        signal,
        classify,
      ),
      { signal },
    );
    if (Exit.isSuccess(exit)) return exit.value;
    if (signal.aborted) throw signal.reason;
    return rethrow(exit.cause);
  };
}

/**
 * Idempotent-retry wiring for a client-id create action: `clientId` gates the
 * wrap to commands whose input actually carries a client-generated `id` (an
 * entity form definition's own `clientId`, from `defineEntityForm`);
 * `fetchExisting` re-fetches the submitted id (see {@link idempotentCreate}).
 * The re-fetch's own failure `F` is discarded: the original conflict stands.
 */
export interface IdempotentCreateOptions<O, F = never, R = never> {
  readonly clientId: boolean;
  readonly fetchExisting: (id: string, signal: AbortSignal) => Promise<O> | Effect.Effect<O, F, R>;
}

/**
 * Options for {@link runFormAction} and {@link formAction}, for a command
 * that outputs `O` and fails with `E` (and a re-fetch that fails with `F`),
 * each needing the services `R`. Both also take a `runtime` exactly when the
 * form or the command needs services ({@link WithRuntime}).
 */
export interface FormActionOptions<A, O, E = never, F = never, R = never> {
  /** Retry a client-id create's own 409 as success (see {@link IdempotentCreateOptions}). */
  readonly idempotent?: IdempotentCreateOptions<O, F, R>;
  /**
   * How a command failure is recognised: handed the command's typed error,
   * or a {@link CommandRejected} for a rejection or throw. Defaults to
   * {@link CommandFailure.jsonapiFailure}; compose with it to add an
   * application's own failures.
   */
  readonly classify?: Classify<E | CommandRejected>;
  /**
   * Applied to every form state echoed back to the browser (an invalid
   * submission, a routed command failure), so a secret never rides a
   * response body. Defaults to {@link redactSensitive}, which blanks
   * password-like fields; a function given here replaces it, so compose with
   * it to keep that behaviour. Any file still in the state is then replaced
   * with its name, size and type, since SvelteKit can't serialise one.
   */
  readonly redact?: (state: FormState<A>) => FormState<A>;
  /**
   * What happens to a command failure the classifier does not recognise:
   *
   * - `"error"` (the default) logs the cause and answers an `Error` result at
   *   500 with a generic message, so no internal detail reaches the browser;
   * - `"expose-message"` answers the same result carrying the cause's own
   *   message (an `Error`'s `message`), for commands whose errors are safe to
   *   show;
   * - `"throw"` rethrows the cause (a rejection's original reason, not its
   *   {@link CommandRejected} wrapper), leaving it to SvelteKit's
   *   `handleError`.
   *
   * A defect in an `Effect` command is never classified: it is unrecognised.
   */
  readonly unrecognised?: "error" | "expose-message" | "throw";
}

/**
 * Route a recognised command failure onto the form state. A root issue lands
 * at the empty path, which the nested error tree exposes as `_errors` — the
 * form-level message surface (the store's `formErrors`).
 */
const routeFailure = <A>(state: FormState<A>, failure: CommandFailure): FormState<A> =>
  Array.reduce(issuesOf(failure), state, (acc, { path, message }) =>
    State.withError(acc, path, message),
  );

/**
 * The outcome of a command failure the classifier did not recognise, per
 * {@link FormActionOptions.unrecognised}.
 */
const unrecognisedResult = <A, E>(
  commandCause: Cause.Cause<E | CommandRejected>,
  mode: "error" | "expose-message" | "throw",
): Effect.Effect<FormActionResult<A>, E | CommandRejected> =>
  Match.value(mode).pipe(
    Match.when("throw", () => Effect.failCause(commandCause)),
    Match.when("expose-message", () => {
      const squashed = Cause.squash(commandCause);
      const cause = squashed instanceof CommandRejected ? squashed.cause : squashed;
      return Effect.succeed(
        Result.errorResult<A, unknown>(
          Predicate.isError(cause) ? cause.message : DEFAULT_MESSAGE,
          500,
        ),
      );
    }),
    Match.when("error", () =>
      Effect.as(
        Effect.logError("Unrecognised form action command failure", commandCause),
        Result.errorResult<A, unknown>(DEFAULT_MESSAGE, 500),
      ),
    ),
    Match.exhaustive,
  );

/**
 * Validate `request` against `form`, then:
 *
 * - a step before the last of a form with steps → a `Success` carrying the
 *   form at the next step, or a `Failure` at the same one, status 400; the
 *   command never runs;
 * - invalid → a `Failure` carrying the form state (nested errors + posted
 *   values), status 400, and the command never runs;
 * - valid → run the command (wrapped in the idempotent retry when
 *   `options.idempotent.clientId` is true); on success a `Redirect` (303) to
 *   `locationFor(output, input)`;
 * - a recognised command failure → a `Failure` at the failure's own status,
 *   each JSON:API error routed onto its field (or the root);
 * - an unrecognised one → an `Error` result at 500 (or a rethrow, per
 *   `options.unrecognised`).
 *
 * Aborting `request` interrupts validation and the command, and rejects with
 * `request.signal.reason` instead of producing an error result.
 *
 * Posted values survive every failure, so the form re-renders what was typed.
 *
 * `locationFor` returns the redirect target as-is: `runFormAction` does not
 * check it. {@link formAction} hands it to SvelteKit's `redirect`, which
 * accepts only a same-origin location (see there).
 */
export function runFormAction<
  S extends ServiceFreeSchema,
  O,
  Message = unknown,
  E = never,
  F = never,
  Blank = S["Type"],
>(
  form: Form.Form<S, Message, Blank, never>,
  request: Request,
  run: Command<S["Type"], O, E>,
  locationFor: (output: O, input: S["Type"]) => string,
  options?: FormActionOptions<S["Type"] | Blank, O, E, F> & NoRuntime,
): Promise<FormActionResult<S["Type"] | Blank>>;
export function runFormAction<
  S extends Schema.Top,
  O,
  R,
  Message = unknown,
  E = never,
  F = never,
  Blank = S["Type"],
>(
  form: Form.Form<S, Message, Blank, R>,
  request: Request,
  run: Command<S["Type"], O, E, R>,
  locationFor: (output: O, input: S["Type"]) => string,
  options: FormActionOptions<S["Type"] | Blank, O, E, F, R> & WithRuntime<EffectRunner<R>>,
): Promise<FormActionResult<S["Type"] | Blank>>;
export async function runFormAction<
  S extends Schema.Top,
  O,
  R,
  Message = unknown,
  E = never,
  F = never,
  Blank = S["Type"],
>(
  form: Form.Form<S, Message, Blank, R>,
  request: Request,
  run: Command<S["Type"], O, E, R>,
  locationFor: (output: O, input: S["Type"]) => string,
  options: FormActionOptions<S["Type"] | Blank, O, E, F, R> &
    Partial<WithRuntime<EffectRunner<R>>> = {},
): Promise<FormActionResult<S["Type"] | Blank>> {
  if (request.signal.aborted) throw request.signal.reason;
  const redactOwn = options.redact ?? redactSensitive;
  const redact = (state: FormState<S["Type"] | Blank>) => describedFiles(redactOwn(state));
  const classify = options.classify ?? jsonapiFailure;
  const program = Effect.flatMap(
    form.submit(request),
    (submitted): Effect.Effect<FormActionResult<S["Type"] | Blank>, E | CommandRejected, R> => {
      if (Predicate.isTagged(submitted, "StepAnswered")) {
        const answered = redact(submitted.state);
        return Effect.succeed(
          answered.isValid ? Result.success(answered) : Result.failure(answered, 400),
        );
      }
      const { state } = submitted;
      if (!state.isValid) return Effect.succeed(Result.failure(redact(state), 400));
      const idempotent = options.idempotent;
      const command =
        idempotent?.clientId === true
          ? retryOwnConflict(run, idempotent.fetchExisting, state.data, request.signal, classify)
          : toEffect(() => run(state.data, request.signal));
      return Effect.matchCauseEffect(command, {
        onSuccess: (output) =>
          Effect.sync(() => Result.redirect(locationFor(output, state.data), 303)),
        onFailure: (commandCause) =>
          Effect.suspend(() => {
            if (request.signal.aborted || Cause.hasInterruptsOnly(commandCause)) {
              return Effect.failCause(commandCause);
            }
            // A typed failure is classified; a defect is unrecognised by definition.
            const failure = Option.flatMap(Cause.findErrorOption(commandCause), classify);
            return Option.match(failure, {
              onSome: (recognised) =>
                Effect.sync(() =>
                  Result.failure(
                    redact(State.atErrors(routeFailure(state, recognised), form.steps)),
                    recognised.status,
                  ),
                ),
              onNone: () =>
                unrecognisedResult<S["Type"] | Blank, E>(
                  commandCause,
                  options.unrecognised ?? "error",
                ),
            });
          }),
      });
    },
  );
  // The Promise boundary: an unrecognised failure under `"throw"` (or a defect
  // anywhere above) rejects with the squashed cause, as a thrown value would.
  const exit = await effectRunner(options.runtime).runPromiseExit(program, {
    signal: request.signal,
  });
  if (Exit.isSuccess(exit)) return exit.value;
  if (request.signal.aborted) throw request.signal.reason;
  return rethrow(exit.cause);
}

/**
 * A command for {@link formAction}: like {@link Command}, and also handed the
 * `RequestEvent` (for `locals`, `cookies`, `fetch`).
 */
export type ActionCommand<I, O, E = never, R = never> = (
  input: I,
  event: RequestEvent,
) => Promise<O> | Effect.Effect<O, E, R>;

/** What {@link formAction} answers: SvelteKit's `fail` or the next step's form, unless it redirects. */
export type FormAction<A> = (
  event: RequestEvent,
) => Promise<ActionFailure<FormActionData<A>> | FormActionData<A>>;

/** Pin an action's return to {@link FormActionData}, so every branch types alike. */
const actionData = <A>(data: FormActionData<A>): FormActionData<A> => data;

/**
 * Derive a SvelteKit page form **action** from `form` plus its command. The
 * handler validates the submission, runs the command on success, and maps
 * the outcome onto SvelteKit's action protocol:
 *
 * - success → `redirect(303, locationFor(output, input))`;
 * - an invalid submission or a recognised command failure →
 *   `fail(status, { form })`, carrying the (redacted) state;
 * - an unrecognised failure → `fail(500, { message })` (or a rethrow);
 * - a step before the last of a form with steps → `{ form }` at the next step,
 *   or `fail(400, { form })` at the same one.
 *
 * Wire it into `export const actions`; the client `createForm` store applies
 * the returned `form` via {@link enhanceForm} (or `applyActionResult`).
 *
 * `locationFor` must return a same-origin path, such as
 * `/organisations/${id}`. SvelteKit 3's `redirect` rejects an external
 * location unless it is passed `{ external }`, and `formAction` never passes
 * it, so a `locationFor` that returns an absolute URL on another origin (or a
 * protocol-relative `//host/...`) makes the action throw an `Error` instead of
 * redirecting, after the command has already run. To send the user off-site,
 * redirect to a same-origin route that performs the external redirect itself.
 *
 * @example
 * ```ts
 * // src/routes/organisations/create/+page.server.ts
 * import { formAction } from "@thomasfosterau/effect-forms-svelte/kit";
 * import { organisationForm } from "#lib/forms";
 * import { api } from "#lib/server/api";
 *
 * export const actions = {
 *   default: formAction(
 *     organisationForm,
 *     (input, { locals }) => api(locals).organisations.create(input),
 *     (id) => `/organisations/${id}`,
 *   ),
 * };
 * ```
 */
export function formAction<
  S extends ServiceFreeSchema,
  O,
  Message = unknown,
  E = never,
  F = never,
  Blank = S["Type"],
>(
  form: Form.Form<S, Message, Blank, never>,
  run: ActionCommand<S["Type"], O, E>,
  locationFor: (output: O, input: S["Type"]) => string,
  options?: FormActionOptions<S["Type"] | Blank, O, E, F> & NoRuntime,
): FormAction<S["Type"] | Blank>;
export function formAction<
  S extends Schema.Top,
  O,
  R,
  Message = unknown,
  E = never,
  F = never,
  Blank = S["Type"],
>(
  form: Form.Form<S, Message, Blank, R>,
  run: ActionCommand<S["Type"], O, E, R>,
  locationFor: (output: O, input: S["Type"]) => string,
  options: FormActionOptions<S["Type"] | Blank, O, E, F, R> & WithRuntime<RequestRuntime<R>>,
): FormAction<S["Type"] | Blank>;
export function formAction<
  S extends Schema.Top,
  O,
  R,
  Message = unknown,
  E = never,
  F = never,
  Blank = S["Type"],
>(
  form: Form.Form<S, Message, Blank, R>,
  run: ActionCommand<S["Type"], O, E, R>,
  locationFor: (output: O, input: S["Type"]) => string,
  options: FormActionOptions<S["Type"] | Blank, O, E, F, R> &
    Partial<WithRuntime<RequestRuntime<R>>> = {},
): FormAction<S["Type"] | Blank> {
  const runtime = requestRuntime(options.runtime);
  return async (event) => {
    const result = await onRequest(runtime, event, (runner) =>
      runFormAction<S, O, R, Message, E, F, Blank>(
        form,
        event.request,
        (input) => run(input, event),
        locationFor,
        { ...options, runtime: runner },
      ),
    );
    return Match.valueTags(result, {
      Redirect: (redirectResult) => redirect(redirectResult.status, redirectResult.location),
      Failure: (failure) =>
        fail(failure.status, actionData<S["Type"] | Blank>({ form: failure.state })),
      Error: (error) =>
        fail(error.status, actionData<S["Type"] | Blank>({ message: error.message })),
      // A step that passed: the page renders the next one.
      Success: (success) => actionData<S["Type"] | Blank>({ form: success.state }),
    });
  };
}
