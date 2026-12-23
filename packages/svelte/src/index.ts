/**
 * `@thomasfosterau/effect-forms-svelte` — Svelte 5 (runes) bindings for
 * `@thomasfosterau/effect-forms`. {@link createForm} is the entry point:
 * a reactive form store with progressive-enhancement `enhance`, tainted
 * tracking, lifecycle events, and optional client-side validation against the
 * same Effect Schema the server uses.
 *
 * Each module is a namespace here, and importable on its own from
 * `@thomasfosterau/effect-forms-svelte/<Module>`. `createForm` is also
 * exported by itself.
 *
 * @module effect-forms-svelte
 */

export * as ClientValidate from "./ClientValidate.ts";
export * as EnhanceCore from "./EnhanceCore.ts";
export * as EntityForm from "./EntityForm.ts";
export * as FormStore from "./FormStore.svelte.ts";
export { createForm } from "./FormStore.svelte.ts";
export * as Listeners from "./Listeners.ts";
export * as SvelteKit from "./SvelteKit.ts";
export * as Tainted from "./Tainted.ts";
