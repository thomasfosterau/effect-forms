---
"@thomasfosterau/effect-forms": minor
"@thomasfosterau/effect-forms-svelte": minor
---

Keep what a field's own validators say, and let a form be sent again after a server error.

- **Behaviour change:** `validate()` (and a `Controller`'s `advance` in a form without steps) answers whether the browser finds the form valid. A server error left from the last submission no longer makes it `false`, so `onSubmit: ({ cancel }) => { if (!form.validate()) cancel(); }` doesn't block the next attempt. `isValid` still counts both.
- Validating the whole form no longer drops the messages of per-field validators, which let a debounced `onChange` auto-submit send a value they refused. A validator that passes no longer hides the schema's message, or another validator's.
- An array edit moves per-field validator messages and dirty flags with their row, and the answer of an async validator about a row that has since moved is dropped.
- `ControllerState` gains `fieldFindings`.
