/**
 * Where a form action's or a remote form's Effects run. Internal to `/kit`;
 * the types are exported from the modules whose options name them.
 *
 * @module effect-forms-svelte/kit/Runtime
 */

import type { RequestEvent } from "@sveltejs/kit";
import * as Effect from "effect/Effect";
import type * as Exit from "effect/Exit";

/** Whatever runs Effects that need the services `R`: a `ManagedRuntime<R, …>` is one. */
export interface EffectRunner<in R> {
  readonly runPromiseExit: <A, E>(
    effect: Effect.Effect<A, E, R>,
    options?: Effect.RunOptions,
  ) => Promise<Exit.Exit<A, unknown>>;
}

/**
 * Where the Effects of a request run: an `effect-sveltekit`
 * `RequestRuntimeProvider` (what `RemoteFunction.withRuntime` takes), or
 * `{ run: () => runtime }` over a `ManagedRuntime` of your own.
 */
export interface RequestRuntime<in R> {
  readonly run: (event: RequestEvent) => EffectRunner<R>;
  /** Called once the request's work is done. */
  readonly disposeAfterResponse?: (event: RequestEvent) => void;
}

/** The `runtime` option of a form or command that needs services. */
export interface WithRuntime<Runtime> {
  /** Runs validation and the command, with its services, tracer and loggers. */
  readonly runtime: Runtime;
}

/** The `runtime` option of a form and command that need no services: none. */
export interface NoRuntime {
  readonly runtime?: never;
}

const defaultRunner: EffectRunner<never> = {
  runPromiseExit: (effect, options) => Effect.runPromiseExit(effect, options),
};

/** The runner given; the overloads let only a form that needs no services leave it out. */
export function effectRunner<R>(runner?: EffectRunner<R>): EffectRunner<R>;
export function effectRunner(runner: EffectRunner<never> = defaultRunner): EffectRunner<never> {
  return runner;
}

/** {@link effectRunner}, for a {@link RequestRuntime}. */
export function requestRuntime<R>(runtime?: RequestRuntime<R>): RequestRuntime<R>;
export function requestRuntime(
  runtime: RequestRuntime<never> = { run: () => defaultRunner },
): RequestRuntime<never> {
  return runtime;
}

/** Do `work` on the runner of `event`'s request, then tell the runtime it is done. */
export const onRequest = <R, A>(
  runtime: RequestRuntime<R>,
  event: RequestEvent,
  work: (runner: EffectRunner<R>) => Promise<A>,
): Promise<A> => work(runtime.run(event)).finally(() => runtime.disposeAfterResponse?.(event));
