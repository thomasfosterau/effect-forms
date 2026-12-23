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

import { enhance } from "$app/forms";
import { type Attachment, createAttachmentKey } from "svelte/attachments";
import type { FormEncoding } from "../FormStore.svelte.ts";
import { applyActionResult, type ServerStateTarget } from "../SvelteKit.ts";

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
}

/** The spreadable `<form>` props: the POST method plus the enhance attachment under its symbol key. */
export interface EnhancedFormProps extends FormEncoding {
  readonly method: "post";
  readonly [attachmentKey: symbol]: Attachment<HTMLFormElement>;
}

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
 */
export function enhanceForm<A>(form: EnhanceTarget<A>): EnhancedFormProps {
  return {
    method: "post",
    ...form.encoding,
    [createAttachmentKey()]: (node: HTMLFormElement) => {
      const enhanced = enhance(node, ({ cancel }) => {
        if (form.isLastStep === false && form.next !== undefined) {
          cancel();
          void form.next(node);
          // Nothing was sent, so there is no result to handle.
          return async () => {};
        }
        form.submitting = true;
        return async ({ result, update }) => {
          form.submitting = false;
          const isInvalid = applyActionResult(form, result);
          await update({ reset: false });
          if (isInvalid) await form.focusErrors?.(node);
        };
      });
      return () => enhanced.destroy();
    },
  };
}
