---
"@thomasfosterau/effect-forms": minor
---

Add `Path.isBlob`, a shared Blob / File predicate that also works when the runtime has no global `Blob`.

Rename `FieldValidators.asyncDebounceMs` and `ResolvedFieldTrigger.asyncDebounceMs` to `asyncDebounce`. The new option and `runAsyncFieldValidator`'s debounce parameter accept `Duration.Input`, so numeric milliseconds still work alongside values such as `"300 millis"`.
