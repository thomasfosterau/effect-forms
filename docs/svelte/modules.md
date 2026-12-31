# Modules

Each module is a namespace of the root entry, and importable on its own from its subpath. The names below are its members. `createForm` is also exported from the root by itself.

```ts
import { createForm, EntityForm } from "@thomasfosterau/effect-forms-svelte";
import { defineEntityForm } from "@thomasfosterau/effect-forms-svelte/EntityForm"; // = EntityForm.defineEntityForm
```

The `/kit` modules follow the same layout: see [/kit](kit.md).

| Module                                                                                                              | Exports                                                                                                                                                                                         |
| ------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`FormStore`](https://github.com/thomasfosterau/effect-forms/blob/trunk/packages/svelte/src/FormStore.svelte.ts)    | `createForm`, `FormStore`, `FieldHandle`, `FieldHost`, `FieldMeta`, `At` / `LensAt` (a focus or a function of the store's root), `FormOptions`, `StoreOptions`, `FormSeed`, `FormSchema` / `FormFields`, `DraftData`, `refinementsOf` — the reactive store above.                                                                                    |
| [`EntityForm`](https://github.com/thomasfosterau/effect-forms/blob/trunk/packages/svelte/src/EntityForm.ts)         | `defineEntityForm` — an ordered, key-checked field list over a core `Command.plan`, walked by one generic renderer component; its entry types (`ScalarEntry`, `SelectEntry`, `HiddenEntry`, `WidgetEntry`, …). |
| [`SvelteKit`](https://github.com/thomasfosterau/effect-forms/blob/trunk/packages/svelte/src/SvelteKit.ts)           | `applyActionResult` — apply a SvelteKit `ActionResult` (`ServerActionResult`) to a store (any `ServerStateTarget`); returns whether it consumed a validation failure.                                                     |
| [`Listeners`](https://github.com/thomasfosterau/effect-forms/blob/trunk/packages/svelte/src/Listeners.ts)           | `changeEvents` / `dispatchChange` and the `FormListeners` / `FieldListener` types — per-field and form-wide change listeners (linked fields).                                                   |
| [`Tainted`](https://github.com/thomasfosterau/effect-forms/blob/trunk/packages/svelte/src/Tainted.ts)               | The core's `Tainted` (deep-diff the data to compute the tainted tree), re-exported.                                                                                                                                                 |
| [`ClientValidate`](https://github.com/thomasfosterau/effect-forms/blob/trunk/packages/svelte/src/ClientValidate.ts) | `validateData` / `validateField` — validate the form, or one field, against the schema.                                                                                                         |
| [`EnhanceCore`](https://github.com/thomasfosterau/effect-forms/blob/trunk/packages/svelte/src/EnhanceCore.ts)       | Serialise data → form body, parse the response; the core's `Submission` update helpers, re-exported.                                                                                                                       |

The reactive store (`FormStore.svelte.ts`, rune-compiled) projects the core's headless [`Controller`](https://github.com/thomasfosterau/effect-forms/blob/trunk/packages/forms/src/Controller.ts) into runes: the controller decides what each edit, blur and submission does. The store itself is type-checked (by `vp check` and by `svelte-check`); its submitter-aware submit path (`enhance` → the posted `FormData`) is unit-tested in [`FormStore.svelte.test.ts`](https://github.com/thomasfosterau/effect-forms/blob/trunk/packages/svelte/tests/FormStore.svelte.test.ts).
