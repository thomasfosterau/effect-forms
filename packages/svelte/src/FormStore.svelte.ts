/**
 * The reactive Svelte 5 form store. {@link createForm} binds a schema to a
 * rune-backed {@link FormStore}, seeded from defaults or hydrated from a
 * server {@link FormState}. `errors` merges server and client error trees
 * ({@link Errors.SourcedErrors}): a field's change clears only its own server
 * error. The form's behaviour is the core's {@link
 * module:effect-forms/Controller}; the store owns the live `data`, reports its
 * changes to the controller, and projects the controller's state into runes.
 *
 * @module effect-forms-svelte/FormStore
 */

// fallow-ignore-file unused-class-member -- `FormStore` / `FieldHandle` members
// are the published store API, read by consumers' Svelte templates and
// scripts; nothing inside this repo is meant to call them.
import {
  Constraints,
  Controller,
  Errors,
  Field,
  Focus,
  Form,
  FormBuilder,
  Issues,
  Mode,
  Path,
  Result,
  State,
  Steps,
  Submission,
  Summary,
  Validate,
} from "@thomasfosterau/effect-forms";
import * as Array from "effect/Array";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as PubSub from "effect/PubSub";
import * as RcRef from "effect/RcRef";
import * as Record from "effect/Record";
import type * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { tick, untrack } from "svelte";
import { type Attachment, createAttachmentKey } from "svelte/attachments";
import type { HTMLInputTypeAttribute } from "svelte/elements";
import { validateField } from "./ClientValidate.ts";
import { detachedData } from "./DetachedData.svelte.ts";
import {
  type FormUpdate,
  isActionResponse,
  objectToEntries,
  objectToFormData,
  parseActionResult,
} from "./EnhanceCore.ts";
import {
  firstInvalid,
  type FocusOnError,
  moveTo,
  type ScrollToError,
  summaryOf,
} from "./ErrorFocus.ts";
import {
  aroundSubmit,
  type Control,
  issueOf,
  namedControls,
  type ValidityMessages,
  type ValidityReport,
} from "./Validity.ts";
import {
  plainName,
  type RemoteForm,
  type RemoteInput,
  remoteErrors,
  remoteId,
  remoteName,
  type RemoteSubmission,
  standardSchema,
  withPosted,
} from "./Remote.ts";
import { dispatchChange, type FieldListener, type FormListeners } from "./Listeners.ts";
import { computeTainted, isAnyTainted, isTaintedAt, type TaintedFields } from "./Tainted.ts";

// Terse local aliases onto the namespaced core exports (the public API is
// `import { Form, State, … } from "@thomasfosterau/effect-forms"`).
type FormActionResult<A, Message = unknown> = Result.FormActionResult<A, Message>;
type FormErrors = Errors.FormErrors;
type FormPath = Issues.FormPath;
type FormIssue = Issues.FormIssue;
type FormState<A, Message = unknown> = State.FormState<A, Message>;
type InputConstraint = Constraints.InputConstraint;
type InputConstraints = Constraints.InputConstraints;
type LeafFormatter = Issues.LeafFormatter;
export type { RemoteFields, RemoteForm, RemoteSubmission, RemoteWiring } from "./Remote.ts";
/** How a form validates (and optionally auto-submits, and revalidates after a post) as the user types. */
export type FormMode = Mode.FormMode;
/** A field's sync / async validators — see {@link module:effect-forms/Validate}. */
export type FieldValidators<A, R = never> = Validate.FieldValidators<A, R>;
type SubmissionFailed = Submission.SubmissionFailed;
const { mergeSourced, noErrors } = Errors;
const { submissionFailed } = Submission;
const { getAt } = Path;
const makeForm = Form.make;

/** `T` with its `readonly` modifiers dropped, for building an options object field by field. */
type Mutable<T> = { -readonly [K in keyof T]: T[K] };

/**
 * A builder's `refineEffect` refinements as a whole-form client-side
 * validator — see the core's {@link Controller.FormRefinements}.
 */
export type FormRefinements<R> = Controller.FormRefinements<R>;

/** The {@link FormRefinements} of a builder — see the core's {@link Controller.refinementsOf}. */
export const refinementsOf = Controller.refinementsOf;

/**
 * Where a store method reads or writes: a {@link Focus} into the store's data
 * `A`, or a function building one from the store's {@link FormStore.root}
 * (`(o) => o.key("author").key("name")`).
 */
export type At<A, V> = Focus.Focus<A, V> | ((root: Focus.Lens<A, A>) => Focus.Focus<A, V>);

/** An {@link At} that always finds its value: a {@link Focus.Lens}, or a function building one. */
export type LensAt<A, V> = Focus.Lens<A, V> | ((root: Focus.Lens<A, A>) => Focus.Lens<A, V>);

/** Resolve an {@link At} (or {@link LensAt}) against `root`. */
function resolveAt<A, V>(at: LensAt<A, V>, root: Focus.Lens<A, A>): Focus.Lens<A, V>;
function resolveAt<A, V>(at: At<A, V>, root: Focus.Lens<A, A>): Focus.Focus<A, V>;
function resolveAt<A, V>(at: At<A, V>, root: Focus.Lens<A, A>): Focus.Focus<A, V> {
  return Predicate.isFunction(at) ? at(root) : at;
}

/** Per-field state exposed on a {@link FieldHandle}, mirroring TanStack Form's field meta. */
export interface FieldMeta {
  /** Changed at some point, or blurred (TanStack: `isTouched = isDirty || isBlurred`). */
  readonly isTouched: boolean;
  /** Has lost focus at least once — distinct from {@link isTouched}. */
  readonly isBlurred: boolean;
  /**
   * Was changed away from its default value at some point, via `field.value =
   * …` (or another {@link FormStore} write method). Persistent: unlike {@link
   * isDefaultValue}, this does not flip back to `false` if the value is later
   * reverted to the default — only {@link FormStore.reset} clears it.
   */
  readonly isDirty: boolean;
  /** Whether the current value is (still, or again) equal to the field's default. */
  readonly isDefaultValue: boolean;
  /**
   * Where the field's validation stands, by its own messages, shown or not:
   * `NotValidated` until something judges the current value, `Validating`
   * while its async validators run, then `Valid` or `Invalid`.
   */
  readonly status: Controller.FieldStatus;
}

/** The attributes {@link FieldHandle.attrs} answers, for one input. */
export interface FieldAttributes extends Omit<InputConstraint, "type"> {
  readonly id: string;
  readonly name: string;
  readonly type?: HTMLInputTypeAttribute;
  /** Present while the field shows an error. */
  readonly "aria-invalid"?: "true";
  /** The id of the element listing the field's messages: {@link FieldHandle.errorsId}. */
  readonly "aria-describedby": string;
  readonly onblur: () => void;
}

/**
 * The slice of a {@link FormStore} over data `A` a {@link FieldHandle} reads
 * and writes through. Independent of the store's other type parameters, so
 * every `FormStore` over `A` is one as it stands.
 */
export type FieldHost<A extends Path.FormValue> = Pick<
  FormStore<Validate.ServiceFreeSchema, A>,
  | "get"
  | "set"
  | "errorsAt"
  | "visibleErrorsAt"
  | "constraintAt"
  | "isTouchedAt"
  | "isDirtyAt"
  | "isDefaultValueAt"
  | "statusAt"
  | "validityAt"
  | "handleBlur"
  | "nameAt"
> & {
  /** The form's id, which prefixes its field ids. */
  readonly id: string;
};

/**
 * A typed, reactive handle to one field, returned by {@link FormStore.field}.
 * Bundles everything a single input needs — `{...field.attrs("text")}`,
 * `bind:value={field.value}`, `field.visibleErrors` under `field.errorsId`,
 * `field.meta` — instead of wiring each by hand. The
 * field is named by a {@link Focus.Lens} into the store's data `A`, so
 * `value` is the field's own type `V`.
 */
export class FieldHandle<A extends Path.FormValue, V> {
  readonly #store: FieldHost<A>;
  readonly #focus: Focus.Lens<A, V>;
  /** The `name` of an input that posts the field as text — see {@link FormStore.nameAt}. {@link FieldHandle.attrs} names one by its type. */
  readonly name: string;
  /** The input's `id`: the form's id and the field's path, the same on the server and in the browser. */
  readonly id: string;
  /** The `id` for the element listing this field's messages, which the input's `aria-describedby` names. */
  readonly errorsId: string;

  /** A handle on `focus` in `store`; {@link FormStore.field} builds these. */
  constructor(store: FieldHost<A>, focus: Focus.Lens<A, V>) {
    this.#store = store;
    this.#focus = focus;
    this.name = store.nameAt(focus);
    this.id = Summary.fieldId(store.id, focus.path);
    this.errorsId = Summary.errorsId(store.id, focus.path);
  }

  /** The field's current value. Assignable — `bind:value={field.value}` works. */
  get value(): V {
    return this.#store.get(this.#focus);
  }

  set value(next: V) {
    this.#store.set(this.#focus, next);
  }

  /** All messages currently attached to this field. */
  get errors(): readonly string[] {
    return this.#store.errorsAt(this.#focus);
  }

  /** This field's messages, gated by the form's validation mode (see {@link FormStore.shouldShowError}). */
  get visibleErrors(): readonly string[] {
    return this.#store.visibleErrorsAt(this.#focus);
  }

  /** Native validation attributes for this field — spread onto the `<input>`. */
  get constraints(): InputConstraint {
    return this.#store.constraintAt(this.#focus);
  }

  /**
   * Every attribute this field's input needs, to spread onto it: `id`,
   * `name`, `type`, the native {@link constraints}, the blur handler, and the
   * ARIA attributes that tie it to its messages. `aria-invalid` follows {@link
   * visibleErrors}, so an untouched field isn't announced as wrong. Without
   * `type`, it is the one the schema suggests, if any (see {@link
   * Constraints.InputConstraint}).
   *
   * A checkbox is `required` only where the schema says it must be ticked. The
   * options of a radio group share the field, so give each its own `id` after
   * the spread.
   */
  attrs(type?: HTMLInputTypeAttribute): FieldAttributes {
    const { type: derived, ...constraints } = this.constraints;
    const inputType = type ?? derived;
    const attributes: Mutable<FieldAttributes> = {
      id: this.id,
      name: this.#store.nameAt(this.#focus, inputType),
      "aria-describedby": this.errorsId,
      onblur: this.handleBlur,
    };
    if (inputType !== undefined) attributes.type = inputType;
    if (Array.isReadonlyArrayNonEmpty(this.visibleErrors)) attributes["aria-invalid"] = "true";
    // Constraints for some other input would make ticking the box compulsory.
    const isOverridden = inputType === "checkbox" && derived !== "checkbox";
    return isOverridden ? attributes : { ...constraints, ...attributes };
  }

  /**
   * An attachment tying this field's errors to the browser's own validation
   * of its input — `{@attach field.validity}`. See {@link FormStore.validity},
   * which does the same for every input of a form.
   */
  get validity(): Attachment<Control> {
    return this.#store.validityAt(this.#focus);
  }

  /** This field's {@link FieldMeta}. */
  get meta(): FieldMeta {
    const isBlurred = this.#store.isTouchedAt(this.#focus);
    const isDirty = this.#store.isDirtyAt(this.#focus);
    return {
      isTouched: isBlurred || isDirty,
      isBlurred,
      isDirty,
      isDefaultValue: this.#store.isDefaultValueAt(this.#focus),
      status: this.#store.statusAt(this.#focus),
    };
  }

  /** Mark this field blurred — see {@link FormStore.handleBlur}. */
  handleBlur = (): void => {
    this.#store.handleBlur(this.#focus);
  };
}

/** Transport: turn a submission into a {@link FormActionResult}. Defaults to `fetch`. */
export type SubmitFn<A, Message> = (
  body: FormData,
  action: string,
  form: HTMLFormElement,
) => Promise<FormActionResult<A, Message>>;

/** The submission passed to an {@link FormOptions.onSubmit} handler. */
export interface Submission<A, Message> {
  /** The current (reactive) form data. */
  readonly data: A;
  /** The multipart body that would be posted. */
  readonly formData: FormData;
  /** The form element being submitted. */
  readonly form: HTMLFormElement;
  /**
   * The submit button that triggered this submission (its `name`/`value` is
   * already folded into {@link Submission.formData}, matching native
   * `new FormData(form, submitter)` semantics), or `Option.none()` for an
   * auto-submit (no button was clicked).
   */
  readonly submitter: Option.Option<HTMLElement>;
  /** Abort the submission entirely (no network request, no result applied). */
  readonly cancel: () => void;
  /**
   * Resolve the submission with a result computed in JS (e.g. via an API
   * client), instead of letting the default network POST run. The result is
   * applied to the store exactly as a server response would be.
   */
  readonly resolve: (result: FormActionResult<A, Message>) => void;
}

/** `files` as the `FileList` an input takes, or `null` where there is none to build (on a server). */
const toFileList = (files: ReadonlyArray<File>): HTMLInputElement["files"] => {
  if (Predicate.isUndefined(globalThis.DataTransfer)) return null;
  const transfer = new DataTransfer();
  files.forEach((file) => transfer.items.add(file));
  return transfer.files;
};

const isFile = <T>(value: T): value is T & File =>
  !Predicate.isUndefined(globalThis.File) && value instanceof File;

/**
 * `files` as a file field that has `held` holds them: a list where the field is
 * one, else the first of them, or `undefined` for none.
 */
function asFieldValue<V>(held: Option.Option<V>, files: ReadonlyArray<File>, isList: boolean): V;
function asFieldValue(
  held: Option.Option<Path.FormValue>,
  files: ReadonlyArray<File>,
  isList: boolean,
): Path.FormValue {
  return isList || Option.exists(held, Array.isArray) ? files : files[0];
}

/** How a {@link FilesHandle} reads and writes its field. */
interface FileAccess {
  readonly read: () => ReadonlyArray<File>;
  readonly write: (files: ReadonlyArray<File>) => void;
}

/**
 * The files of one field, returned by {@link FormStore.files}: bind `list` to
 * the input, and read or change `value`.
 *
 * ```svelte
 * <input {...attachments.attrs()} type="file" bind:files={files.list} />
 * {#each files.value as file, i}
 *   <button type="button" onclick={() => (files.value = files.value.toSpliced(i, 1))}>
 *     Remove {file.name}
 *   </button>
 * {/each}
 * ```
 */
export class FilesHandle {
  readonly #field: FileAccess;
  readonly #list: HTMLInputElement["files"] = $derived.by(() => toFileList(this.value));

  constructor(field: FileAccess) {
    this.#field = field;
  }

  /** The chosen files: none or one, for a field that holds a single file. */
  get value(): ReadonlyArray<File> {
    return this.#field.read();
  }

  set value(files: ReadonlyArray<File>) {
    this.#field.write([...files]);
  }

  /** The same files as the input's own `FileList`, for `bind:files`. */
  get list(): HTMLInputElement["files"] {
    return this.#list;
  }

  set list(files: HTMLInputElement["files"]) {
    this.value = Array.fromIterable(files ?? []);
  }
}

/** How a submission went through: `accepted` by the server, or `kept` on the device to send later. */
export type SentOutcome = "accepted" | "kept";

/** Options for {@link createForm}. */
export interface FormOptions<S extends Validate.ServiceFreeSchema, A, Message, R = never> {
  /** The schema to validate against in the browser (defaults to the bound schema). */
  readonly schema?: S;
  /**
   * When the form validates as the user types (and whether it auto-submits) —
   * see {@link module:effect-forms/Mode}. Defaults to `onSubmit`. `onChange` /
   * `onBlur` auto-validate the form; use {@link FormStore.shouldShowError} /
   * {@link FormStore.visibleErrorsAt} to gate display per field.
   */
  readonly mode?: FormMode;
  /**
   * The builder's field record, set automatically when {@link createForm} is
   * given a {@link FormBuilder}. A fallback for deriving a blank array item
   * when no `schema` is bound — with a schema, {@link FormStore.append} /
   * {@link FormStore.insertItem} resolve the item (at any nesting depth) by
   * walking the schema's AST instead.
   */
  readonly fields?: Field.FieldsRecord;
  /**
   * A whole-form async validator, set automatically when {@link createForm} is
   * given a {@link FormBuilder} with `refineEffect` refinements: it decodes the
   * form data through the builder's schema (as on the server) and runs the
   * refinements on the decoded values, whenever {@link FormStore.validate}
   * runs. While the data doesn't decode it reports no issues, and the field
   * errors say why. See {@link refinementsOf}.
   */
  readonly refinements?: FormRefinements<R>;
  /**
   * The form's steps, set automatically when {@link createForm} is given a
   * {@link FormBuilder} with some: see {@link FormStore.step}.
   */
  readonly steps?: Controller.StepValidation<R>;
  /** The action URL the form posts to (defaults to the current page's action). */
  readonly action?: string;
  /**
   * The SvelteKit remote form that takes the submission, or its `for(id)`
   * instance: `remoteForm` from `/kit/RemoteForm` makes one from the builder.
   * {@link FormStore.props} then posts to it, with and without JavaScript, and
   * its issues become the store's {@link FormStore.serverErrors}. A post the
   * schema refuses isn't sent. SvelteKit reads the inputs themselves, so each
   * needs the name the store gives it ({@link FieldHandle.attrs}, or
   * {@link FormStore.nameAt}).
   *
   * Unless one is given, the form's `id` comes from the remote form, so each
   * `for(id)` instance has its own.
   */
  readonly remote?: RemoteForm;
  /** Reset `data` back to the initial values after a successful submit. */
  readonly resetForm?: boolean;
  /** Warn (via `beforeunload`) when navigating away with unsaved changes. */
  readonly taintedMessage?: string | false;
  /** Milliseconds before an in-flight submission flips `delayed` to `true`. */
  readonly delayMs?: number;
  /** Override the message rendering used by client-side validation. */
  readonly validationFormat?: LeafFormatter;
  /** Override how a submission is sent (default: `fetch` to the form's action). */
  readonly submit?: SubmitFn<A, Message>;
  /**
   * Per-field sync/async validators, each bound to its field's focus with
   * `Validate.on`, built from the store's root focus:
   * `validators: (o) => [Validate.on(o.key("username"), { onChange: … })]`.
   * A validator receives the field's value as the focus types it. See
   * {@link FormStore.setFieldValidators} to register one dynamically instead
   * (e.g. once an array item exists).
   */
  readonly validators?: (
    root: Focus.Lens<A, A>,
  ) => ReadonlyArray<Validate.BoundFieldValidators<A, R>>;
  /**
   * Services an async field validator or a builder's `refineEffect`
   * refinement needs on its `R` channel. Built on the first such run and
   * reused for the rest, then released when the form unmounts
   * ({@link FormStore.enhance}'s `destroy`); a later run builds it again. Required
   * exactly when `R` is not `never` (see {@link createForm}'s overloads).
   */
  readonly layer?: Layer.Layer<R>;
  /**
   * Handle the submission entirely in JS: given the current data, return the
   * {@link FormActionResult} to apply (e.g. by calling an API client). When set,
   * this runs instead of the network POST — the "handled using JS on the page"
   * path. `onSubmit`'s `cancel()` / `resolve()` still take precedence.
   */
  readonly handler?: (
    data: A,
  ) => FormActionResult<A, Message> | Promise<FormActionResult<A, Message>>;
  /**
   * Handle the submission in JS on the page. Receives the data + form, can
   * `cancel()` it or `resolve(result)` it directly; if it neither cancels nor
   * resolves, the default network POST runs.
   */
  readonly onSubmit?: (input: Submission<A, Message>) => void | Promise<void>;
  /** Called with the raw {@link FormActionResult} once the response is parsed. */
  readonly onResult?: (input: { readonly result: FormActionResult<A, Message> }) => void;
  /** Called with the computed {@link FormUpdate} before it is applied. */
  readonly onUpdate?: (input: {
    readonly update: FormUpdate<A, Message>;
    readonly result: FormActionResult<A, Message>;
  }) => void;
  /** Called after the update has been applied to the store. */
  readonly onUpdated?: (input: {
    readonly form: { readonly data: A; readonly errors: FormErrors; readonly isValid: boolean };
  }) => void;
  /**
   * Called each time a submission has gone through, after {@link resetForm}
   * applies: once the server accepted it, or once `/kit`'s `enhanceForm` kept
   * it on the device (see {@link FormStore.sent}).
   */
  readonly onSent?: (outcome: SentOutcome) => void;
  /** Called on an unexpected (non-user-fixable) error. */
  readonly onError?: (input: { readonly error: string }) => void;
  /** Called on a redirect result (default: `window.location.assign`). */
  readonly onRedirect?: (input: { readonly location: string }) => void;
  /**
   * Field- and form-level listeners (onMount / onChange / onBlur) — see
   * {@link module:effect-forms-svelte/Listeners}. Fire independent of
   * `mode`'s validation, and tear down with {@link FormStore.enhance}'s
   * `destroy`.
   */
  readonly listeners?: FormListeners;
  /**
   * Where focus goes when a submission fails: the first invalid field in the
   * document (the default), the element carrying {@link
   * FormStore.summaryProps}, or `false` to leave it alone. Applies to a
   * submission the server rejected and to one `onSubmit` cancelled because
   * {@link FormStore.validate} found errors, never to an auto-submit.
   */
  readonly focusOnError?: FocusOnError;
  /**
   * How the page scrolls there: `"auto"` (the default, following CSS),
   * `"smooth"` (unless the user prefers reduced motion) or `false`. With
   * `focusOnError: false` it scrolls only if set.
   */
  readonly scrollToError?: ScrollToError;
  /**
   * What {@link FormStore.errorSummary} calls each field, by field name
   * (`author.name`, `tags[0]`). A field left out takes its schema's `title`
   * annotation, else its name.
   */
  readonly labels?: Readonly<Record<string, string>>;
  /**
   * What to say when the browser finds something wrong with an input
   * ({@link FormStore.validity}), in place of the English defaults.
   */
  readonly validityMessages?: Partial<ValidityMessages>;
}

/** The options a {@link FormStore} is constructed with: {@link FormOptions} with its `layer` supplied. */
export type StoreOptions<S extends Validate.ServiceFreeSchema, A, Message, R = never> = FormOptions<
  S,
  A,
  Message,
  R
> & { readonly layer: Layer.Layer<R> };

/** Run one of the caller's callbacks as a submission step: a throw fails the submission. */
const attempt = (run: () => void): Effect.Effect<void, SubmissionFailed> =>
  Effect.try({ try: run, catch: submissionFailed });

/**
 * The default submission: POST `body` to `action` with `Accept:
 * application/json` through Effect's `HttpClient` on the platform `fetch`,
 * and read the response as a {@link FormActionResult}. A body that isn't a
 * recognised action response becomes an `Error` result carrying the status;
 * only a transport failure fails the Effect, with the rejection `fetch`
 * itself raised (its `TypeError`, say) rather than the client's wrapper.
 */
const defaultSubmit = <A, Message>(
  body: FormData,
  action: string,
): Effect.Effect<FormActionResult<A, Message>, SubmissionFailed, HttpClient.HttpClient> =>
  HttpClient.execute(
    HttpClientRequest.post(action).pipe(
      HttpClientRequest.acceptJson,
      HttpClientRequest.bodyFormData(body),
    ),
  ).pipe(
    Effect.flatMap((response) =>
      Effect.match(response.json, {
        onSuccess: (parsed): FormActionResult<A, Message> =>
          isActionResponse<A, Message>(parsed)
            ? parseActionResult(parsed, response.status)
            : { _tag: "Error", status: response.status, message: "Unrecognised form response" },
        onFailure: (): FormActionResult<A, Message> => ({
          _tag: "Error",
          status: response.status,
          message: "Request failed",
        }),
      }),
    ),
    Effect.mapError((error) =>
      submissionFailed(
        Predicate.isTagged(error.reason, "TransportError") ? (error.reason.cause ?? error) : error,
      ),
    ),
    // The `fetch` in place at submit time, as a direct call would use (the
    // layer's default captures the first one it sees), and no `b3` /
    // `traceparent` headers: they would make a cross-origin action preflight.
    Effect.provideService(FetchHttpClient.Fetch, globalThis.fetch),
    Effect.provideService(HttpClient.TracerPropagationEnabled, false),
  );

/**
 * Where every store runs its controller and its default POST: `HttpClient` on
 * the platform `fetch`. Kept apart from a store's own services, so an
 * `HttpClient` the caller's `layer` gives its validators never redirects the
 * POST.
 */
const storeRuntime = ManagedRuntime.make(FetchHttpClient.layer);

/** The `<form>` attribute that lets its file inputs post; empty for a form with none. */
export interface FormEncoding {
  readonly enctype?: "multipart/form-data";
}

/**
 * The spreadable `<form>` attributes {@link FormStore.props} answers: the
 * `post` method, the configured `action` (when one is set), and the
 * progressive-enhancement submit handler under a Svelte attachment key.
 */
export interface FormProps extends FormEncoding {
  readonly method: "post";
  readonly action?: string;
  readonly [attachmentKey: symbol]: Attachment<HTMLFormElement>;
}

/** The attributes of the error summary element: {@link FormStore.summaryProps}. */
export interface SummaryProps {
  readonly id: string;
  readonly tabindex: -1;
  readonly role?: "alert";
}

/** The attributes of one hidden input: {@link FormStore.stepInputs}. */
export interface HiddenInput {
  readonly type: "hidden";
  readonly name: string;
  readonly value: string;
}

/** The inputs a {@link FormStore.validity} attachment covers, and how each relates to a field. */
interface ValiditySource {
  readonly form: () => Option.Option<HTMLFormElement>;
  readonly controls: () => ReadonlyArray<Control>;
  readonly pathOf: (control: Control) => FormPath;
  /** The first visible error of each control's field, read now. */
  readonly errors: () => (control: Control) => Option.Option<string>;
}

/**
 * `initial` as the form of `remote`: with the id of that, and what it refused
 * where the page answers a post made without JavaScript.
 */
const boundTo = <A, Message>(
  initial: FormState<A, Message>,
  remote: Option.Option<RemoteForm>,
): FormState<A, Message> =>
  Option.match(remote, {
    onNone: () => initial,
    onSome: (form) => {
      const state = initial.id === "default" ? { ...initial, id: remoteId(form) } : initial;
      const errors = remoteErrors(form);
      return Errors.hasErrors(errors)
        ? {
            ...state,
            data: withPosted(state.data, form),
            errors,
            isPosted: true,
            isValid: false,
          }
        : state;
    },
  });

const hiddenInput = (name: string, value: string): HiddenInput => ({ type: "hidden", name, value });

/** A reactive form, returned by {@link createForm}. */
export class FormStore<
  S extends Validate.ServiceFreeSchema,
  A extends Path.FormValue,
  Message = unknown,
  R = never,
> {
  /** The reactive form data — bind inputs to its fields. */
  data: A;
  /** The current status message, if any. */
  message: FormState<A, Message>["message"] = $state();
  /** Native input constraints derived server-side. */
  constraints: InputConstraints = $state({});
  /** Whether a submission is in flight. */
  submitting = $state(false);
  /** Whether the in-flight submission has passed `delayMs`. */
  delayed = $state(false);
  /** Whether the current state came from a submission. */
  isPosted = $state(false);
  /** Whether the last validation/submit was valid. */
  isValid = $state(false);
  /**
   * How the last submission went through, for a message beside the form:
   * accepted by the server, or kept on the device to send later. `None`
   * before the first, and from the moment the next one starts.
   */
  sent: Option.Option<SentOutcome> = $state.raw(Option.none());
  /** How many times {@link FormStore.enhance}'s submit handler has actually attempted a submission. */
  submissionAttempts = $state(0);

  // The controller's state, projected slice by slice so a reader reruns only
  // when its slice changes. Each is an immutable value, hence `$state.raw`.
  #initial: A;
  #lastSubmitted: Option.Option<A> = $state.raw(Option.none());
  #clientErrors: FormErrors = $state.raw(noErrors);
  #serverErrors: FormErrors = $state.raw(noErrors);
  /** Blurred flags — see {@link FieldMeta.isBlurred}. */
  #touched: Readonly<Record<string, boolean>> = $state.raw({});
  /**
   * Persistent dirty flags — see {@link FieldMeta.isDirty}. Only writes made
   * through the store set them: mutating `data` directly
   * (`bind:value={form.data.x}`, bypassing {@link FormStore.field}) never does.
   */
  #dirtied: Readonly<Record<string, boolean>> = $state.raw({});
  #validating: Readonly<Record<string, number>> = $state.raw({});
  #verdicts: ReadonlyArray<Controller.Verdict> = $state.raw([]);
  /** Whether *any* validation (whole-form or per-field) has run yet — see {@link canSubmit}. */
  #hasValidated = $state(false);
  #step: Option.Option<string> = $state.raw(Option.none());
  #lastSubmitOutcome: Option.Option<"success" | "failure"> = $state.raw(Option.none());

  readonly id: string;
  readonly #options: StoreOptions<S, A, Message, R>;
  readonly #remote: Option.Option<RemoteForm>;
  readonly #mode: Mode.ParsedMode;
  readonly #attachmentKey = createAttachmentKey();
  /** The runtime of `options.layer`, held by each run that uses its services. */
  readonly #runtime: RcRef.RcRef<ManagedRuntime.ManagedRuntime<R, never>>;
  readonly #controller: Controller.FormController<A, Message>;
  /** The controller state last projected. */
  #projected: Controller.ControllerState<A, Message>;
  /** The controller's copy of what `data` holds: any other value there replaces `data`. */
  #handedOver: A;
  #isFollowing = false;
  #autoSubmitNode: Option.Option<HTMLFormElement> = Option.none();

  /** The runtime error tree behind {@link errors}: server errors merged with client errors. */
  readonly #mergedErrors: FormErrors = $derived(
    mergeSourced({ client: this.#clientErrors, server: this.#serverErrors }),
  );
  /**
   * The current nested error tree (server errors merged with client errors),
   * as the plain JSON `FormErrors` it is. Read one field's messages with
   * {@link errorsAt}, and the form-level ones with {@link formErrors}.
   */
  readonly errors: FormErrors = $derived(this.#mergedErrors);
  /** Client-side-sourced errors only (schema, per-field validators, `refineEffect`). */
  readonly clientErrors: FormErrors = $derived(this.#clientErrors);
  /** Server-sourced errors only (the last submission's response). */
  readonly serverErrors: FormErrors = $derived(this.#serverErrors);
  /**
   * The form-level messages: the ones attached to the form as a whole (the
   * error tree's root `_errors` — a 409, a rejected command, a cross-field
   * refinement on the root).
   */
  readonly formErrors: readonly string[] = $derived(
    Option.getOrElse(Errors.getError(this.#mergedErrors, []), () => []),
  );
  /**
   * Every visible field message with its field's id and label, in the schema's
   * field order: an error summary whose lines link to their inputs
   * (`href="#{fieldId}"`). The form-level messages are {@link formErrors}.
   * In a form with steps, it has those of the {@link step} on show.
   */
  readonly errorSummary: ReadonlyArray<Summary.Entry> = $derived.by(() => {
    const { schema, labels } = this.#options;
    const options: Mutable<Summary.SummaryOptions> = {
      id: this.id,
      isVisible: (path) => this.#isOnShow(path) && this.#showsErrorsAt(path),
    };
    if (schema !== undefined) options.schema = schema;
    if (labels !== undefined) options.labels = labels;
    return Summary.make(this.#mergedErrors, options);
  });
  /** The id of the step on show, in a form built with `FormBuilder.steps`; `undefined` in any other. */
  readonly step: FormState<A, Message>["step"] = $derived(Option.getOrUndefined(this.#step));
  /**
   * Whether submitting sends the form: at the last {@link step}, and always
   * without steps. Before it, a submission goes to the {@link next} step.
   */
  readonly isLastStep: boolean = $derived(
    Option.match(this.#step, {
      onNone: () => true,
      onSome: (id) => Steps.isLast(this.#steps, id),
    }),
  );
  /**
   * The hidden inputs a form with steps needs inside its `<form>`: the step on
   * show, and what the other steps' fields hold, since their inputs aren't
   * rendered. `{#each form.stepInputs as input (input.name)}<input {...input} />{/each}`.
   * A hidden input can't hold a file, so ask for those in the last step. Empty
   * without steps.
   */
  readonly stepInputs: ReadonlyArray<HiddenInput> = $derived.by(() =>
    Option.match(this.#step, {
      onNone: () => [],
      onSome: (id) => [
        hiddenInput(this.#inputName([Steps.fieldName]), id),
        ...Array.map(this.#entriesElsewhere(), ([name, value]) => this.#hiddenEntry(name, value)),
      ],
    }),
  );
  /** Whether any async field validator or `refineEffect` run is currently in flight. */
  readonly isValidating: boolean = $derived(!Record.isEmptyReadonlyRecord(this.#validating));
  /** Whether the form has ever been submitted (attempted). */
  readonly isSubmitted: boolean = $derived(this.submissionAttempts > 0);
  /** Whether the most recently *completed* submission succeeded. `false` before any submit completes. */
  readonly isSubmitSuccessful: boolean = $derived(
    Option.contains(this.#lastSubmitOutcome, "success"),
  );
  /**
   * Whether the submit button should be enabled: not mid-submit, not
   * mid-validation, and either nothing has been validated yet (a pristine
   * form isn't presumptively invalid — the server gets the first look) or the
   * last validation run said valid.
   */
  readonly canSubmit: boolean = $derived(
    !this.submitting && !this.isValidating && (!this.#hasValidated || this.isValid),
  );

  /**
   * `data` as the plain value the controller holds. Derived, so an event that
   * follows no write costs no copy, and the change watcher sees the very value
   * an edit handed over.
   */
  readonly #snapshot: A = $derived.by(() => this.#detachedData());
  /** The tainted-field tree, re-derived as `data` changes. */
  readonly tainted: TaintedFields = $derived.by(() => computeTainted(this.#initial, this.data));
  /** Whether any field has been changed since the form was seeded. */
  readonly isTainted: boolean = $derived(isAnyTainted(this.tainted));
  /** The tree of fields changed since the last submission (empty before any submit). */
  readonly changedSinceSubmit: TaintedFields = $derived.by(() =>
    Option.match(this.#lastSubmitted, {
      onNone: () => ({}),
      onSome: (lastSubmitted) => computeTainted(lastSubmitted, this.data),
    }),
  );
  /** Whether anything has changed since the last submission. */
  readonly hasChangedSinceSubmit: boolean = $derived(isAnyTainted(this.changedSinceSubmit));

  /**
   * Hydrate a store from `source`. `options.layer` provides the services
   * `R` its validators and refinements need; {@link createForm} supplies
   * `Layer.empty` when `R` is `never`.
   */
  constructor(source: FormState<A, Message>, options: StoreOptions<S, A, Message, R>) {
    this.#remote = Option.fromUndefinedOr(options.remote);
    const initial = boundTo(source, this.#remote);
    const seed = structuredClone(initial.data);
    this.data = $state(structuredClone(initial.data));
    this.id = initial.id;
    this.#options = options;
    this.#mode = Mode.parse(options.mode);
    // These scopes are never closed: `destroy` cancels what runs in the
    // controller's and releases the runtime, and the form may be mounted again.
    this.#runtime = storeRuntime.runSync(
      RcRef.make({
        acquire: Effect.acquireRelease(
          Effect.sync(() => ManagedRuntime.make(options.layer)),
          (runtime) => runtime.disposeEffect,
        ),
        idleTimeToLive: Duration.infinity,
      }).pipe(Scope.provide(Scope.makeUnsafe())),
    );
    this.#controller = storeRuntime.runSync(
      Controller.make<A, Message>(
        { ...initial, data: seed, errors: initial.errors ?? noErrors },
        this.#controllerOptions(options),
      ).pipe(Scope.provide(Scope.makeUnsafe())),
    );
    const state = SubscriptionRef.getUnsafe(this.#controller.state);
    this.#projected = state;
    this.#handedOver = seed;
    this.#initial = $state.raw(seed);
    this.#step = state.step;
    this.#serverErrors = state.errors.server;
    this.message = initial.message;
    // The `{ schema, defaults }` overload always arrives with `constraints`
    // already derived (via the core's `Form.make`); the `FormState`-hydration
    // overload's caller may not have supplied any, so derive from
    // `options.schema` here too — the two overloads must be symmetric.
    this.constraints =
      initial.constraints ??
      (options.schema ? Constraints.constraintsFromSchema(options.schema) : {});
    this.isPosted = initial.isPosted;
    this.isValid = initial.isValid;
    this.#hasValidated = state.hasValidated;
    this.#verdicts = state.verdicts;
  }

  /** The controller's options: the store's own, with the validators' services provided. */
  #controllerOptions(options: StoreOptions<S, A, Message, R>): Controller.ControllerOptions<A> {
    const { schema, mode, validationFormat, resetForm, delayMs } = options;
    const controllerOptions: Mutable<Controller.ControllerOptions<A>> = {
      ...this.#wholeFormOptions(options),
      validators: Array.map(options.validators?.(this.root) ?? [], (bound) =>
        this.#withServices(bound),
      ),
      onAutoSubmit: Effect.sync(() => {
        this.#project();
        this.#autoSubmit();
      }),
    };
    if (schema !== undefined) controllerOptions.schema = schema;
    if (mode !== undefined) controllerOptions.mode = mode;
    if (validationFormat !== undefined) controllerOptions.validationFormat = validationFormat;
    if (resetForm !== undefined) controllerOptions.resetForm = resetForm;
    if (delayMs !== undefined) controllerOptions.delay = Duration.millis(delayMs);
    return controllerOptions;
  }

  /** `effect` with the services of `options.layer`, which is built on the first such run. */
  #provided<T>(effect: Effect.Effect<T, never, R>): Effect.Effect<T> {
    return RcRef.get(this.#runtime).pipe(
      Effect.flatMap((runtime) => runtime.contextEffect),
      Effect.flatMap((services) => Effect.provide(effect, services)),
      Effect.scoped,
    );
  }

  /** The options that validate the form beyond its schema, with their services provided. */
  #wholeFormOptions({
    refinements,
    steps,
  }: StoreOptions<S, A, Message, R>): Pick<
    Controller.ControllerOptions<A>,
    "refinements" | "steps"
  > {
    if (steps === undefined) {
      return refinements === undefined
        ? {}
        : { refinements: (data) => this.#provided(refinements(data)) };
    }
    const { refinementIssues, ...validation } = steps;
    return {
      steps:
        refinementIssues === undefined
          ? validation
          : {
              ...validation,
              refinementIssues: (step, data) => this.#provided(refinementIssues(step, data)),
            },
    };
  }

  /** The form's steps, in order. */
  get #steps(): Steps.StepList {
    return this.#options.steps?.steps ?? [];
  }

  /** Whether the field at `path` is in the step on show; everything is, without steps. */
  #isOnShow(path: FormPath): boolean {
    const step = Steps.ofPath(this.#steps, path);
    return Option.isNone(step) || Option.contains(this.#step, step.value);
  }

  /** Whether `path` is a file field's, or runs through one (to a member of a file's descriptor). */
  #isInFileField(path: FormPath): boolean {
    return Array.some(
      path,
      (_, index) =>
        Constraints.constraintAt(this.constraints, Array.take(path, index + 1)).type === "file",
    );
  }

  /** What the fields outside the step on show hold, as they would post, files aside. */
  #entriesElsewhere(): ReadonlyArray<readonly [string, string]> {
    return Array.filter(objectToEntries(this.data), ([name]) => {
      const path = Path.fromString(name);
      return !this.#isOnShow(path) && !this.#isInFileField(path);
    });
  }

  /** `bound` with its async validators' services provided. */
  #withServices(bound: Validate.BoundFieldValidators<A, R>): Validate.BoundFieldValidators<A> {
    return {
      path: bound.path,
      resolve: (trigger, data) => {
        const run = bound.resolve(trigger, data);
        return { sync: run.sync, async: Option.map(run.async, (effect) => this.#provided(effect)) };
      },
    };
  }

  /** Dispatch `event` and project the state it leaves. */
  #dispatch(event: Controller.FieldEvent<A, Message>): void {
    this.#follow();
    storeRuntime.runSync(this.#controller.dispatch(event));
    this.#project();
  }

  /** From the first event on, project what the controller's own fibers change. */
  #follow(): void {
    if (this.#isFollowing) return;
    this.#isFollowing = true;
    const { pubsub } = this.#controller.state;
    storeRuntime.runFork(
      Effect.scoped(
        Effect.flatMap(PubSub.subscribe(pubsub), (changes) =>
          Effect.forever(
            Effect.andThen(
              PubSub.takeAll(changes),
              Effect.sync(() => this.#project()),
            ),
          ),
        ),
      ),
    );
  }

  /** Copy what changed in the controller's state into the runes. */
  #project(): void {
    const last = this.#projected;
    const next = SubscriptionRef.getUnsafe(this.#controller.state);
    if (next === last) return;
    this.#projected = next;
    if (next.data !== this.#handedOver) {
      this.#handedOver = next.data;
      this.data = structuredClone(next.data);
    }
    this.#initial = next.initial;
    this.#lastSubmitted = next.lastSubmitted;
    this.#clientErrors = next.errors.client;
    this.#serverErrors = next.errors.server;
    this.#touched = next.touched;
    this.#dirtied = next.dirtied;
    this.#validating = next.validating;
    this.#hasValidated = next.hasValidated;
    this.#verdicts = next.verdicts;
    this.#lastSubmitOutcome = next.lastSubmitOutcome;
    this.#step = next.step;
    this.#projectPublic(last, next);
  }

  /** The assignable members: one the app has set itself stays until the controller's changes. */
  #projectPublic(
    last: Controller.ControllerState<A, Message>,
    next: Controller.ControllerState<A, Message>,
  ): void {
    if (next.message !== last.message) this.message = Option.getOrUndefined(next.message);
    if (next.isValid !== last.isValid) this.isValid = next.isValid;
    if (next.isPosted !== last.isPosted) this.isPosted = next.isPosted;
    if (next.submitting !== last.submitting) this.submitting = next.submitting;
    if (next.delayed !== last.delayed) this.delayed = next.delayed;
    if (next.submissionAttempts !== last.submissionAttempts) {
      this.submissionAttempts = next.submissionAttempts;
    }
  }

  /** The live `data` as a plain value, recorded as what the controller is about to hold. */
  #handOver(): A {
    this.#handedOver = this.#snapshot;
    return this.#handedOver;
  }

  /**
   * Apply `edit` to the live `data`, then hand the controller the outcome. The
   * edit runs on the `$state` proxy itself, so the untouched rows keep their
   * identity (and their DOM).
   */
  #edit(edit: Controller.Edited<A>): void {
    const applied = edit.apply(this.data);
    if (Option.isNone(applied)) return;
    this.data = applied.value.data;
    const data = this.#handOver();
    this.#dispatch({ ...edit, apply: () => Option.some({ ...applied.value, data }) });
  }

  /** The `enctype` the form must post in to send its file inputs; empty for a form with none. */
  get encoding(): FormEncoding {
    return Constraints.hasFileInput(this.constraints) ? { enctype: "multipart/form-data" } : {};
  }

  /**
   * Spreadable attributes for the `<form>` element: `<form {...form.props}>`.
   * Sets `method="post"` (and `action`, if configured, and the {@link encoding}
   * that file inputs need) and attaches the
   * progressive-enhancement submit handler via a Svelte attachment.
   */
  get props(): FormProps {
    const action = Option.match(this.#remote, {
      onNone: () => this.#options.action,
      onSome: (remote) => remote.action,
    });
    const props: Mutable<FormProps> = {
      method: "post",
      ...this.encoding,
      [this.#attachmentKey]: this.#enhanceAttachment,
    };
    if (action !== undefined) props.action = action;
    return props;
  }

  /**
   * Spreadable attributes for the element that shows {@link errorSummary}:
   * `<div {...form.summaryProps}>`. They let {@link focusErrors} find and
   * focus it, and with `focusOnError: "summary"` make it an alert, announced
   * as it appears. Render it only while there is something to report.
   */
  get summaryProps(): SummaryProps {
    const props: SummaryProps = { id: `${this.id}-error-summary`, tabindex: -1 };
    return this.#options.focusOnError === "summary" ? { ...props, role: "alert" } : props;
  }

  /**
   * Once the page shows them, move the user to the visible errors as
   * `focusOnError` and `scrollToError` say, answering whether there was
   * somewhere to go. A failed submission does this by itself; call it after
   * reporting errors some other way ({@link setServerState}, say). `node` is
   * the `<form>`, by default the one {@link enhance} is on. When no field can
   * be focused, or no summary is rendered, the other is tried.
   */
  async focusErrors(node?: HTMLFormElement): Promise<boolean> {
    const { focusOnError = "first-invalid" } = this.#options;
    const { scrollToError = focusOnError === false ? false : "auto" } = this.#options;
    await tick();
    const form = Option.orElse(Option.fromUndefinedOr(node), () => this.#autoSubmitNode);
    if (Option.isNone(form)) return false;
    if (focusOnError === false && scrollToError === false) return false;
    const movement = { focus: focusOnError !== false, scroll: scrollToError };
    const field = firstInvalid(form.value, this.errorSummary, ({ name }) =>
      this.#inputName(Path.fromString(name)),
    );
    const summary = summaryOf(form.value, this.summaryProps.id);
    const found =
      focusOnError === "summary"
        ? Option.orElse(summary, () => field)
        : Option.orElse(field, () => summary);
    if (Option.isSome(found)) moveTo(found.value, movement);
    return Option.isSome(found);
  }

  /**
   * The focus on the whole of the form's data: the root every other focus is
   * built from (`form.root.key("author").key("name")`). A store method also
   * accepts a function of it (`(o) => o.key("author")`).
   */
  readonly root: Focus.Lens<A, A> = Focus.root<A>();

  /** The path an {@link At} names. */
  #pathOf<V>(at: At<A, V>): FormPath {
    return resolveAt(at, this.root).path;
  }

  /**
   * The `name` of an input of the field `at` names: its path in flat
   * field-name notation. With {@link FormOptions.remote} it is the name
   * SvelteKit reads the field from, which also says what an input of `type`
   * posts: a number, or whether a checkbox is ticked.
   */
  nameAt<V>(at: At<A, V>, type?: HTMLInputTypeAttribute): string {
    return this.#inputName(this.#pathOf(at), type);
  }

  /** {@link nameAt} at a runtime path. */
  #inputName(path: FormPath, type?: HTMLInputTypeAttribute): string {
    return Option.match(this.#remote, {
      onNone: () => Path.toString(path),
      onSome: (remote) => remoteName(remote, path, this.#posts(path, type)),
    });
  }

  /** What an input of `type` posts for the field at `path`. */
  #posts(path: FormPath, type?: HTMLInputTypeAttribute): RemoteInput {
    const isList =
      Array.isArray(
        getAt(
          untrack(() => this.data),
          path,
        ),
      ) || Constraints.constraintAt(this.constraints, path).multiple === true;
    if (isList) return "select multiple";
    if (type === "number") return "number";
    return type === "checkbox" ? "checkbox" : "text";
  }

  /** The hidden input that posts the entry `name` of the form's body. */
  #hiddenEntry(name: string, value: string): HiddenInput {
    if (Option.isNone(this.#remote)) return hiddenInput(name, value);
    const path = Path.fromString(name);
    const held = getAt(this.data, path);
    if (Predicate.isBoolean(held))
      return hiddenInput(this.#inputName(path, "checkbox"), held ? "on" : "off");
    return hiddenInput(this.#inputName(path, Predicate.isNumber(held) ? "number" : "text"), value);
  }

  /** The name of the field `control` is an input of. */
  #fieldName({ name }: Control): string {
    return Option.isSome(this.#remote) ? plainName(name) : name;
  }

  /** Whether the field `at` names (or anything beneath it) is tainted. */
  taintedAt<V>(at: At<A, V>): boolean {
    return isTaintedAt(this.tainted, this.#pathOf(at));
  }

  /** The messages attached directly to the field `at` names (an array's or a branch's own messages for one). */
  errorsAt<V>(at: At<A, V>): readonly string[] {
    return this.#errorsAtPath(this.#pathOf(at));
  }

  /** The messages attached directly to `path` in the merged tree. */
  #errorsAtPath(path: FormPath): readonly string[] {
    return Option.getOrElse(Errors.getError(this.#mergedErrors, path), () => []);
  }

  /**
   * Every message at or beneath the field `at` names, with paths relative to
   * it — for a "something in this section is wrong" summary.
   */
  errorsUnder<V>(at: At<A, V>): ReadonlyArray<FormIssue> {
    return Errors.issuesUnder(this.#mergedErrors, this.#pathOf(at));
  }

  /** Whether any message sits at or beneath the field `at` names. */
  hasErrorsAt<V>(at: At<A, V>): boolean {
    return Array.isReadonlyArrayNonEmpty(this.errorsUnder(at));
  }

  /** Whether the async validator(s) of the field `at` names are currently running. */
  isValidatingAt<V>(at: At<A, V>): boolean {
    return Controller.isValidatingAt(this.#validating, this.#pathOf(at));
  }

  /** Where the validation of the field `at` names stands — see {@link FieldMeta.status}. */
  statusAt<V>(at: At<A, V>): Controller.FieldStatus {
    return Controller.fieldStatus(
      {
        errors: { client: this.#clientErrors, server: this.#serverErrors },
        validating: this.#validating,
        verdicts: this.#verdicts,
      },
      this.#pathOf(at),
    );
  }

  /**
   * Register (or replace) the validators of the field `at` names — the
   * dynamic equivalent of `options.validators`, for fields that don't exist
   * until later (e.g. an appended array item). Each validator receives the
   * field's value as the focus types it.
   */
  setFieldValidators<V>(at: At<A, V>, validators: FieldValidators<NoInfer<V>, R>): void {
    const bound = Validate.on(resolveAt(at, this.root), validators);
    storeRuntime.runSync(this.#controller.setFieldValidators(this.#withServices(bound)));
  }

  /**
   * Re-validate the whole form against the schema (if one was supplied), plus
   * a builder's `refineEffect` refinements. Answers whether the browser finds
   * nothing wrong with it. Errors the server left don't count, since only
   * sending the form again can tell whether they still hold.
   */
  validate(): boolean {
    this.#dispatch(Controller.adopt(this.#handOver()));
    this.#dispatch(Controller.validate);
    return !Errors.hasErrors(this.#clientErrors);
  }

  /**
   * In a form with steps, validate the {@link step} on show, its
   * `refineEffect` refinements included, and go to the next one if it passes;
   * otherwise show its errors and move the user to them, as a failed
   * submission does. Answers whether it passed. Submitting the form does this
   * before the last step, so a plain submit button works with and without
   * JavaScript. Without steps it validates the form and goes nowhere.
   */
  async next(node?: HTMLFormElement): Promise<boolean> {
    this.#follow();
    this.#dispatch(Controller.adopt(this.#handOver()));
    const passed = await storeRuntime.runPromise(this.#controller.next);
    this.#project();
    if (!passed) await this.focusErrors(node);
    return passed;
  }

  /** Show the step before, keeping what was typed; nothing at the first. */
  back(): void {
    this.#dispatch(Controller.back);
  }

  /** Every message on the fields of step `id`, shown or not: for marking it in a list of steps. */
  stepErrors(id: string): ReadonlyArray<FormIssue> {
    return Array.filter(Errors.flattenErrors(this.#mergedErrors), ({ path }) =>
      Option.contains(Steps.ofPath(this.#steps, path), id),
    );
  }

  /** Validate the field `at` names against the schema, returning that field's messages. */
  validateField<V>(at: At<A, V>): readonly string[] {
    return this.#validateFieldAt(this.#pathOf(at));
  }

  /** {@link validateField} at a runtime path. */
  #validateFieldAt(path: FormPath): readonly string[] {
    if (!this.#options.schema) return this.#errorsAtPath(path);
    return validateField(this.#options.schema, this.data, path, this.#options.validationFormat);
  }

  /** The value of the field the lens `at` names. */
  get<V>(at: LensAt<A, V>): V {
    return resolveAt(at, this.root).get(this.data);
  }

  /**
   * The files of the field `at` names — one file or a list — for its input's
   * `bind:files`. See {@link FilesHandle}.
   */
  files<V>(at: At<A, V>): FilesHandle {
    const focus = resolveAt(at, this.root);
    return new FilesHandle({
      read: () =>
        Array.filter(
          Array.flatMap(Option.toArray(focus.getOption(this.data)), (held) =>
            Array.isArray(held) ? held : [held],
          ),
          isFile,
        ),
      write: (files) => {
        const isList = this.constraintAt(focus).multiple === true;
        this.set(focus, asFieldValue(focus.getOption(this.data), files, isList));
      },
    });
  }

  /** The value of the field `at` names, or `None` where its focus finds nothing. */
  getOption<V>(at: At<A, V>): Option.Option<V> {
    return resolveAt(at, this.root).getOption(this.data);
  }

  /**
   * Set the value of the field `at` names (immutably; a focus that finds
   * nothing leaves the data unchanged), marking it dirty and running its
   * change validators. Bind directly to `data` otherwise.
   */
  set<V>(at: At<A, V>, value: NoInfer<V>): void {
    this.#edit(Controller.set(resolveAt(at, this.root), value));
  }

  /** Mark the field `at` names touched (defaults to `true`) — drives `onBlur` display. */
  setTouched<V>(at: At<A, V>, touched = true): void {
    this.#dispatch(Controller.touch(resolveAt(at, this.root), touched));
  }

  /** Whether the field `at` names has been touched (blurred). */
  isTouchedAt<V>(at: At<A, V>): boolean {
    return this.#touched[Path.toString(this.#pathOf(at))] === true;
  }

  /** Whether the field `at` names was ever changed away from its default — see {@link FieldMeta.isDirty}. */
  isDirtyAt<V>(at: At<A, V>): boolean {
    return this.#dirtied[Path.toString(this.#pathOf(at))] === true;
  }

  /** Whether the field `at` names currently holds its default value — the negation of {@link taintedAt}. */
  isDefaultValueAt<V>(at: At<A, V>): boolean {
    return !this.taintedAt(at);
  }

  /** The native validation attributes of the field `at` names (a leaf of {@link constraints}). */
  constraintAt<V>(at: At<A, V>): InputConstraint {
    return Constraints.constraintAt(this.constraints, this.#pathOf(at));
  }

  /**
   * A typed, reactive handle to the field the lens `at` names — see
   * {@link FieldHandle}. For an array item, give the item's optional focus a
   * fallback: `form.field((o) => o.key("tags").at(i).orElse(""))`.
   */
  field<V>(at: LensAt<A, V>): FieldHandle<A, V> {
    return new FieldHandle(this, resolveAt(at, this.root));
  }

  /**
   * An attachment tying the form's errors to the browser's own validation of
   * its inputs, matched by `name`: `<form {@attach form.validity()}>`.
   *
   * - `"store"` makes what only the browser can see one of the field's client
   *   errors: `12e` in a number input reads as empty, and would otherwise be
   *   reported as missing. The messages are `validityMessages`.
   * - `"native"` puts each field's first visible error on its input with
   *   `setCustomValidity`, so the browser shows it in its own bubble and
   *   `:invalid` matches. It never blocks a submit button.
   * - `"both"`, the default, does both.
   */
  validity(options: { readonly report?: ValidityReport } = {}): Attachment<HTMLFormElement> {
    return (form) => {
      this.#attachValidity(form, options.report ?? "both", {
        form: () => Option.some(form),
        controls: () => namedControls(form, (control) => this.#fieldName(control)),
        pathOf: (control) => Path.fromString(this.#fieldName(control)),
        errors: () => {
          const summary = this.errorSummary;
          return (control) => {
            const name = this.#fieldName(control);
            return Array.findFirst(summary, (entry) => entry.name === name).pipe(
              Option.map((entry) => entry.message),
            );
          };
        },
      });
    };
  }

  /** {@link validity} for the one input of the field `at` names. */
  validityAt<V>(
    at: At<A, V>,
    options: { readonly report?: ValidityReport } = {},
  ): Attachment<Control> {
    const focus = resolveAt(at, this.root);
    return (control) => {
      this.#attachValidity(control, options.report ?? "both", {
        form: () => Option.fromNullishOr(control.form),
        controls: () => [control],
        pathOf: () => focus.path,
        errors: () => {
          const message = Array.head(this.visibleErrorsAt(focus));
          return () => message;
        },
      });
    };
  }

  /** Watch `source`'s controls for as long as the attachment that calls this is in place. */
  #attachValidity(target: HTMLElement, report: ValidityReport, source: ValiditySource): void {
    if (report !== "native") {
      $effect(() => {
        const read = (): void => {
          Array.forEach(source.controls(), (control) =>
            this.#reportInput(
              source.pathOf(control),
              issueOf(control, this.#options.validityMessages),
            ),
          );
        };
        target.addEventListener("input", read);
        untrack(read);
        return () => {
          target.removeEventListener("input", read);
          Array.forEach(source.controls(), (control) =>
            this.#reportInput(source.pathOf(control), Option.none()),
          );
        };
      });
    }
    if (report === "store") return;
    const mirror = (messageOf: (control: Control) => Option.Option<string>): void =>
      Array.forEach(source.controls(), (control) =>
        control.setCustomValidity(Option.getOrElse(messageOf(control), () => "")),
      );
    const clear = (): void => mirror(() => Option.none());
    $effect(() => mirror(source.errors()));
    $effect(() => {
      const stop = aroundSubmit(target.ownerDocument, source.form, clear, () =>
        mirror(source.errors()),
      );
      return () => {
        stop();
        clear();
      };
    });
  }

  /** Tell the controller what an input finds wrong with its text, if that has changed. */
  #reportInput(path: FormPath, issue: Option.Option<Controller.InputIssue>): void {
    const known = Record.get(this.#projected.inputIssues, Path.toString(path));
    const isKnown = Option.match(issue, {
      onNone: () => Option.isNone(known),
      onSome: ({ message }) => Option.exists(known, (last) => last.message === message),
    });
    if (isKnown) return;
    this.#dispatch(Controller.adopt(this.#handOver()));
    this.#dispatch(Controller.reportInput(path, issue));
  }

  /**
   * Handle the field `at` names losing focus: mark it touched, run its
   * `onBlur` / `onBlurAsync` validators (or, once posted, the
   * revalidate-on-blur mode), fire that field's `onBlur` listener (if any,
   * debounced per its config), and — in `onBlur` validation mode — validate
   * the whole form (auto-submitting if configured and something changed since
   * the last submit).
   */
  handleBlur<V>(at: At<A, V>): void {
    const focus = resolveAt(at, this.root);
    this.#dispatch(Controller.adopt(this.#handOver()));
    this.#dispatch(Controller.blur(focus, this.#blurListener(focus.path)));
  }

  /** The `onBlur` listener run for a blur at `path`, then the data as it left it. */
  #blurListener(path: FormPath): Effect.Effect<void> {
    const key = Path.toString(path);
    const field = this.#options.listeners?.fields?.[key];
    if (!field?.onBlur) return Effect.void;
    return Effect.suspend(() => {
      // Capture the value at blur time, not when the debounce ends — otherwise
      // the listener would report whatever the field holds *now*, not what it
      // held when it was blurred.
      const value = getAt(this.data, path);
      this.#scheduleListener(`blur:${key}`, () => field.onBlur?.({ path, value }), field.debounce);
      return this.#controller.dispatch(Controller.adopt(this.#handOver()));
    });
  }

  /** Run `run` now, or after `debounce`, replacing any run still pending for `key`. */
  #scheduleListener(key: string, run: () => void, debounce?: Duration.Input): void {
    if (debounce === undefined) {
      run();
      return;
    }
    storeRuntime.runSync(this.#controller.schedule(`listener:${key}`, debounce, Effect.sync(run)));
  }

  /**
   * The listeners table to dispatch change events against, with each field's
   * `onChange` wrapped in its debounce — or `None` if
   * nothing is configured to consume a change (an `onMount`-only config, say),
   * so the deep watcher can skip diffing the data tree entirely. Built once
   * per {@link enhance} call rather than per change, since the listener table
   * itself doesn't change across the mount's lifetime.
   */
  #buildDispatchListeners(): Option.Option<FormListeners> {
    const listeners = this.#options.listeners;
    if (!listeners || (listeners.onChange === undefined && !listeners.fields)) {
      return Option.none();
    }
    if (!listeners.fields) return Option.some(listeners);
    const fields = Record.fromEntries(
      Array.map(Record.toEntries(listeners.fields), ([key, field]): [string, FieldListener] => [
        key,
        field.onChange
          ? {
              ...field,
              onChange: (input) =>
                this.#scheduleListener(
                  `change:${key}`,
                  () => field.onChange?.(input),
                  field.debounce,
                ),
            }
          : field,
      ]),
    );
    return Option.some({ ...listeners, fields });
  }

  /**
   * Whether an error on the field `at` names should be shown yet, per the
   * validation mode: always after a submit; in `onChange` once the field is
   * tainted; in `onBlur` once it is touched; never in `onSubmit` before
   * posting.
   */
  shouldShowError<V>(at: At<A, V>): boolean {
    return this.#showsErrorsAt(this.#pathOf(at));
  }

  /** {@link shouldShowError} at a runtime path. */
  #showsErrorsAt(path: FormPath): boolean {
    return Controller.shouldShowError(this.#mode, {
      isPosted: this.isPosted,
      isTainted: () => isTaintedAt(this.tainted, path),
      isTouched: () => this.#touched[Path.toString(path)] === true,
    });
  }

  /** The messages on the field `at` names, but only when {@link shouldShowError} allows it. */
  visibleErrorsAt<V>(at: At<A, V>): readonly string[] {
    return this.shouldShowError(at) ? this.errorsAt(at) : [];
  }

  /**
   * The schema-derived blank item for the array `at` names (any nesting
   * depth, e.g. `authors[0].emails`): what a new row starts as. Typed as the
   * {@link Field.BlankValue} it is — a blank need not be a valid item — so it
   * can be passed to {@link append} / {@link insertItem} exactly where the
   * array's items admit it (a {@link DraftData} array of `FormValue`s).
   */
  blankItemAt<E>(at: At<A, ReadonlyArray<E>>): Field.BlankValue {
    return this.#defaultItem(this.#pathOf(at));
  }

  /**
   * Append `value` to the array `at` names (see {@link blankItemAt} for a
   * schema-derived blank). The field must be a `ReadonlyArray`, as every
   * schema-derived array is; a mutable `T[]` field does not fit.
   */
  append<E>(at: At<A, ReadonlyArray<E>>, value: NoInfer<E>): void {
    this.#edit(Controller.append(resolveAt(at, this.root), value));
  }

  /**
   * Insert `value` into the array `at` names at `index` (clamped to the
   * array's bounds; a non-finite `index` inserts at the end), shifting later
   * items — and their per-index touched flags / errors — up by one.
   */
  insertItem<E>(at: At<A, ReadonlyArray<E>>, index: number, value: NoInfer<E>): void {
    this.#edit(Controller.insertItem(resolveAt(at, this.root), index, value));
  }

  /**
   * Replace the item at `index` in the array `at` names, in place. Drops that
   * index's own touched flag / errors (they described the old value); other
   * indices are untouched.
   */
  replaceItem<E>(at: At<A, ReadonlyArray<E>>, index: number, value: NoInfer<E>): void {
    this.#edit(Controller.replaceItem(resolveAt(at, this.root), index, value));
  }

  /** Remove every item from the array `at` names, dropping all of its per-index state. */
  clearItems<E>(at: At<A, ReadonlyArray<E>>): void {
    this.#edit(Controller.clearItems(resolveAt(at, this.root)));
  }

  /**
   * Remove the item at `index` from the array `at` names, shifting later
   * items' per-index touched flags / errors down by one so they keep
   * following their row.
   */
  removeItem<E>(at: At<A, ReadonlyArray<E>>, index: number): void {
    this.#edit(Controller.removeItem(resolveAt(at, this.root), index));
  }

  /** Swap two items in the array `at` names, swapping their per-index touched flags / errors too. */
  swap<E>(at: At<A, ReadonlyArray<E>>, indexA: number, indexB: number): void {
    this.#edit(Controller.swap(resolveAt(at, this.root), indexA, indexB));
  }

  /** Move the item at `from` to `to` within the array `at` names, carrying its per-index state along. */
  move<E>(at: At<A, ReadonlyArray<E>>, from: number, to: number): void {
    this.#edit(Controller.move(resolveAt(at, this.root), from, to));
  }

  /** Revert `data` to the values sent by the last submission (no-op before any submit). */
  revertToLastSubmit(): void {
    this.#dispatch(Controller.revert);
  }

  /**
   * Derive a blank item for the array field at `path`, at any nesting depth
   * (e.g. `authors[0].emails`) — by walking the bound schema's AST there when
   * one is available, falling back to a top-level {@link FormOptions.fields}
   * lookup, else `""`.
   */
  #defaultItem(path: FormPath): Field.BlankValue {
    if (this.#options.schema) return Field.defaultItemAt(this.#options.schema, path);
    const fields = this.#options.fields;
    if (fields && path.length === 1 && Predicate.isString(path[0])) {
      const def = fields[path[0]];
      if (def && Field.isArrayFieldDef(def)) return Field.defaultValue(def.itemSchema);
    }
    return "";
  }

  /** Submit via the enhanced node, if one is mounted and not already in flight. */
  #autoSubmit(): void {
    if (this.submitting || Option.isNone(this.#autoSubmitNode)) return;
    void this.#runSubmit(this.#autoSubmitNode.value, Option.none(), true);
  }

  /**
   * Reset `data`, `errors`, and `message` back to the tainted baseline. Pass
   * `values` to re-seed that baseline first (e.g. adopting a different
   * entity's values) instead of returning to the original seed.
   */
  reset(values?: A): void {
    this.#dispatch(
      Controller.reset(Option.map(Option.fromUndefinedOr(values), (next) => structuredClone(next))),
    );
  }

  /** A serialisable snapshot for SvelteKit's `snapshot` capture/restore. */
  capture(): FormState<A, Message> {
    const options: Mutable<State.MakeFormStateOptions<Message>> = {
      id: this.id,
      isValid: this.isValid,
      isPosted: this.isPosted,
      errors: this.#mergedErrors,
      constraints: this.constraints,
    };
    if (this.step !== undefined) options.step = this.step;
    const state = State.make<A, Message>(this.#detachedData(), options);
    return this.message === undefined ? state : State.withMessage(state, this.message);
  }

  /** An independent deep copy of `data`, detached from the live `$state` proxy. */
  #detachedData(): A {
    return detachedData(this.data);
  }

  /** Restore from a {@link capture} snapshot (its merged tree becomes the server tree; the client tree clears). */
  restore(snapshot: FormState<A, Message>): void {
    this.#dispatch(Controller.hydrate({ ...snapshot, data: structuredClone(snapshot.data) }));
    this.constraints = snapshot.constraints ?? {};
  }

  /**
   * Apply server-sourced `data` + `errors` directly, bypassing a submit
   * round-trip — for glue code that repopulates the store from a derived
   * result it received some other way (e.g.
   * {@link module:effect-forms-svelte/SvelteKit}'s `applyActionResult`, from
   * a SvelteKit form action's failure). Sets `isPosted` so
   * {@link shouldShowError} shows the new errors immediately; `isValid` is
   * always `false` (the caller only reaches for this on a failure result).
   */
  setServerState(data: A, errors: FormErrors): void {
    const state = State.invalid<A, Message>(structuredClone(data), { errors, isPosted: true });
    this.#dispatch(
      Controller.hydrate(
        this.message === undefined ? state : State.withMessage(state, this.message),
      ),
    );
  }

  /**
   * Apply errors from outside the store to the data as it now stands, as
   * {@link setServerState} does with the server's copy of it.
   */
  setServerErrors(errors: FormErrors): void {
    this.setServerState(this.#detachedData(), errors);
  }

  /**
   * Say that a submission the store didn't make itself has gone through: it
   * sets {@link sent}, applies `resetForm` and calls `onSent`. `/kit`'s
   * `enhanceForm` calls this.
   */
  markSent(outcome: SentOutcome): void {
    if (this.#options.resetForm === true) this.reset();
    this.#announceSent(outcome);
  }

  #announceSent(outcome: SentOutcome): void {
    this.sent = Option.some(outcome);
    this.#options.onSent?.(outcome);
  }

  /**
   * The caller's submission callbacks as the controller's hooks, each seeing
   * the state projected; `onAnswered` runs once an answer is applied.
   */
  #submitHooks(onAnswered: () => void): Controller.SubmitHooks<A, Message> {
    const { onResult, onUpdate, onUpdated, onRedirect, onError } = this.#options;
    return {
      onResult: (result) => attempt(() => onResult?.({ result })),
      onUpdate: (update, result) => attempt(() => onUpdate?.({ update, result })),
      onUpdated: attempt(() => {
        onAnswered();
        this.#project();
        onUpdated?.({
          form: { data: this.data, errors: this.#mergedErrors, isValid: this.isValid },
        });
      }),
      onRedirect: (location) =>
        attempt(() => {
          this.#project();
          if (onRedirect) onRedirect({ location });
          else if (!Predicate.isUndefined(globalThis.window)) window.location.assign(location);
        }),
      onError: (error) =>
        Effect.sync(() => {
          this.#project();
          onError?.({ error });
        }),
    };
  }

  async #runSubmit(
    node: HTMLFormElement,
    submitter: Option.Option<HTMLElement>,
    isAutoSubmit: boolean,
    remote: Option.Option<RemoteSubmission> = this.#remote,
  ): Promise<void> {
    if (!this.isLastStep) {
      await this.next(node);
      return;
    }
    this.sent = Option.none();
    // `new FormData(node, submitter)` folds the clicked button's name/value in,
    // matching the native no-JS POST; the auto-submit path calls this with no
    // submitter by definition, so it keeps its current (button-less) body.
    const formData = new FormData(node, Option.getOrNull(submitter));
    let cancelled = false;
    let resolved: Option.Option<FormActionResult<A, Message>> = Option.none();
    await this.#options.onSubmit?.({
      data: this.data,
      formData,
      form: node,
      submitter,
      cancel: () => {
        cancelled = true;
      },
      resolve: (result) => {
        resolved = Option.some(result);
      },
    });
    if (cancelled) {
      if (!Errors.hasErrors(this.#clientErrors)) return;
      this.#dispatch(Controller.refuse);
      await this.#focusSubmitErrors(node, isAutoSubmit);
      return;
    }

    const send = Option.match(resolved, {
      onNone: () => this.#send(formData, node, remote),
      onSome: (result) => Effect.succeed(result),
    });
    this.#dispatch(Controller.adopt(this.#handOver()));
    // An answer that changed nothing (an error, a redirect) leaves no new errors to go to.
    let isAnswered = false;
    const hooks = this.#submitHooks(() => {
      isAnswered = true;
    });
    const submitted = storeRuntime.runPromise(this.#controller.submit(send, hooks));
    this.#project();
    await submitted;
    this.#project();
    if (isAnswered && this.isSubmitSuccessful) this.#announceSent("accepted");
    if (isAnswered) await this.#focusSubmitErrors(node, isAutoSubmit);
  }

  /** {@link focusErrors} for a submission the user made: an auto-submit must not take focus from what they are typing. */
  async #focusSubmitErrors(node: HTMLFormElement, isAutoSubmit: boolean): Promise<void> {
    if (!isAutoSubmit && Errors.hasErrors(this.#mergedErrors)) await this.focusErrors(node);
  }

  /**
   * The submission's result, from the first of these the options supply:
   * `handler` (the data, in JS), `submit` (the body, to the action), `remote`
   * (the form element, through SvelteKit), or the default `HttpClient` POST. A
   * throw or rejection fails the Effect with a {@link SubmissionFailed}.
   */
  #send(
    formData: FormData,
    node: HTMLFormElement,
    remote: Option.Option<RemoteSubmission>,
  ): Effect.Effect<FormActionResult<A, Message>, SubmissionFailed, HttpClient.HttpClient> {
    const { handler, submit } = this.#options;
    if (handler) {
      return Effect.tryPromise({ try: async () => handler(this.data), catch: submissionFailed });
    }
    const action = node.action || (Predicate.isUndefined(globalThis.location) ? "" : location.href);
    if (submit) {
      return Effect.tryPromise({
        try: async () => submit(formData, action, node),
        catch: submissionFailed,
      });
    }
    return Option.match(remote, {
      onNone: () => defaultSubmit<A, Message>(formData, action),
      onSome: (submission) => this.#sendRemote(submission),
    });
  }

  /**
   * Submit through SvelteKit. It says only whether the server accepted the
   * form, so an accepted one is what was sent, and a refused one keeps the
   * data as it now stands, under the remote form's issues.
   */
  #sendRemote(
    submission: RemoteSubmission,
  ): Effect.Effect<FormActionResult<A, Message>, SubmissionFailed> {
    const sent = this.#handOver();
    return Effect.map(
      Effect.tryPromise({ try: () => submission.submit(), catch: submissionFailed }),
      (isAccepted) =>
        isAccepted
          ? Result.success(State.make<A, Message>(sent, { id: this.id, isPosted: true }))
          : Result.failure(this.#refusedState(this.#remoteErrors()), 400),
    );
  }

  #remoteErrors(): FormErrors {
    return Option.match(this.#remote, { onNone: () => noErrors, onSome: remoteErrors });
  }

  /** The form as it stands, refused with `errors`. */
  #refusedState(errors: FormErrors): FormState<A, Message> {
    return State.invalid<A, Message>(this.#handOver(), { id: this.id, errors, isPosted: true });
  }

  /**
   * Let SvelteKit's own handler of `remote` submit `node`, with the store's
   * submission around it. A step before the last is the store's to handle.
   */
  #attachRemote(node: HTMLFormElement, remote: RemoteForm): () => void {
    let submitter: Option.Option<HTMLElement> = Option.none();
    let isSubmitting = false;
    const beforeSubmit = (event: SubmitEvent): void => {
      if (!this.isLastStep) {
        event.preventDefault();
        event.stopImmediatePropagation();
        void this.next(node);
        return;
      }
      submitter = Option.fromNullishOr(event.submitter);
      isSubmitting = true;
    };
    // SvelteKit validates a submission before its listener returns, and any
    // other time only when the app asks it to.
    const afterSubmit = (): void => {
      isSubmitting = false;
    };
    const { schema, validationFormat } = this.#options;
    if (schema !== undefined) {
      remote.preflight(
        standardSchema(schema, validationFormat, (result) => {
          if (isSubmitting && !result.isValid) void this.#refuse(node, result.errors);
        }),
      );
    }
    node.addEventListener("submit", beforeSubmit);
    const wiring = remote.enhance((submission) => this.#submitRemote(node, submitter, submission));
    const detach = Array.map(Object.getOwnPropertySymbols(wiring), (key) => wiring[key]?.(node));
    node.addEventListener("submit", afterSubmit);
    // SvelteKit warns in development of issues nothing has read.
    const stopReading = $effect.root(() => {
      $effect(() => void remote.fields.allIssues());
    });
    return () => {
      stopReading();
      node.removeEventListener("submit", beforeSubmit);
      node.removeEventListener("submit", afterSubmit);
      Array.forEach(detach, (run) => run?.());
    };
  }

  /** Run a submission SvelteKit has let through, leaving it a failure `onError` isn't there to report. */
  async #submitRemote(
    node: HTMLFormElement,
    submitter: Option.Option<HTMLElement>,
    submission: RemoteSubmission,
  ): Promise<void> {
    const sent: Array<Promise<boolean>> = [];
    const submit = (): Promise<boolean> => {
      const sending = submission.submit();
      sent.push(sending);
      return sending;
    };
    await this.#runSubmit(node, submitter, false, Option.some({ submit }));
    if (this.#options.onError === undefined) await Promise.all(sent);
  }

  /** Show why SvelteKit won't send the form: `errors` are the schema's, of what its inputs hold. */
  async #refuse(node: HTMLFormElement, errors: FormErrors): Promise<void> {
    this.validate();
    this.#dispatch(
      // The data is fine where an input is missing, or posts something else.
      Errors.hasErrors(this.#clientErrors)
        ? Controller.refuse
        : Controller.hydrate(this.#refusedState(errors)),
    );
    await this.#focusSubmitErrors(node, false);
  }

  /**
   * Progressive-enhancement form action. Use as `<form use:form.enhance>` (or
   * spread {@link FormStore.props}). Intercepts submit, runs the `onSubmit`
   * handler, then sends the body and applies the result. Without JavaScript the
   * form posts normally. A form with {@link FormOptions.remote} needs {@link
   * FormStore.props} instead, for its action.
   */
  enhance = (node: HTMLFormElement) => {
    this.#ensureEnctype(node);
    const stopSubmitting = Option.match(this.#remote, {
      onNone: () => this.#attachSubmit(node),
      // SvelteKit's attachment starts afresh each time it runs.
      onSome: (remote) => untrack(() => this.#attachRemote(node, remote)),
    });

    const beforeUnload = (event: BeforeUnloadEvent): void => {
      if (this.#options.taintedMessage && this.isTainted) event.preventDefault();
    };
    if (this.#options.taintedMessage && !Predicate.isUndefined(globalThis.window)) {
      window.addEventListener("beforeunload", beforeUnload);
    }

    // Remember the mounted node so `onChange` / `onBlur` auto-submit can post.
    this.#autoSubmitNode = Option.some(node);

    this.#options.listeners?.onMount?.({ data: this.#detachedData() });

    const dispatchListeners = this.#buildDispatchListeners();
    let previous = this.#snapshot;
    const stopWatching = $effect.root(() => {
      $effect(() => {
        const snapshot = this.#snapshot;
        // Only that read reruns this: handling the change reads (and
        // writes) much of the rest of the store.
        untrack(() => {
          this.#dispatch(Controller.observe(this.#handOver()));
          if (Option.isSome(dispatchListeners)) {
            dispatchChange(previous, snapshot, dispatchListeners.value);
          }
          previous = snapshot;
        });
      });
    });

    return {
      destroy: () => {
        stopSubmitting();
        if (!Predicate.isUndefined(globalThis.window))
          window.removeEventListener("beforeunload", beforeUnload);
        stopWatching();
        this.#dispatch(Controller.cancel);
        // A run still being interrupted keeps the runtime until it ends.
        storeRuntime.runFork(RcRef.invalidate(this.#runtime));
        if (Option.contains(this.#autoSubmitNode, node)) this.#autoSubmitNode = Option.none();
      },
    };
  };

  #attachSubmit(node: HTMLFormElement): () => void {
    const handleSubmit = (event: SubmitEvent): void => {
      event.preventDefault();
      void this.#runSubmit(node, Option.fromNullishOr(event.submitter), false);
    };
    node.addEventListener("submit", handleSubmit);
    return () => node.removeEventListener("submit", handleSubmit);
  }

  /** Give a form with file inputs the {@link encoding} it needs without JavaScript, or say that it has another. */
  #ensureEnctype(node: HTMLFormElement): void {
    const { enctype } = this.encoding;
    if (enctype === undefined || node.enctype === enctype) return;
    if (!node.hasAttribute("enctype")) {
      node.enctype = enctype;
      return;
    }
    storeRuntime.runSync(
      Effect.logWarning(
        `The form "${this.id}" has file inputs, so it needs enctype="${enctype}", not "${node.enctype}": without JavaScript its files won't be sent.`,
      ),
    );
  }

  /** Attachment form of {@link FormStore.enhance} for {@link FormStore.props}. */
  readonly #enhanceAttachment = (node: Element): (() => void) => {
    // Only reachable through `props`, which belongs on a `<form>`
    // (`<form {...form.props}>`); anywhere else is a usage error.
    if (!(node instanceof HTMLFormElement)) {
      throw new TypeError(
        `FormStore.props must be spread onto a <form>, not a <${node.localName}>`,
      );
    }
    return this.enhance(node).destroy;
  };

  /**
   * Build a {@link FormData} body from the current data (SPA / manual submit).
   *
   * Each value is encoded as `objectToFormData` encodes it: a `File` or
   * `Blob` is appended as a file and a `Date` as its UTC `YYYY-MM-DD`.
   */
  toFormData(): FormData {
    return objectToFormData(this.data);
  }
}

/**
 * A schema a {@link FormStore} can bind: service-free (so the browser
 * validates synchronously), with a decoded and an encoded side that are both
 * {@link Path.FormValue} trees (so the store can hold, walk and post them).
 */
export type FormSchema = Validate.ServiceFreeSchema & {
  readonly Type: Path.FormValue;
  readonly Encoded: Path.FormValue;
};

/** `Schema.Struct` fields made of {@link FormSchema}s — what a store-bound {@link FormBuilder} accumulates. */
export type FormFields = { readonly [key: string]: FormSchema };

/** A schema plus its blank-form defaults — what {@link createForm} wraps `Form.make` over. */
export interface FormSeed<S extends FormSchema> {
  readonly schema: S;
  readonly defaults: S["Type"];
  readonly id?: string;
}

/**
 * The data of a builder store seeded without `defaults`: one
 * {@link Path.FormValue} per field. Its blank is schema-derived (`""`, `[]`
 * or a struct of blanks), which need not be a valid encoded value, so the
 * data is typed no tighter than what a field can hold.
 */
export type DraftData<F extends FormFields> = Readonly<Record<keyof F & string, Path.FormValue>>;

/** Options for the {@link createForm} {@link FormBuilder} overloads. */
export type FormBuilderOptions<F extends FormFields, A, Message, R = never> = FormOptions<
  Schema.Struct<F>,
  A,
  Message,
  R
> & {
  /** Distinguishes multiple forms on a page. Defaults to `"default"`. */
  readonly id?: string;
};

/** The `layer` member of a {@link createForm} overload whose `R` is `never`: none. */
export interface NoLayer {
  readonly layer?: never;
}

/** The `layer` member of a {@link createForm} overload whose `R` needs services. */
export interface WithLayer<R> {
  readonly layer: Layer.Layer<R>;
}

/** A {@link createForm} builder overload's encoded `defaults`, which the blank form holds. */
export interface WithDefaults<F extends FormFields> {
  /** Blank-form values (encoded, as the form holds them). */
  readonly defaults: FormBuilder.Encoded<F>;
}

/** A {@link createForm} builder overload without `defaults`: the blank form holds schema-derived blanks. */
export interface WithoutDefaults {
  readonly defaults?: never;
}

/** The argument lists {@link createForm}'s overloads accept, one tuple per overload. */
type CreateFormArgs<
  F extends FormFields,
  S extends FormSchema,
  A extends Path.FormValue,
  R,
  Message,
> =
  | readonly [
      FormBuilder.FormBuilder<F>,
      FormBuilderOptions<F, FormBuilder.Encoded<F>, Message> & WithDefaults<F> & NoLayer,
    ]
  | readonly [
      FormBuilder.FormBuilder<F, R>,
      FormBuilderOptions<F, FormBuilder.Encoded<F>, Message, R> & WithDefaults<F> & WithLayer<R>,
    ]
  | readonly [FormBuilder.FormBuilder<F>]
  | readonly [
      FormBuilder.FormBuilder<F>,
      FormBuilderOptions<F, DraftData<F>, Message> & WithoutDefaults & NoLayer,
    ]
  | readonly [
      FormBuilder.FormBuilder<F, R>,
      FormBuilderOptions<F, DraftData<F>, Message, R> & WithoutDefaults & WithLayer<R>,
    ]
  | readonly [FormSeed<S>]
  | readonly [FormSeed<S>, FormOptions<S, S["Type"], Message> & NoLayer]
  | readonly [FormSeed<S>, FormOptions<S, S["Type"], Message, R> & WithLayer<R>]
  | readonly [FormState<A, Message>]
  | readonly [FormState<A, Message>, FormOptions<S, A, Message> & NoLayer]
  | readonly [FormState<A, Message>, FormOptions<S, A, Message, R> & WithLayer<R>];

/** The builder's schema, array-item fields and client-side refinements, as store options. */
const builderStoreOptions = <F extends FormFields, RefineR>(
  builder: FormBuilder.FormBuilder<F, RefineR>,
): {
  readonly schema: Schema.Struct<F>;
  readonly fields: Field.FieldsRecord;
  readonly refinements?: FormRefinements<RefineR>;
  readonly steps?: Controller.StepValidation<RefineR>;
} => {
  const base = { schema: FormBuilder.buildSchema(builder), fields: builder.fields };
  // The steps run the refinements themselves.
  return Option.match(Controller.stepsOf(builder), {
    onSome: (steps) => ({ ...base, steps }),
    onNone: () =>
      Option.match(refinementsOf(builder), {
        onNone: () => base,
        onSome: (refinements) => ({ ...base, refinements }),
      }),
  });
};

/** The `Form.fromBuilder` options (`id`) a builder overload's store options carry. */
const fromBuilderOptions = (options: { readonly id?: string }): { readonly id?: string } =>
  options.id === undefined ? {} : { id: options.id };

/** The blank state a seed's `Form.make` produces. */
const seedState = <S extends FormSchema, Message>(
  seed: FormSeed<S>,
): FormState<S["Type"], Message> => {
  const makeOptions: Mutable<Form.MakeFormOptions<S>> = { defaults: seed.defaults };
  if (seed.id !== undefined) makeOptions.id = seed.id;
  return makeForm<S, Message>(seed.schema, makeOptions).empty();
};

/**
 * Create a reactive {@link FormStore}. Three sources are accepted:
 *
 * - a {@link FormBuilder} — the schema, blank defaults, and array-item defaults
 *   are all derived from the builder (client validation, including
 *   `refineEffect` refinements, is wired automatically). With `defaults` the
 *   data is the builder's encoded type; without, it is {@link DraftData};
 * - `{ schema, defaults }` — seed a blank form (wrapping the core's `Form.make`);
 * - a server-produced {@link FormState} — hydrate from it (schema in `options`).
 *
 * Pass `layer` exactly when a validator or a `refineEffect` refinement needs
 * services; without it the store's `R` is `never`.
 */
export function createForm<F extends FormFields, Message = unknown>(
  builder: FormBuilder.FormBuilder<F>,
  options: FormBuilderOptions<F, FormBuilder.Encoded<F>, Message> & WithDefaults<F> & NoLayer,
): FormStore<Schema.Struct<F>, FormBuilder.Encoded<F>, Message>;
export function createForm<F extends FormFields, R, Message = unknown>(
  builder: FormBuilder.FormBuilder<F, R>,
  options: FormBuilderOptions<F, FormBuilder.Encoded<F>, Message, R> &
    WithDefaults<F> &
    WithLayer<R>,
): FormStore<Schema.Struct<F>, FormBuilder.Encoded<F>, Message, R>;
export function createForm<F extends FormFields, Message = unknown>(
  builder: FormBuilder.FormBuilder<F>,
): FormStore<Schema.Struct<F>, DraftData<F>, Message>;
export function createForm<F extends FormFields, Message = unknown>(
  builder: FormBuilder.FormBuilder<F>,
  options: FormBuilderOptions<F, DraftData<F>, Message> & WithoutDefaults & NoLayer,
): FormStore<Schema.Struct<F>, DraftData<F>, Message>;
export function createForm<F extends FormFields, R, Message = unknown>(
  builder: FormBuilder.FormBuilder<F, R>,
  options: FormBuilderOptions<F, DraftData<F>, Message, R> & WithoutDefaults & WithLayer<R>,
): FormStore<Schema.Struct<F>, DraftData<F>, Message, R>;
export function createForm<S extends FormSchema, Message = unknown>(
  seed: FormSeed<S>,
): FormStore<S, S["Type"], Message>;
export function createForm<S extends FormSchema, Message = unknown>(
  seed: FormSeed<S>,
  options: FormOptions<S, S["Type"], Message> & NoLayer,
): FormStore<S, S["Type"], Message>;
export function createForm<S extends FormSchema, R, Message = unknown>(
  seed: FormSeed<S>,
  options: FormOptions<S, S["Type"], Message, R> & WithLayer<R>,
): FormStore<S, S["Type"], Message, R>;
export function createForm<S extends FormSchema, A extends Path.FormValue, Message = unknown>(
  initial: FormState<A, Message>,
): FormStore<S, A, Message>;
export function createForm<S extends FormSchema, A extends Path.FormValue, Message = unknown>(
  initial: FormState<A, Message>,
  options: FormOptions<S, A, Message> & NoLayer,
): FormStore<S, A, Message>;
export function createForm<S extends FormSchema, A extends Path.FormValue, R, Message = unknown>(
  initial: FormState<A, Message>,
  options: FormOptions<S, A, Message, R> & WithLayer<R>,
): FormStore<S, A, Message, R>;
export function createForm<
  F extends FormFields,
  S extends FormSchema,
  A extends Path.FormValue,
  R,
  Message,
>(
  ...args: CreateFormArgs<F, S, A, R, Message>
):
  | FormStore<Schema.Struct<F>, FormBuilder.Encoded<F>, Message, R>
  | FormStore<Schema.Struct<F>, FormBuilder.Encoded<F>, Message>
  | FormStore<Schema.Struct<F>, DraftData<F>, Message, R>
  | FormStore<Schema.Struct<F>, DraftData<F>, Message>
  | FormStore<S, S["Type"], Message, R>
  | FormStore<S, S["Type"], Message>
  | FormStore<S, A, Message, R>
  | FormStore<S, A, Message> {
  type Args = CreateFormArgs<F, S, A, R, Message>;
  type Leading<T> = readonly [T, ...ReadonlyArray<unknown>];
  type Trailing<T> = readonly [unknown, T];
  const isBuilder = (
    createFormArgs: Args,
  ): createFormArgs is Extract<
    Args,
    Leading<FormBuilder.FormBuilder<F> | FormBuilder.FormBuilder<F, R>>
  > => FormBuilder.isFormBuilder(createFormArgs[0]);
  const isSeed = (createFormArgs: Args): createFormArgs is Extract<Args, Leading<FormSeed<S>>> =>
    Predicate.hasProperty(createFormArgs[0], "schema") &&
    Predicate.hasProperty(createFormArgs[0], "defaults");
  const hasLayer = (
    createFormArgs: Args,
  ): createFormArgs is Extract<Args, Trailing<WithLayer<R>>> =>
    createFormArgs[1]?.layer !== undefined;
  const hasDefaults = (
    createFormArgs: Args,
  ): createFormArgs is Extract<Args, Trailing<WithDefaults<F>>> =>
    Predicate.hasProperty(createFormArgs[1], "defaults") &&
    createFormArgs[1].defaults !== undefined;

  if (isBuilder(args)) {
    if (hasDefaults(args)) {
      if (hasLayer(args)) {
        const [builder, options] = args;
        const blank = { ...fromBuilderOptions(options), defaults: options.defaults };
        const state = Form.fromBuilder<F, R, Message>(builder, blank).empty();
        return new FormStore<Schema.Struct<F>, FormBuilder.Encoded<F>, Message, R>(state, {
          ...options,
          ...builderStoreOptions(builder),
        });
      }
      const [builder, options] = args;
      const blank = { ...fromBuilderOptions(options), defaults: options.defaults };
      const state = Form.fromBuilder<F, never, Message>(builder, blank).empty();
      return new FormStore<Schema.Struct<F>, FormBuilder.Encoded<F>, Message>(state, {
        ...options,
        ...builderStoreOptions(builder),
        layer: Layer.empty,
      });
    }
    if (hasLayer(args)) {
      const [builder, options] = args;
      const state: FormState<DraftData<F>, Message> = Form.fromBuilder<F, R, Message>(
        builder,
        fromBuilderOptions(options),
      ).empty();
      return new FormStore<Schema.Struct<F>, DraftData<F>, Message, R>(state, {
        ...options,
        ...builderStoreOptions(builder),
      });
    }
    const [builder, options = {}] = args;
    const state: FormState<DraftData<F>, Message> = Form.fromBuilder<F, never, Message>(
      builder,
      fromBuilderOptions(options),
    ).empty();
    return new FormStore<Schema.Struct<F>, DraftData<F>, Message>(state, {
      ...options,
      ...builderStoreOptions(builder),
      layer: Layer.empty,
    });
  }
  if (isSeed(args)) {
    if (hasLayer(args)) {
      const [seed, options] = args;
      return new FormStore<S, S["Type"], Message, R>(seedState<S, Message>(seed), {
        ...options,
        schema: seed.schema,
      });
    }
    const [seed, options = {}] = args;
    return new FormStore<S, S["Type"], Message>(seedState<S, Message>(seed), {
      ...options,
      schema: seed.schema,
      layer: Layer.empty,
    });
  }
  if (hasLayer(args)) return new FormStore<S, A, Message, R>(args[0], args[1]);
  const [initial, options = {}] = args;
  return new FormStore<S, A, Message>(initial, { ...options, layer: Layer.empty });
}
