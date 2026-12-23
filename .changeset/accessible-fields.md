---
"@thomasfosterau/effect-forms": minor
"@thomasfosterau/effect-forms-svelte": minor
---

Add accessible fields, an error summary, and focus on a failed submission.

Svelte bindings:

- `field.attrs(type)` returns an input's `id`, `name`, `type`, native constraints, `aria-invalid`, `aria-describedby` and `onblur` to spread. `field.id` and `field.errorsId` are the same on the server and in the browser.
- `form.errorSummary` lists every visible field message with its field's id and label. Labels come from the `labels` option, then the Schema `title` annotation, then the field's name. `form.summaryProps` marks the element that shows it.
- **Behaviour change:** after a failed submission, focus now moves to the first invalid field and the page scrolls to it. Choose with `focusOnError: "first-invalid" | "summary" | false` and `scrollToError: "smooth" | "auto" | false`; `focusOnError: false` restores the old behaviour. `form.focusErrors(node?)` does the same on demand, and `/kit`'s `enhanceForm` calls it.
- **Behaviour change:** when `onSubmit` cancels a form that `validate()` found invalid, the form counts as posted (`isPosted`), so its errors show through `visibleErrors`.
- `field.meta.status` and `form.statusAt(focus)` are `NotValidated`, `Validating`, `Valid` or `Invalid`.

Core:

- Add `Summary` (`make`, `fieldId`, `errorsId`, `labelOf`), `Field.titleAt`, `Controller.fieldStatus`, `Controller.isValidatingAt` and `Controller.refuse`. `ControllerState` gains `verdicts`.
