---
"@thomasfosterau/effect-forms": patch
---

`Command.plan`, and so `defineForm`, classifies a union of strings as `text`, such as `Schema.Union([Schema.Literal(""), CareKind])` for a field that may be blank. It threw before.
