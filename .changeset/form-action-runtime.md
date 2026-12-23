---
"@thomasfosterau/effect-forms": minor
"@thomasfosterau/effect-forms-svelte": minor
---

`/kit`'s `formAction` and `runFormAction` take a `runtime`, so a command, a refinement or a schema can need services. `formAction` takes what `remoteForm` does (`{ run: () => managedRuntime }`, or `effect-sveltekit`'s `RequestRuntimeProvider`), and `runFormAction` a `ManagedRuntime`. It is required exactly when something needs a service. Its tracer and loggers apply to the whole action. Add the types `FormAction`, `EffectRunner`, `RequestRuntime`, `WithRuntime` and `NoRuntime`.
