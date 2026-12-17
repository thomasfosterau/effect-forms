---
"@thomasfosterau/effect-forms": minor
---

Derived native constraints and the form-body parser no longer disagree with the schema.

- `Constraints.constraintsFromSchema` emits `pattern` only from an `isPattern` anchored at both ends, with no `i` / `m` / `s` / `y` flag and valid under the `v` flag browsers compile it with, and strips the anchors HTML adds itself (`/^[a-z]+$/` → `pattern: "[a-z]+"`); any other pattern is left to validation. An exclusive bound (`isGreaterThan` / `isLessThan`) no longer becomes an inclusive `min` / `max`, except on an integer field, where it tightens to the next integer (`Int` with `isGreaterThan(0)` → `min: 1`). `step` is emitted only when `min`, HTML's step base, is a multiple of it. Several bounds of one kind keep the tighter. Pass `overrides` to restore an attribute you know is safe.
- `Coerce.numberFromField` treats a whitespace-only field as blank (carry forward, or clear on the nullable path) instead of `0`.
- `FormData.formDataToObject` (and so `Form.validate` and `Form.parse`) builds arrays compacted in index order, so gapped indexes (`items[0]`, `items[2]`) no longer leave holes. It takes an optional `schema`: where its encoded side expects a record, all-digit tokens stay keys (`qty[1042]` under `Schema.Record` is `{ "1042": … }`); `Form` passes its own schema. A node mixing indexes and names is an object (`a[0]` with `a.name` keeps both), and a repeated indexed name collects its values like a repeated bare one. `maxArrayIndex` now applies only where an array is built. Code that read sparse arrays or relied on the last repeated indexed value should expect compacted arrays and collected values. `requestToObject` takes the same optional `schema`.
