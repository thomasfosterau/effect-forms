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
| [`EntityForm`](https://github.com/thomasfosterau/effect-forms/blob/trunk/packages/svelte/src/EntityForm.ts)         | `defineEntityForm` — an ordered, key-checked field list over a core `Command.plan`, walked by one generic renderer component; `defineForm` — the same over the all-string structs the form posts (see [Form definitions](#form-definitions)); its entry types (`ScalarEntry`, `SelectEntry`, `HiddenEntry`, `WidgetEntry`, …). |
| [`SvelteKit`](https://github.com/thomasfosterau/effect-forms/blob/trunk/packages/svelte/src/SvelteKit.ts)           | `applyActionResult` — apply a SvelteKit `ActionResult` (`ServerActionResult`) to a store (any `ServerStateTarget`); returns whether it consumed a validation failure.                                                     |
| [`Listeners`](https://github.com/thomasfosterau/effect-forms/blob/trunk/packages/svelte/src/Listeners.ts)           | `changeEvents` / `dispatchChange` and the `FormListeners` / `FieldListener` types — per-field and form-wide change listeners (linked fields).                                                   |
| [`Tainted`](https://github.com/thomasfosterau/effect-forms/blob/trunk/packages/svelte/src/Tainted.ts)               | The core's `Tainted` (deep-diff the data to compute the tainted tree), re-exported.                                                                                                                                                 |
| [`ClientValidate`](https://github.com/thomasfosterau/effect-forms/blob/trunk/packages/svelte/src/ClientValidate.ts) | `validateData` / `validateField` — validate the form, or one field, against the schema.                                                                                                         |
| [`EnhanceCore`](https://github.com/thomasfosterau/effect-forms/blob/trunk/packages/svelte/src/EnhanceCore.ts)       | Serialise data → form body, parse the response; the core's `Submission` update helpers, re-exported.                                                                                                                       |

The reactive store (`FormStore.svelte.ts`, rune-compiled) projects the core's headless [`Controller`](https://github.com/thomasfosterau/effect-forms/blob/trunk/packages/forms/src/Controller.ts) into runes: the controller decides what each edit, blur and submission does. The store itself is type-checked (by `vp check` and by `svelte-check`); its submitter-aware submit path (`enhance` → the posted `FormData`) is unit-tested in [`FormStore.svelte.test.ts`](https://github.com/thomasfosterau/effect-forms/blob/trunk/packages/svelte/tests/FormStore.svelte.test.ts).

## Form definitions

`defineEntityForm` pairs the entries with a create and an update command, and gives back adapters from the posted strings to each. Use `defineForm` when a form's boxes aren't its command's fields:

- several boxes make one command field (a latitude and a longitude make a location);
- a value is the form's own, such as the stored timestamp an update is compared with;
- the fields are known only once the page has loaded;
- the commands can't reach the browser.

```ts
import { defineForm } from "@thomasfosterau/effect-forms-svelte/EntityForm";

const Place = Schema.Struct({
  name: Schema.String.check(Schema.isMinLength(1)),
  latitude: Schema.String,
  longitude: Schema.String,
});

export const placeForm = defineForm(
  {
    create: Place,
    update: Schema.Struct({ ...Place.fields, id: Schema.String }),
    submit: { create: () => "Add place", update: () => "Save place" },
  },
  (f) => [
    f.text("name", { label: () => "Name", required: true }),
    f.text("latitude", { label: () => "Latitude", type: "number", limits: { min: -90, max: 90 } }),
    f.text("longitude", { label: () => "Longitude", type: "number", limits: { min: -180, max: 180 } }),
  ],
);
```

Every field of both structs is a string, and the structs are what the form posts and what the store validates, a check of the struct as a whole included. A blank box posts `""`, so a field that may be left blank must accept it. An `id` in `create` is a client-generated one. There are no adapters: map the posted values to your command yourself. A form with only one mode takes the same struct twice. A component or a `load` can call `defineForm` with the fields it has just worked out.

A renderer takes a `FormDefinition`, which both constructors return.

**Options known at render time.** `f.select` takes `optionLabels` for an enum field, whose values come from its schema, or `options: () => [{ value, label }]` for any field. Include the stored value, or the select can't show it.
