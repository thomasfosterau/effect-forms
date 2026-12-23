---
"@thomasfosterau/effect-forms": minor
"@thomasfosterau/effect-forms-svelte": minor
---

Derive input types from the schema, and tie a form's errors to the browser's own validation.

Core:

- `constraintsFromSchema` now derives `type` (`number`, `checkbox`, `date`, `datetime-local`, `url`, `file`, and `email` / `url` / `date` / `time` from a `format` annotation) and `multiple`. Annotate a field with `formInput: { type, multiple, accept }` to choose for yourself.
- **Behaviour change:** spreading `field.constraints` now also sets `type`. A number with no usable step gets `step="any"`, so the browser accepts fractions. A boolean is `required` only as `Literal(true)`.
- Fix client validation of number inputs bound to a field that reads text (`FiniteFromString`): the bound number, or `null` once emptied, was rejected in the browser though the server accepted it. `FormData.readInputs` does the conversion.
- A field named after an attribute (`type`, `min`) is no longer mistaken for a constraint by `constraintAt`.
- Add `Controller.reportInput`, for what an input finds wrong with its text.

Svelte bindings:

- Add the attachments `form.validity({ report })` and `field.validity`. `"store"` turns what only the browser sees (`12e` in a number input) into the field's errors, `"native"` shows the field's errors in the browser's own bubble, and `"both"` is the default. `validityMessages` replaces the English messages.
- `field.attrs()` takes the input's type from the schema unless you pass one.
