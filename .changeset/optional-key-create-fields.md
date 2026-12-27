---
"@thomasfosterau/effect-forms": minor
---

`Command.plan` reads a create field whose key is optional (`Schema.optionalKey`, `Schema.OptionFromOptionalKey`, a decoding default) as not required. A blank value is now left out of the payload, as it already was for `Schema.optional`, instead of being posted as `""`.
