/**
 * `@thomasfosterau/effect-forms-svelte/kit` — the SvelteKit-only half of the
 * bindings: derived form actions and the idempotent client-id create retry
 * ({@link FormAction}), JSON:API error routing ({@link CommandFailure},
 * {@link Pointer}), `$app/forms` glue ({@link Enhance}), total readers over
 * `PageProps["form"]` ({@link FormStateReaders}), redaction ({@link Redact}),
 * and failure routing for action-only routes ({@link ActionRedirect}).
 *
 * Each module is a namespace here, and importable on its own from
 * `@thomasfosterau/effect-forms-svelte/kit/<Module>`. {@link formAction} is
 * also exported by itself. `/kit/RemoteForm` isn't part of this entry, since
 * `$app/server` can't load in the browser.
 *
 * Needs `@sveltejs/kit` (an optional peer of the package, required by this
 * entry). The JSON:API error shape is `@thomasfosterau/effect-jsonapi`'s
 * (an optional peer, used for its types only).
 *
 * @module effect-forms-svelte/kit
 */

export * as ActionRedirect from "./ActionRedirect.ts";
export * as CommandFailure from "./CommandFailure.ts";
export * as Enhance from "./Enhance.ts";
export * as FormAction from "./FormAction.ts";
export { formAction } from "./FormAction.ts";
export * as FormStateReaders from "./FormStateReaders.ts";
export * as Pointer from "./Pointer.ts";
export * as Redact from "./Redact.ts";
