---
"@thomasfosterau/effect-forms": minor
"@thomasfosterau/effect-forms-svelte": minor
---

An entity form definition can say more about its fields:

- `hint` on `text`, `textarea` and `select` entries: a line of guidance shown with the field.
- `f.hidden(key)`: a field with no control, posted as it was seeded, for a parent the route fixes.
- `type: "number"` and `type: "datetime-local"` on `text` entries.
- `definition.limitsFor(mode)`: each text and number field's `minlength`, `maxlength`, `min`, `max` and `step`, read off the command struct's checks by the new `Command.inputLimits`.

A renderer that walks `definition.entries` itself has a fourth entry to handle, `HiddenEntry` (`_tag: "hidden"`).
