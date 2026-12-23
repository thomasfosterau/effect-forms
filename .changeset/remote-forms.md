---
"@thomasfosterau/effect-forms": minor
"@thomasfosterau/effect-forms-svelte": minor
---

Support SvelteKit's remote forms.

Svelte bindings:

- Add `remoteForm(builder, run, options?)` in `/kit/RemoteForm`: a SvelteKit remote form over a builder. It decodes the post, runs the builder's `refineEffect` refinements and the command, and reports their issues on the fields. `runtime` takes a `ManagedRuntime`, or `effect-sveltekit`'s `RequestRuntimeProvider`.
- Add the store's `remote` option: `createForm(builder, { remote: createPost, defaults })` with `<form {...form.props}>` submits through SvelteKit, with and without JavaScript, and shows its issues as `serverErrors`.
- Add `form.nameAt(focus, type?)`, the `name` for an input.

Core:

- Add `FormData.readUnticked(data, schema)`, which reads an absent required boolean as `false`, since an unticked checkbox posts nothing.
