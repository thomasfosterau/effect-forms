---
"@thomasfosterau/effect-forms": minor
---

`Command.plan` and `Command.inputLimits` classify a string field as `text` when its pattern refuses every sample value, such as `Schema.String.check(Schema.isPattern(/^\d*$/))` or a template literal. They threw before.
