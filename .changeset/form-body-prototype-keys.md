---
"@thomasfosterau/effect-forms": patch
---

Security: `FormData.formDataToObject` (and so `Form.validate` on a `Request` or `FormData`) no longer lets a posted field name write to `Object.prototype`. An entry whose path names `__proto__`, `constructor` or `prototype` is dropped, the parser only descends into containers it built itself (so `toString.x` creates an own `toString` object instead of writing to the inherited function), and an explicit array index above the new `FormData.maxArrayIndex` (1000) is dropped instead of allocating a sparse array of that length.
