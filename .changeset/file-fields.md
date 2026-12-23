---
"@thomasfosterau/effect-forms": minor
"@thomasfosterau/effect-forms-svelte": minor
---

Add file fields: allowed types, sizes and counts, checked in the browser before the upload.

Core:

- Add `FileField.make({ accept, maxSize })` and `FileField.many({ accept, maxSize, minItems, maxItems })`, and the check `FileField.isMimeType`. Constraints derive the input's `accept` from it.
- Add `State.withoutFiles`, which replaces each `File` with `{ name, size, type }` so a state can be serialised.
- **Behaviour change:** `FormData.formDataToObject` reads a file input with nothing chosen as absent, or as `[]` where the schema has a list. It was an empty, nameless `File`, which passed validation. A name posted once is read as a list of one where the schema reads only a list, so one file, or one option of a `<select multiple>`, no longer fails.
- When a server refuses a form, the controller keeps the files the user chose.
- Add `Constraints.hasFileInput`.

Svelte bindings:

- Add `form.files(focus)`: bind its `list` with `bind:files`, and read or change the files through `value`.
- `form.props`, `use:form.enhance` and `/kit`'s `enhanceForm` set `enctype="multipart/form-data"` on a form with file fields, and `enhance` logs a warning if the form names another.
- **Behaviour change:** `/kit`'s default `redact` replaces a posted file with `{ name, size, type }` instead of dropping it. A file left by your own `redact` is replaced too, where SvelteKit used to fail to serialise the answer.
