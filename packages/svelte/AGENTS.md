# packages/svelte — `@thomasfosterau/effect-forms-svelte`

Svelte 5 runes bindings for the core. Read the root [AGENTS.md](../../AGENTS.md) first.

## Boundary

- **Root entry (`src/index.ts`)** imports `svelte` and `@thomasfosterau/effect-forms` only (its published types also name `@thomasfosterau/effect-ext`'s `TriState` through `Command.AdaptOverrides`, hence the required peer) — never `@sveltejs/kit` or `$app/*`, so it works in any Svelte 5 app. fallow's `svelte` zone may import `forms`, never `kit`.
- **`/kit` entry (`src/kit/index.ts`)** is, with `kit/RemoteForm.ts`, the only place `@sveltejs/kit` and the `$app/*` virtuals appear (both optional peers; `@thomasfosterau/effect-jsonapi` is a type-only optional peer). `$app/*` is never bundled (`deps.neverBundle`) and resolves to the stubs in `tests/kit/` in tests: `app-server.stub.ts` runs SvelteKit's own remote form code, which it reaches by path, so a SvelteKit upgrade may need it changed.
- **Modules** are namespaces of their entry, each with its own subpath in `exports`; a new one joins the barrel, `exports` and the docs table. Only `createForm` and `formAction` are also exported flat. `DetachedData.svelte.ts`, `ErrorFocus.ts`, `Remote.ts`, `Validity.ts`, `kit/RunCommand.ts` and `kit/Runtime.ts` are internal. `kit/RemoteForm.ts` has a subpath but stays out of the `/kit` barrel, which browser code imports: it imports `$app/server`, which can't load there.
- The core is consumed through its `exports` (`dist/`), as a consumer would; every task here has a `build` edge on it.

## Invariants

- **`FormStore.svelte.ts` stays a `.svelte.ts` module.** `vp pack` runs `unbundle: true` so it keeps its `.svelte.js` extension in `dist/`, which the consumer's Svelte compiler needs to process its runes. Rune compile errors only surface in `tests/FormStore.svelte.test.ts` (through the `svelte()` Vite plugin), not in `tsc` or svelte-check.
- **The store adds no form behaviour.** What an edit, blur, reset or submission does is the core's `Controller`; the store owns the live `$state` `data`, hands the controller plain snapshots of it (`#handOver`), and copies the controller's state back into runes (`#project`). Behaviour goes in `packages/forms/src/Controller.ts`, tested there.
- **Client and server errors are separate sources** (`Errors.SourcedErrors`): a client revalidation never clears a server error on another field; a field's own change does.
- **Index-shifting array mutations remap per-index state** (touched flags, errors) so it keeps following its row.
- **Public Promise / action boundaries** (`idempotentCreate`, `runFormAction`, `formAction`, the store's `storeRuntime` over `FetchHttpClient.layer`, which runs its controller and its default POST, with validators' services taken from the runtime built from `options.layer`, which each run holds and unmounting releases) are where Effects run; everything inside them stays an `Effect`.

## Coverage

The root `vite.config.ts` gates the pure modules at 80% (`test.coverage.thresholds`); the rune store is exercised by its own suite but excluded from the threshold.
