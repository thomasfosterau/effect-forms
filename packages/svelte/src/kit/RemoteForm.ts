/**
 * Derive a SvelteKit remote form (`form` from `$app/server`) from a
 * `FormBuilder` and its command. Give it to `createForm` as the store's
 * `remote`, or use its `fields` directly.
 *
 * Import it from `@thomasfosterau/effect-forms-svelte/kit/RemoteForm`, in a
 * `.remote.ts` module: `$app/server` can't be loaded by code that also runs in
 * the browser, so the `/kit` barrel leaves it out.
 *
 * @module effect-forms-svelte/kit/RemoteForm
 */

import {
  invalid,
  isHttpError,
  isRedirect,
  isValidationError,
  type RequestEvent,
} from "@sveltejs/kit";
import { form, getRequestEvent, type RemoteForm, type RemoteFormInput } from "$app/server";
import { FormBuilder, type Issues } from "@thomasfosterau/effect-forms";
import * as Arr from "effect/Array";
import type * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import type { FormFields } from "../FormStore.svelte.ts";
import { type StandardSchema, standardSchema } from "../Remote.ts";
import { type Classify, CommandRejected, jsonapiFailure } from "./CommandFailure.ts";
import { issuesOf, rethrow, toEffect } from "./RunCommand.ts";

/** Whatever runs a request's Effects with the services `R`: a `ManagedRuntime<R, …>` is one. */
export interface RemoteRunners<in R> {
  readonly runPromiseExit: <A, E>(
    effect: Effect.Effect<A, E, R>,
    options?: Effect.RunOptions,
  ) => Promise<Exit.Exit<A, unknown>>;
}

/**
 * Where a remote form's Effects run: an `effect-sveltekit`
 * `RequestRuntimeProvider` (what `RemoteFunction.withRuntime` takes), or
 * `{ run: () => runtime }` over a `ManagedRuntime` of your own.
 */
export interface RemoteRuntime<in R> {
  readonly run: (event: RequestEvent) => RemoteRunners<R>;
  /** Called once the request's work is done. */
  readonly disposeAfterResponse?: (event: RequestEvent) => void;
}

/** A remote form's command: `formAction`'s, whose Effect may need the services of the `runtime`. */
export type RemoteCommand<I, O, E = never, R = never> = (
  input: I,
  event: RequestEvent,
) => Promise<O> | Effect.Effect<O, E, R>;

/** Options for {@link remoteForm}. */
export interface RemoteFormOptions<E = never> {
  /**
   * How a command failure is recognised, as for `formAction`: each of its
   * errors is reported on its field. SvelteKit's own `error`, `redirect` and
   * `invalid` never reach it.
   */
  readonly classify?: Classify<E | CommandRejected>;
  /**
   * What to throw for a failure nothing recognised, such as
   * `effect-sveltekit`'s `SvelteKit.translate`. By default the failure itself
   * is thrown, for SvelteKit's `handleError`.
   */
  readonly translateError?: (cause: Cause.Cause<unknown>) => never;
  /** Overrides how schema issues are worded; give the store the same one. */
  readonly validationFormat?: Issues.LeafFormatter;
}

/** The `runtime` of a {@link remoteForm} whose refinements and command need the services `R`. */
export interface WithRuntime<R> {
  readonly runtime: RemoteRuntime<R>;
}

/** The `runtime` of a {@link remoteForm} that needs no services: none. */
export interface NoRuntime {
  readonly runtime?: never;
}

/** An encoded form value as SvelteKit types what a remote form posts. */
type Posted<T> =
  T extends ReadonlyArray<infer Item>
    ? Array<Posted<Item>>
    : T extends string | number | boolean | File
      ? T
      : T extends object
        ? { -readonly [K in keyof T]: Posted<T[K]> }
        : Extract<T, undefined>;

/** The input of the remote form of a builder over `F`: its fields, encoded. */
export type RemoteInput<F extends FormFields> = Extract<
  Posted<FormBuilder.Encoded<F>>,
  RemoteFormInput
>;

/** What a request came to: the command's output, or issues to show on the form. */
type Outcome<O> = Result.Result<O, ReadonlyArray<Issues.FormIssue>>;

/** Stop with SvelteKit's `invalid`, which reports `issues` on the form. */
const refuse = (issues: ReadonlyArray<Issues.FormIssue>): never =>
  invalid(...Arr.map(issues, ({ path, message }) => ({ path: [...path], message })));

/**
 * `form` over any input. SvelteKit's own type refuses a boolean that isn't
 * optional, since an unticked checkbox posts nothing; {@link standardSchema}
 * reads that as `false`.
 */
function formOver<I extends RemoteFormInput, A, O>(
  schema: StandardSchema<I, A>,
  handle: (values: A) => Promise<O>,
): RemoteForm<I, O>;
function formOver<O>(
  schema: StandardSchema<{ [key: string]: string }, { readonly [key: string]: string }>,
  handle: (values: { readonly [key: string]: string }) => Promise<O>,
) {
  return form(schema, handle);
}

const withoutServices: RemoteRuntime<never> = {
  run: () => ({ runPromiseExit: (effect, options) => Effect.runPromiseExit(effect, options) }),
};

/** The runtime given; only {@link remoteForm}'s overload for a form that needs no services leaves it out. */
function runtimeOf<R>(runtime?: RemoteRuntime<R>): RemoteRuntime<R>;
function runtimeOf(runtime: RemoteRuntime<never> = withoutServices): RemoteRuntime<never> {
  return runtime;
}

/**
 * A SvelteKit remote form over `builder`. A post is decoded with the builder's
 * schema and checked by its `refineEffect` refinements, then `run` gets the
 * decoded values. What is wrong with it, a recognised failure of `run`
 * included, is reported on the fields: read it with `fields.x.issues()`, or
 * from the store.
 *
 * @example
 * ```ts
 * // src/routes/posts/posts.remote.ts
 * import { remoteForm } from "@thomasfosterau/effect-forms-svelte/kit/RemoteForm";
 * import { posts } from "#lib/server/posts";
 * import { post } from "./post";
 *
 * export const createPost = remoteForm(post, (values) => posts.create(values));
 * ```
 */
export function remoteForm<F extends FormFields, O, E = never>(
  builder: FormBuilder.FormBuilder<F>,
  run: RemoteCommand<FormBuilder.Values<F>, O, E>,
  options?: RemoteFormOptions<E> & NoRuntime,
): RemoteForm<RemoteInput<F>, O>;
export function remoteForm<F extends FormFields, O, R, E = never>(
  builder: FormBuilder.FormBuilder<F, R>,
  run: RemoteCommand<FormBuilder.Values<F>, O, E, R>,
  options: RemoteFormOptions<E> & WithRuntime<R>,
): RemoteForm<RemoteInput<F>, O>;
export function remoteForm<F extends FormFields, O, R, E = never>(
  builder: FormBuilder.FormBuilder<F, R>,
  run: RemoteCommand<FormBuilder.Values<F>, O, E, R>,
  options: RemoteFormOptions<E> & Partial<WithRuntime<R>> = {},
): RemoteForm<RemoteInput<F>, O> {
  const { classify = jsonapiFailure, translateError = rethrow, validationFormat } = options;
  const runtime = runtimeOf(options.runtime);

  const command = (
    values: FormBuilder.Values<F>,
    event: RequestEvent,
  ): Effect.Effect<Outcome<O>, E | CommandRejected, R> =>
    toEffect(() => run(values, event)).pipe(
      Effect.map((output): Outcome<O> => Result.succeed(output)),
      Effect.catch((error) => {
        const thrown = error instanceof CommandRejected ? error.cause : error;
        const isKits = isHttpError(thrown) || isRedirect(thrown) || isValidationError(thrown);
        return Option.match(isKits ? Option.none() : classify(error), {
          onNone: () => Effect.fail(error),
          onSome: (failure) => Effect.succeed(Result.fail(issuesOf(failure))),
        });
      }),
    );

  const handle = async (values: FormBuilder.Values<F>): Promise<O> => {
    const event = getRequestEvent();
    const program = Effect.flatMap(FormBuilder.runAsyncRefinements(builder, values), (issues) =>
      Arr.isReadonlyArrayNonEmpty(issues)
        ? Effect.succeed(Result.fail(issues))
        : command(values, event),
    );
    const exit = await runtime
      .run(event)
      .runPromiseExit(program, { signal: event.request.signal })
      .finally(() => runtime.disposeAfterResponse?.(event));
    return Exit.isFailure(exit) ? translateError(exit.cause) : Result.getOrElse(exit.value, refuse);
  };

  return formOver<RemoteInput<F>, FormBuilder.Values<F>, O>(
    standardSchema(FormBuilder.buildSchema(builder), validationFormat),
    handle,
  );
}
