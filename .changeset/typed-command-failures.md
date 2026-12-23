---
"@thomasfosterau/effect-forms": minor
"@thomasfosterau/effect-forms-svelte": minor
---

Return typed failures where the core used to throw or reject, trace the slow parts, and release a form's validator services.

**Breaking**

- `Command.createAdapter`, `Command.updateAdapter` and `Command.jsonRowsFromField` (and so an entity form's `adaptCreate` / `adaptUpdate`) return a `Result` instead of throwing on a malformed row list or structured field. The errors are now exported: `Command.InvalidJsonRowsError`, `Command.InvalidStructuredJsonError` and their union `Command.InvalidFieldPayload`. In an `Effect` command, replace `create(adaptCreate(input))` with `Effect.fromResult(adaptCreate(input)).pipe(Effect.flatMap(create))`; in a Promise command, `create(Result.getOrThrow(adaptCreate(input)))` throws as before. `AdaptOverrides` may still return a bare `TriState`, or now a `Result` of one.
- `FormData.requestToObject` returns an `Effect` failing with `UnreadableBody` instead of a rejecting Promise. Replace `await requestToObject(request)` with `yield* requestToObject(request)`, or `Effect.runPromise` at a Promise boundary.

**Added**

- Spans on `Form.validate`, async refinements, async field validators and controller submissions, named `effect-forms/<Module>.<function>`.

**Fixed**

- A `createForm` store releases its `layer` when the form unmounts, once any validator still using it has ended, and builds it again if the form is mounted again. Before, the layer's finalizers never ran.
