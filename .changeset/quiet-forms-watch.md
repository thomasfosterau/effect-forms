---
"@thomasfosterau/effect-forms-svelte": patch
---

Use the core `Path.isBlob` predicate in form serialisation, redaction and form-state readers, including runtimes without a global `Blob`.

Share one detached data snapshot between enhanced-form validation, change listeners and field tracking instead of snapshotting the whole form twice per edit.
