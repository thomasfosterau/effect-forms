/**
 * SvelteKit `$app/forms` glue for the form store. {@link enhanceForm}
 * returns spreadable `<form>` props — `<form {...enhanceForm(form)}>` — that
 * post to the page's derived action ({@link formAction}) through SvelteKit's
 * native `enhance`.
 *
 * `$app/forms` is a SvelteKit virtual module: it resolves inside a SvelteKit
 * build (which compiles this package, as it does every `svelte`-condition
 * dependency), never from Node on its own. That is why this lives in the
 * `/kit` entry and nowhere the framework-neutral bindings can reach.
 *
 * @module effect-forms-svelte/kit/Enhance
 */

/// <reference types="@sveltejs/kit" />

import { applyAction, enhance, type ActionResult } from "$app/forms";
import type { Errors } from "@thomasfosterau/effect-forms";
import * as Option from "effect/Option";
import { type Attachment, createAttachmentKey } from "svelte/attachments";
import type { FormEncoding, SentOutcome } from "../FormStore.svelte.ts";
import { applyActionResult, type ServerStateTarget } from "../SvelteKit.ts";
import type { ActionFormState } from "./FormStateReaders.ts";

/**
 * The store {@link enhanceForm} drives: its `submitting` flag, the
 * failure write {@link applyActionResult} makes and, where it has one, the
 * move to the errors afterwards (every `FormStore` is one).
 */
export interface EnhanceTarget<A> extends ServerStateTarget<A> {
  submitting: boolean;
  /** The `enctype` its file inputs need, if it has any — see `FormStore.encoding`. */
  readonly encoding?: FormEncoding;
  /** Whether submitting sends the form, rather than going to its next step — see `FormStore.isLastStep`. */
  readonly isLastStep?: boolean;
  /** Go to the next step, if the one on show passes — see `FormStore.next`. */
  next?(node: HTMLFormElement): Promise<boolean>;
  /** Move the user to the errors just applied — see `FormStore.focusErrors`. */
  focusErrors?(node: HTMLFormElement): Promise<boolean>;
  /** How the last submission went through: cleared here as the next one starts — see `FormStore.sent`. */
  sent?: Option.Option<SentOutcome>;
  /** Told of each submission that goes through — see `FormStore.markSent`. */
  markSent?(outcome: SentOutcome): void;
  /** Apply errors to what is typed — see `FormStore.setServerErrors`. */
  setServerErrors?(errors: Errors.FormErrors): void;
}

/** A store {@link enhanceForm} can keep submissions for (every `FormStore` is one). */
export interface KeepTarget<A> extends EnhanceTarget<A> {
  setServerErrors(errors: Errors.FormErrors): void;
  markSent(outcome: SentOutcome): void;
}

/** How to keep a submission on the device when the server can't be reached. */
export interface KeepOptions {
  /**
   * Whether to keep the submission without trying the network, asked as each
   * one starts. The default is when the browser says it is offline; a page
   * rendered from the device answers `true` always. Whatever this answers, a
   * request that gets no answer is kept too.
   */
  readonly when?: () => boolean;
  /**
   * Keep the submission. Resolve to `None` once it is stored, or to a form
   * state whose errors show as a server's would, beside what was typed. A
   * rejection shows the nearest error page.
   *
   * A request that got no answer may still have reached the server, so what
   * is sent later must carry the same id.
   */
  readonly store: (data: FormData) => Promise<Option.Option<ActionFormState>>;
}

/** Options for {@link enhanceForm}. */
export interface EnhanceFormOptions {
  /** Keep submissions on the device when the server can't be reached. */
  readonly keep?: KeepOptions;
}

/** The spreadable `<form>` props: the POST method plus the enhance attachment under its symbol key. */
export interface EnhancedFormProps extends FormEncoding {
  readonly method: "post";
  readonly [attachmentKey: symbol]: Attachment<HTMLFormElement>;
}

/** The status SvelteKit gives an error it has no other for, a request that never got an answer included. */
const UNKNOWN_ERROR_STATUS = 500;

/** What an `ActionResult` says of a failure. */
interface FailedAnswer {
  readonly type: ActionResult["type"];
  readonly status?: number;
  readonly error?: App.Error;
}

/**
 * Whether a request never got an answer. SvelteKit sets the result's `status`
 * only from an action's own answer. For one from elsewhere (a proxy, the CSRF
 * check) it leaves the response's status on the error, where a failed request
 * has the `500` of any unknown error.
 */
const isUnanswered = ({ type, status, error }: FailedAnswer): boolean =>
  type === "error" && status === undefined && error?.status === UNKNOWN_ERROR_STATUS;

/** Whether the browser says it is offline. */
const isOffline = (): boolean => !navigator.onLine;

/**
 * Show `data` as the page's `form`, in place of what an earlier submission
 * left there. A `failure`, since SvelteKit takes focus from the form after a
 * `success`.
 */
const replacePageForm = (status: number, data?: { readonly form: ActionFormState }) =>
  applyAction({
    type: "failure",
    status,
    location: location.href,
    ...(data !== undefined && { data }),
  });

const canKeep = <A>(form: EnhanceTarget<A>): form is KeepTarget<A> =>
  form.markSent !== undefined && form.setServerErrors !== undefined;

/** Hand a submission to `store`, and show what it answers. */
const keepSubmission = async <A>(
  form: KeepTarget<A>,
  store: KeepOptions["store"],
  formData: FormData,
  node: HTMLFormElement,
): Promise<void> => {
  const refusal = await store(formData)
    .catch(async (error) => {
      await applyAction({
        type: "error",
        error: { status: UNKNOWN_ERROR_STATUS, message: "Internal Error" },
      });
      // Unhandled, for the app's error reporting to see.
      throw error;
    })
    .finally(() => {
      form.submitting = false;
    });
  if (Option.isNone(refusal)) {
    // First, so that a second press can't send this submission's id again.
    form.markSent("kept");
    await replacePageForm(200);
    return;
  }
  form.setServerErrors(refusal.value.errors ?? {});
  await replacePageForm(422, { form: refusal.value });
  await form.focusErrors?.(node);
};

/**
 * Spreadable `<form>` props wiring SvelteKit's native `enhance` to the store:
 * `method="post"`, the `enctype` a file input needs, and a Svelte attachment that flips `submitting`, applies a
 * validation failure back to the store, and then always runs SvelteKit's
 * default `update` (with `reset: false`), which applies the result to
 * `page.form` / `page.status` exactly once. So a validation failure replaces
 * whatever `page.form` an earlier submit left (a `fail(500, { message })`, say)
 * instead of leaving it on screen beside the new field errors. The store's
 * `focusOnError` and `scrollToError` options then apply. In a form with steps,
 * submitting before the last goes to the next one in the browser instead.
 *
 * A success also marks the store {@link EnhanceTarget.sent | sent}, which
 * applies its `resetForm` and calls its `onSent`.
 *
 * With `keep`, a submission is stored on the device while offline, or when the
 * request gets no answer, and marks the store sent as `kept`. An answer that is
 * an error still shows as one.
 *
 * @example
 * ```svelte
 * <script lang="ts">
 *   import { createForm } from "@thomasfosterau/effect-forms-svelte";
 *   import { enhanceForm } from "@thomasfosterau/effect-forms-svelte/kit/Enhance";
 *   let { data } = $props();
 *   const form = createForm(data.form);
 * </script>
 *
 * <form {...enhanceForm(form)}>…</form>
 * ```
 *
 * @example
 * ```svelte
 * <form {...enhanceForm(form, { keep: { store: (data) => outbox.add("task", data) } })}>
 *   …
 *   {#if Option.contains(form.sent, "kept")}<p role="status">Saved on this device.</p>{/if}
 * </form>
 * ```
 */
export function enhanceForm<A>(form: EnhanceTarget<A>): EnhancedFormProps;
export function enhanceForm<A>(form: KeepTarget<A>, options: EnhanceFormOptions): EnhancedFormProps;
export function enhanceForm<A>(
  form: EnhanceTarget<A>,
  { keep }: EnhanceFormOptions = {},
): EnhancedFormProps {
  return {
    method: "post",
    ...form.encoding,
    [createAttachmentKey()]: (node: HTMLFormElement) => {
      const enhanced = enhance(node, async ({ cancel, formData }) => {
        if (form.isLastStep === false && form.next !== undefined) {
          cancel();
          void form.next(node);
          // Nothing was sent, so there is no result to handle.
          return async () => {};
        }
        form.submitting = true;
        form.sent = Option.none();
        if (keep !== undefined && canKeep(form) && (keep.when ?? isOffline)()) {
          cancel();
          await keepSubmission(form, keep.store, formData, node);
          return async () => {};
        }
        return async ({ result, update }) => {
          if (keep !== undefined && canKeep(form) && isUnanswered(result)) {
            await keepSubmission(form, keep.store, formData, node);
            return;
          }
          form.submitting = false;
          const isInvalid = applyActionResult(form, result);
          // Before `update`, whose refresh takes time that the user can type in.
          if (result.type === "success") form.markSent?.("accepted");
          await update({ reset: false });
          if (isInvalid) await form.focusErrors?.(node);
        };
      });
      return () => enhanced.destroy();
    },
  };
}
