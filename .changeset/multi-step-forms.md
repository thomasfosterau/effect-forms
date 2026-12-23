---
"@thomasfosterau/effect-forms": minor
"@thomasfosterau/effect-forms-svelte": minor
---

Add multi-step forms, which validate a step at a time in the browser and on the server, with or without JavaScript.

Core:

- Add `FormBuilder.steps([{ id, fields }, …])`. `refine` and `refineEffect` can name the fields they read (`refine(["password", "confirm"], predicate)`), which decides the step they run in.
- Add `validateStep(step, input)` to the form `Form.fromBuilder` answers, and `submit(input)` and `steps` to every `Form`. Code that builds a `Form` by hand must add both.
- Add the `Steps` module, `State.atErrors`, and `step` on `FormState`.
- Add `next`, `back` and `stepsOf` to `Controller`.

Svelte bindings:

- Add `form.step`, `form.isLastStep`, `form.next()`, `form.back()`, `form.stepErrors(id)` and `form.stepInputs`. Submitting before the last step goes to the next one.
- `/kit`'s `formAction` answers a step before the last with the form at the next step, and runs the command only once the whole form is valid. `enhanceForm` changes step in the browser.
