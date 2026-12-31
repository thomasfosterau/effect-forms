---
"@thomasfosterau/effect-forms-svelte": minor
---

Forms whose boxes aren't their command's fields, and forms that work offline:

- `defineForm` builds a definition from the all-string structs a form posts, rather than from its commands. It returns the new `FormDefinition`, which `EntityFormDefinition` now extends, so one renderer takes either. A component or a `load` can call it with fields known only at run time.
- `f.select` takes `options: () => [{ value, label }]` in place of `optionLabels`, over a field of any kind. `SelectEntryOptions` is now a union, so a renderer reads `optionLabels` only where `options` is absent.
- `limits` on a text entry sets `minlength`, `maxlength`, `min`, `max` and `step` over the schema's own.
- `enhanceForm(form, { keep: { when, store } })` stores a submission on the device while offline, or when the request gets no answer. An answer that is an error still shows as one.
- `form.sent` says how the last submission went through (`accepted` or `kept`) until the next starts, and the `onSent` option is called with it. `form.markSent` and `form.setServerErrors` do the same for a submission made some other way.

`enhanceForm` now applies the store's `resetForm` option after a success. It ignored the option before: remove it from a store whose form should keep what was typed.
