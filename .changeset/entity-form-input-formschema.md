---
"@thomasfosterau/effect-forms": minor
"@thomasfosterau/effect-forms-svelte": minor
---

`Command.FormInputField` is now `Schema.Codec<FormInputValue, FormInputValue>` — a service-free codec whose decoded and encoded sides are both `string | undefined` — so the struct `Command.formInputFields` builds decodes to a form schema over `Command.FormInputRecord`. `EntityFormDefinition.createInput` / `updateInput` are typed accordingly (a `FormSchema` over `Command.FormInputRecord`, exported as `EntityFormInput`), and a renderer can now seed a store directly with `createForm({ schema: definition.createInput, defaults: definition.createDefaults })`, with no `FormStore` constructor and no casts.

Under 0.x this ships as a minor: the narrowed `FormInputField` is a breaking type change for any `inputOverrides` entry that was a wider codec, though every schema the derivation itself produces still fits.
