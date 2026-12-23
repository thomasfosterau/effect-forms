---
"@thomasfosterau/effect-forms-svelte": minor
---

**Breaking:** export each module as a namespace, and from its own subpath, as the core does.

The root entry now exports `ClientValidate`, `EnhanceCore`, `EntityForm`, `FormStore`, `Listeners`, `SvelteKit` and `Tainted`, and `/kit` exports `ActionRedirect`, `CommandFailure`, `Enhance`, `FormAction`, `FormStateReaders`, `Pointer` and `Redact`. Only `createForm` (root) and `formAction` (`/kit`) stay exported by themselves.

To migrate, import a name from its module's subpath, or through the namespace:

```ts
// Before
import {
  applyActionResult,
  defineEntityForm,
  FormStore,
} from "@thomasfosterau/effect-forms-svelte";
import { enhanceForm, issuesFor } from "@thomasfosterau/effect-forms-svelte/kit";

// After
import { defineEntityForm } from "@thomasfosterau/effect-forms-svelte/EntityForm";
import { FormStore } from "@thomasfosterau/effect-forms-svelte/FormStore";
import { applyActionResult } from "@thomasfosterau/effect-forms-svelte/SvelteKit";
import { enhanceForm } from "@thomasfosterau/effect-forms-svelte/kit/Enhance";
import { issuesFor } from "@thomasfosterau/effect-forms-svelte/kit/FormStateReaders";
```

| Entry  | Names                                                                                                                                      | Module             |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------ | ------------------ |
| root   | `FormStore`, `FieldHandle`, `refinementsOf` and the form option types                                                                      | `FormStore`        |
| root   | `defineEntityForm` and its entry types                                                                                                     | `EntityForm`       |
| root   | `applyActionResult`, `ServerActionResult`, `ServerStateTarget`                                                                             | `SvelteKit`        |
| root   | `changeEvents`, `dispatchChange` and the listener types                                                                                    | `Listeners`        |
| root   | `computeTainted`, `deepEqual`, `isAnyTainted`, `isTaintedAt`, `taintedLeafPaths`, `TaintedFields`                                          | `Tainted`          |
| root   | `validateData`, `validateField`                                                                                                            | `ClientValidate`   |
| root   | `objectToEntries`, `objectToFormData`, `isActionResponse`, `parseActionResult`, `resultToUpdate`, `computeDataApplication` and their types | `EnhanceCore`      |
| `/kit` | `runFormAction`, `idempotentCreate` and the action types                                                                                   | `FormAction`       |
| `/kit` | `jsonapiFailure`                                                                                                                           | `CommandFailure`   |
| `/kit` | `enhanceForm`, `EnhanceTarget`, `EnhancedFormProps`                                                                                        | `Enhance`          |
| `/kit` | `formStateOf`, `issuesFor`, `rootIssuesOf`, `valueOf`, `ActionFormState`                                                                   | `FormStateReaders` |
| `/kit` | `fieldFromPointer`, `pathFromPointer`                                                                                                      | `Pointer`          |
| `/kit` | `redactSensitive`                                                                                                                          | `Redact`           |
| `/kit` | `userFixableMessage`, `withFailureParams`                                                                                                  | `ActionRedirect`   |
