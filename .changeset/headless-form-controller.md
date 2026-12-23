---
"@thomasfosterau/effect-forms": minor
"@thomasfosterau/effect-forms-svelte": minor
---

Add `Controller`: a headless form holding the touched / dirty / tainted bookkeeping, mode-gated errors, per-row state remapping, async validation and submission lifecycle that used to live in the Svelte store. The store now projects it, with the same API. `Tainted` and `Submission` move to the core and stay exported from the Svelte bindings.

Fixes in the Svelte store:

- A mounted form in `onChange` mode no longer fails with `effect_update_depth_exceeded` on the first edit.
- `insertItem` keeps each row's server errors on its row. `insertItem`, `replaceItem` and `clearItems` now run the array's own change validators at once, as `append` and `removeItem` do.
- A change listener that writes to the form no longer stops the changed field's own validators from running.
- A changed `Date` or `File` counts as tainted.
- `isTainted` updates after a successful auto-submit, and an edit made while an `onChange` auto-submit was in flight is submitted afterwards.
- `reset` cancels a pending debounced validation.
