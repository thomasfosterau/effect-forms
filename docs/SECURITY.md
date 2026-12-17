# Security

## Reporting a vulnerability

Report vulnerabilities privately through GitHub's [Report a vulnerability](https://github.com/thomasfosterau/effect-forms/security/advisories/new) button or to me@thomasfoster.au, not through public issues. Include a description, reproduction steps and the affected package and version.

## Supply chain

- Releases use npm trusted publishing; there is no long-lived npm token. The publish job runs in a protected environment with manual approval.
- Release jobs install with `--ignore-scripts`. Workflows default to `permissions: {}`, never persist checkout credentials, and pin actions to full commit SHAs.
- `minimumReleaseAge` holds new versions for 24 hours, as Dependabot waits 1 day. CI runs `pnpm audit --audit-level high`.
- The only runtime dependency is the core, from the bindings; `effect`, `svelte`, `@sveltejs/kit` and `@thomasfosterau/effect-ext` are peers.

## Handling untrusted submissions

- **Field names.** `FormData.formDataToObject` (and so `Form.validate` on a `Request` or `FormData`) drops any entry whose path names `__proto__`, `constructor` or `prototype`, only descends into nodes it built itself, and builds every array compacted (indexes only order the items, and one above `FormData.maxArrayIndex` (1000) is dropped), so a posted name can neither write to a prototype nor allocate a huge sparse array. It does not limit the number of entries: cap the body size where the request is received (SvelteKit's `BODY_SIZE_LIMIT`).
- **Echoed state.** `formAction` / `runFormAction` blank password-like fields and drop posted files from every state they send back (`redactSensitive`, the default `redact`).
- **Unexpected errors.** A command failure the classifier does not recognise answers a generic message by default; its cause is logged on the server, never sent to the browser, unless `unrecognised: "expose-message"` is set.
