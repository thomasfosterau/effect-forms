---
"@thomasfosterau/effect-forms-svelte": minor
---

Security: `formAction` and `runFormAction` are now safe by default.

- An unrecognised command failure (a thrown `Error`, an Effect defect) is logged and answered with the generic `Request could not be completed`, no longer with the error's own message, which could carry SQL, constraint names or internal hosts. To keep the old behaviour, pass `unrecognised: "expose-message"`.
- `redact` defaults to the new `redactSensitive`, which blanks password-like fields (`password`, `newPassword`, `client_secret`, `pin`, `otp`, `cvc`, …) and drops posted `File`s in every state echoed back to the browser. A custom `redact` replaces it; compose with `redactSensitive` to keep it, or pass `redact: (state) => state` for the old behaviour.
