/**
 * Low-level validation helpers — decode a value through a schema and get back
 * the {@link FormErrors} tree (or the list of {@link FormIssue}s) instead of a
 * raised failure. `Form.make` is the high-level entry; these are for ad
 * hoc field- or value-level validation (e.g. a Svelte client validating a
 * single field on blur).
 *
 * The second half of the module is per-field validators: {@link
 * SyncFieldValidator} / {@link AsyncFieldValidator} (bundled as {@link
 * FieldValidators}) are the framework-neutral shape a reactive store attaches
 * to one field, mirroring TanStack Form's `validators.onChange(Async)` /
 * `onBlur(Async)`. {@link runSyncFieldValidator} runs one synchronously;
 * {@link runAsyncFieldValidator} builds the debounced Effect an async one
 * runs as — the store is responsible for forking it into a fiber per field
 * and interrupting the previous fiber on every new run (see that function's
 * docs for why that alone gives debounce + "latest wins" cancellation).
 *
 * @module effect-forms/Validate
 */

import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import type * as Schema from "effect/Schema";
import type * as SchemaIssue from "effect/SchemaIssue";
import * as SchemaParser from "effect/SchemaParser";
import { type FormErrors, issuesToErrors } from "./Errors.ts";
import type { Focus } from "./Focus.ts";
import * as Path from "./Path.ts";
import {
  filterOutputToFormIssues,
  type FormIssue,
  type FormPath,
  type LeafFormatter,
  schemaIssuesToFormIssues,
} from "./Issues.ts";

/** The outcome of validating a value against a schema. */
export type ValidationResult<A> =
  | { readonly isValid: true; readonly data: A }
  | {
      readonly isValid: false;
      readonly errors: FormErrors;
      readonly issues: ReadonlyArray<FormIssue>;
    };

/**
 * A schema whose decoding needs no services, so it decodes synchronously at a
 * Promise or event-handler boundary with nothing to provide. Effect's own
 * `Schema.ConstraintDecoder<unknown>` (decoding services `never`), narrowed to
 * full schemas.
 */
export type ServiceFreeSchema = Schema.Top & Schema.ConstraintDecoder<unknown>;

/** The {@link ValidationResult} a decode failure folds into. */
const invalid = <A>(issue: SchemaIssue.Issue, format?: LeafFormatter): ValidationResult<A> => {
  const issues = schemaIssuesToFormIssues(issue, format);
  return { isValid: false, errors: issuesToErrors(issues), issues };
};

/**
 * Decode the form data tree `input` through `schema`, returning a
 * {@link ValidationResult} on the success channel (decode failures become
 * `isValid: false`, not an Effect failure). Decoding-service requirements
 * propagate on the `R` channel.
 */
export function validateValue<S extends Schema.Top>(
  schema: S,
  input: Path.FormValue,
  format?: LeafFormatter,
): Effect.Effect<ValidationResult<S["Type"]>, never, S["DecodingServices"]> {
  return SchemaParser.decodeEffect(schema, { errors: "all" })(input).pipe(
    Effect.match({
      onSuccess: (data): ValidationResult<S["Type"]> => ({ isValid: true, data }),
      onFailure: (issue) => invalid<S["Type"]>(issue, format),
    }),
  );
}

/**
 * Synchronous {@link validateValue} for a {@link ServiceFreeSchema} — the
 * common case for plain form schemas. A schema that needs a decoding service
 * is a type error here; validate it with the Effect-returning
 * {@link validateValue}. It decodes through `SchemaParser.decodeResult`,
 * Schema's own synchronous adapter: a decode failure becomes `isValid: false`,
 * and a defect or async decoding work throws.
 */
export function validateValueSync<S extends ServiceFreeSchema>(
  schema: S,
  input: Path.FormValue,
  format?: LeafFormatter,
): ValidationResult<S["Type"]> {
  return Result.match(SchemaParser.decodeResult(schema, { errors: "all" })(input), {
    onSuccess: (data): ValidationResult<S["Type"]> => ({ isValid: true, data }),
    onFailure: (issue) => invalid<S["Type"]>(issue, format),
  });
}

/**
 * A synchronous per-field validator — TanStack Form's `validators.onChange` /
 * `onBlur` shape. Sees the field's decoded value and returns a {@link
 * Schema.FilterOutput} (`undefined` / `true` to pass, a message / issue /
 * list to fail), the same vocabulary a schema `check` or a {@link
 * module:effect-forms/FormBuilder} `refine` predicate uses.
 */
export type SyncFieldValidator<A> = (value: A) => Schema.FilterOutput;

/**
 * An asynchronous per-field validator — TanStack Form's `onChangeAsync` /
 * `onBlurAsync`. An Effect (not a `Promise`) so its `R` channel can demand
 * services (an API client, a cache) the way a {@link
 * module:effect-forms/FormBuilder} `refineEffect` refinement does; a caller
 * running this client-side supplies `R` via a `Layer` / runtime, or keeps it
 * `never` for a plain `fetch`-based check.
 */
export type AsyncFieldValidator<A, R = never> = (
  value: A,
) => Effect.Effect<Schema.FilterOutput, never, R>;

/**
 * The validators one field declares, mirroring TanStack Form's per-field
 * `validators` option. `asyncDebounce` (default `0`, meaning no debounce)
 * governs both async variants; see {@link runAsyncFieldValidator} for how the
 * debounce and cancellation actually work.
 */
export interface FieldValidators<A, R = never> {
  readonly onChange?: SyncFieldValidator<A>;
  readonly onBlur?: SyncFieldValidator<A>;
  readonly onChangeAsync?: AsyncFieldValidator<A, R>;
  readonly onBlurAsync?: AsyncFieldValidator<A, R>;
  readonly asyncDebounce?: Duration.Input;
}

/**
 * Run a {@link SyncFieldValidator}, folding its {@link Schema.FilterOutput}
 * into {@link FormIssue}s (empty on success). Total — a sync field validator
 * cannot fail the Effect error channel.
 */
export function runSyncFieldValidator<A>(
  validator: SyncFieldValidator<A>,
  value: A,
): ReadonlyArray<FormIssue> {
  return filterOutputToFormIssues(validator(value));
}

/**
 * Build the Effect an {@link AsyncFieldValidator} run is: sleep `debounce`
 * (a no-op at `0`, the default), then run `validator` and fold its output
 * into {@link FormIssue}s.
 *
 * The debounce is a plain {@link Effect.sleep}, so it rides Effect's `Clock`
 * — deterministic and instantly-advanceable under `TestClock` in tests, real
 * time otherwise (no `setTimeout` bookkeeping for a caller to manage).
 * "Latest wins" falls out of ordinary fiber interruption: a caller re-running
 * this on every keystroke forks a fresh fiber per call and interrupts the
 * previous one before forking the next — interrupting mid-sleep skips the
 * validator entirely (a true debounce, not just a discarded stale result),
 * and interrupting mid-validator aborts whatever the validator was doing
 * (e.g. an in-flight `fetch` wrapped as an Effect).
 */
export function runAsyncFieldValidator<A, R>(
  validator: AsyncFieldValidator<A, R>,
  value: A,
  debounce: Duration.Input = 0,
): Effect.Effect<ReadonlyArray<FormIssue>, never, R> {
  return Effect.gen(function* () {
    if (Duration.toMillis(debounce) > 0) yield* Effect.sleep(debounce);
    const output = yield* validator(value);

    return filterOutputToFormIssues(output);
  });
}

/** Which trigger a {@link FieldValidators} sync/async pair reacts to. */
export type FieldTrigger = "change" | "blur";

/** The validator(s) (if any) that apply for one field trigger — see {@link resolveFieldTrigger}. */
export interface ResolvedFieldTrigger<A, R = never> {
  /** The sync validator registered for the trigger, if any. */
  readonly sync: Option.Option<SyncFieldValidator<A>>;
  /** The async validator registered for the trigger, if any. */
  readonly async: Option.Option<AsyncFieldValidator<A, R>>;
  readonly asyncDebounce: Duration.Input;
}

/**
 * Pick `validators`' sync/async pair for `trigger` (TanStack's `onChange` /
 * `onBlur` vs `onChangeAsync` / `onBlurAsync`). A reactive store calls this
 * once per trigger instead of repeating the trigger ternary at each call
 * site — the pure decision half of what {@link module:effect-forms-svelte/FormStore}'s
 * field-trigger dispatch runs.
 */
export function resolveFieldTrigger<A, R = never>(
  trigger: FieldTrigger,
  validators?: FieldValidators<A, R>,
): ResolvedFieldTrigger<A, R> {
  return {
    sync: Option.fromUndefinedOr(trigger === "change" ? validators?.onChange : validators?.onBlur),
    async: Option.fromUndefinedOr(
      trigger === "change" ? validators?.onChangeAsync : validators?.onBlurAsync,
    ),
    asyncDebounce: validators?.asyncDebounce ?? 0,
  };
}

/**
 * One trigger's validator runs for a {@link BoundFieldValidators} field, as
 * {@link BoundFieldValidators.resolve} answers them: the sync validator's
 * issues (already run), and the async validator's debounced run, each `None`
 * when no such validator is registered or the field's focus finds no value.
 */
export interface FieldRun<R = never> {
  /** The sync validator's issues for the trigger. */
  readonly sync: Option.Option<ReadonlyArray<FormIssue>>;
  /** The async validator's run for the trigger (its debounce included). */
  readonly async: Option.Option<Effect.Effect<ReadonlyArray<FormIssue>, never, R>>;
}

/**
 * A field's {@link FieldValidators} bound to the {@link Focus} they validate,
 * built by {@link on}. The value's type stays inside: a reactive store holds
 * these for fields of different types side by side, keyed by `path`, and
 * runs one against its whole data `S`.
 */
export interface BoundFieldValidators<S, R = never> {
  /** The validated field's path (its error-tree address). */
  readonly path: FormPath;
  /** The runs that apply for `trigger`, against the field's current value in `data`. */
  readonly resolve: (trigger: FieldTrigger, data: S) => FieldRun<R>;
}

/**
 * Bind `validators` to the field `focus` names. Each validator receives the
 * field's value as the focus types it (`V`), read from the form data at run
 * time; a focus that finds no value (an array item that no longer exists)
 * runs nothing.
 *
 * @example
 * ```ts
 * import { Focus, Validate } from "@thomasfosterau/effect-forms"
 * import * as Option from "effect/Option"
 *
 * type Signup = { readonly username: string }
 * const username = Validate.on(Focus.root<Signup>().key("username"), {
 *   onChange: (value) => value.length >= 3 || "At least 3 characters",
 * })
 *
 * const run = username.resolve("change", { username: "ab" })
 * console.log(Option.getOrElse(run.sync, () => [])) // [{ path: [], message: "At least 3 characters" }]
 * ```
 */
export function on<S, V, R = never>(
  focus: Focus<S, V>,
  validators: FieldValidators<V, R>,
): BoundFieldValidators<S, R> {
  const field = Path.toString(focus.path);
  return {
    path: focus.path,
    resolve: (trigger, data) => {
      const resolved = resolveFieldTrigger(trigger, validators);
      return Option.match(focus.getOption(data), {
        onNone: (): FieldRun<R> => ({ sync: Option.none(), async: Option.none() }),
        onSome: (value): FieldRun<R> => ({
          sync: Option.map(resolved.sync, (validator) => runSyncFieldValidator(validator, value)),
          async: Option.map(resolved.async, (validator) =>
            runAsyncFieldValidator(
              // Inside the debounce, so the span times the validator alone.
              (current: V) =>
                Effect.withSpan(validator(current), "effect-forms/Validate.asyncFieldValidator", {
                  attributes: { "form.field": field, "form.trigger": trigger },
                }),
              value,
              resolved.asyncDebounce,
            ),
          ),
        }),
      });
    },
  };
}
