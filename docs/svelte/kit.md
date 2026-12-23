# /kit

`@thomasfosterau/effect-forms-svelte/kit` holds the SvelteKit form-action glue: the derived page action, the JSON:API error routing, the idempotent create retry, the `$app/forms` enhance, the `PageProps["form"]` readers, and failure routing for action-only routes. The root entry (`@thomasfosterau/effect-forms-svelte`) stays framework-neutral Svelte; only `/kit` imports `@sveltejs/kit` and `$app/forms`.

Each module is a namespace of `/kit`, and importable on its own from `/kit/<Module>`. `formAction` is also exported from `/kit` by itself.

| Module | Member | What it does |
| --- | --- | --- |
| `FormAction` | `formAction(form, run, locationFor, options?)` | A page action: validate, run the command, then `redirect(303)`, `fail(status, { form })` or `fail(500, { message })` |
| | `runFormAction(form, request, run, locationFor, options?)` | The same, as a framework-neutral `Result.FormActionResult` |
| | `idempotentCreate(create, fetchExisting, classify?)` | A classified 409 on the caller's own client id resolves as success |
| `CommandFailure` | `jsonapiFailure`, `routed`, `message`, … | Classify a command failure into routed JSON:API errors or a root message |
| `Pointer` | `fieldFromPointer(pointer)` | `/data/attributes/<field>…` → `Option<field>` |
| | `pathFromPointer(pointer)` | `/data/attributes/<field>/…` → `Option<FormPath>` (the whole attribute path, integers as indices) |
| `Redact` | `redactSensitive(state)` | The default `redact`: blanks password-like fields and drops posted files |
| `Enhance` | `enhanceForm(store)` | Spreadable `<form>` props on `$app/forms` `enhance` |
| `FormStateReaders` | `formStateOf` / `issuesFor` / `rootIssuesOf` / `valueOf` | Total readers over `PageProps["form"]`: `formStateOf` answers an `Option`, which the others take; `issuesFor` / `valueOf` take a field's `Focus` |
| `ActionRedirect` | `userFixableMessage` / `withFailureParams` | Redirect-with-query failure routing for routes that have no page |

### Peers

- `@thomasfosterau/effect-ext` (`^0.1.0 || ^0.2.0 || ^0.3.0 || ^0.4.0 || ^0.5.0 || ^0.6.0 || ^0.7.0 || ^0.8.0 || ^0.9.0 || ^0.10.0 || ^0.11.0 || ^0.12.0 || ^0.13.0`) is a **required** peer: `defineEntityForm`'s `adaptOverrides` return its `TriState` (`Command.AdaptOverrides`). Import it from `@thomasfosterau/effect-ext/TriState`.
- `@sveltejs/kit` (`^3.0.0`) is an **optional** peer of the package and **required** by `/kit`. SvelteKit 2 is not supported. The repository's tests run against the SvelteKit version pinned in its `pnpm-workspace.yaml`.
- `$app/forms` is a SvelteKit virtual module, not a dependency. It resolves because SvelteKit compiles this package (its `exports` carry the `svelte` condition), so `/kit` only works inside a SvelteKit build.
- `@thomasfosterau/effect-jsonapi` (`>=0.18.0`) is an **optional** peer used **for its types only**. `CommandFailure.ErrorObject` is `Document.ErrorObject`. At runtime a failure is recognised by its `_tag`, so an application's own `JsonapiError` with the same shape is recognised too.

### Commands and failures

A page action command is `(input, event) => Promise<O> | Effect<O, E>`; a framework-neutral `runFormAction` command is `(input, signal) => Promise<O> | Effect<O, E>`. An Effect command must have no requirements left, and its typed failure `E` reaches the classifier as itself. A Promise's rejection (or a synchronous throw) reaches it as a `CommandFailure.CommandRejected` whose `cause` is the original value; `unrecognised: "throw"` and `idempotentCreate` rethrow that original value, not the wrapper. Provide them first, e.g. with the application's `ManagedRuntime`. `locationFor(output, input)` builds the redirect, and must return a same-origin path such as `/organisations/${id}`. SvelteKit 3's `redirect` rejects an external location unless it is given `{ external }`, which `formAction` never passes, so an absolute URL on another origin (or a protocol-relative `//host/...`) makes the action throw an `Error` after the command has run. To send the user off-site, redirect to a same-origin route that performs the external redirect itself. `runFormAction` returns the location unchecked.

`runFormAction` and `formAction` run validation and the command with the request's `AbortSignal`. Aborting the request interrupts async refinements and Effect command fibers, and Promise commands receive the same signal so they can abort their own work. An aborted action rejects with `request.signal.reason` instead of logging an unrecognised failure or answering 500. Standalone `idempotentCreate` returns a function accepting an optional second `signal` argument, forwarded to both `create` and `fetchExisting`.

`jsonapiFailure`, the default classifier, recognises:

- `{ _tag: "JsonapiError", status, errors }`: effect-jsonapi's `ServerErrors.JsonapiError`, or any error of the same shape. Each error object goes to the field its `source.pointer` names (the whole attribute path: `/data/attributes/address/street` lands on `address.street`, `/data/attributes/tags/0` on `tags[0]`; see `pathFromPointer`), or to the root (the store's `formErrors`, `_errors` in the tree), at the cause's own status. `errors` must be an array of well-formed JSON:API error objects (checked against `Document.ErrorObject`'s shape); otherwise the failure is not recognised.
- `{ _tag: "ErrorResponse", status, message, document }`: effect-jsonapi's client-side decoded error. The document's error objects are routed as above. With no document (or one without well-formed error objects), the message goes to the root.
- An `Error` with a numeric `status`, such as a transport's 413: its message goes to the root.
- A `CommandRejected`: its `cause`, by the rules above.

Anything else, and any defect in an Effect command, is unexpected. By default it is logged (`Effect.logError`) and becomes `fail(500, { message })` with the generic message `Request could not be completed`, so no driver, SQL or upstream error text reaches the browser. Pass `unrecognised: "throw"` to hand it to `handleError` instead, or `unrecognised: "expose-message"` to answer with the cause's own `Error` message, for commands whose errors are known to be safe to show. `classify` replaces the classifier; compose with `CommandFailure.jsonapiFailure` to extend it. `idempotent: { clientId, fetchExisting }` turns on the client-id retry, using the same classifier to recognise a 409. Standalone `idempotentCreate` accepts an optional third `classify` argument. Action-only routes can pass a classifier as `userFixableMessage(cause, fallback, classify)`; its default composes `jsonapiFailure` with the legacy `HttpError` 400 case, and only classified 400, 409 and 422 failures redirect with a message.

### Redaction

`redact` runs on every state echoed back to the browser (an invalid submission and a routed command failure), whose `data` is otherwise the submitted values. It defaults to `redactSensitive`, which blanks every string under a field whose name contains a word such as `password`, `passphrase`, `passcode`, `secret`, `pin`, `otp`, `cvc` or `cvv` (in camelCase, snake_case or kebab-case: `newPassword`, `client_secret`), and replaces every posted `File` with its `{ name, size, type }` (or drops it, under such a field). Any `File` a `redact` of your own leaves in is replaced the same way, because SvelteKit can't serialise one. A `redact` of your own replaces the default, so compose with it to keep that: `redact: (state) => blankApiKey(redactSensitive(state))`. Pass `redact: (state) => state` only if the form holds no secrets at all.

### Multi-step forms

`formAction` takes a form with [steps](../forms/builder.md#steps) as it is. A step before the last answers `{ form }` at the next step, or `fail(400, { form })` at the same one. The command runs only when the whole form is valid, and a failure it routes to a field shows that field's step. Give the store what the action answered, so the page also works without JavaScript:

```svelte
<script lang="ts">
  let { form: answered } = $props();
  const form = createForm(join, { id: "join" });
  if (answered?.form) form.restore(answered.form);
</script>

<form {...enhanceForm(form)}>
  {#each form.stepInputs as input (input.name)}<input {...input} />{/each}
  <!-- the fields of form.step, as in "The store" -->
</form>
```

With JavaScript, `enhanceForm` changes step in the browser and posts only the last one.

`redact` applies to every step's answer, so without JavaScript a password typed in an earlier step is blank by the last. Ask for passwords in the last step.

The runnable copy is [`packages/svelte/tests/kit/examples/Join.svelte`](https://github.com/thomasfosterau/effect-forms/blob/trunk/packages/svelte/tests/kit/examples/Join.svelte) and its action, [`join.page.server.ts`](https://github.com/thomasfosterau/effect-forms/blob/trunk/packages/svelte/tests/kit/examples/join.page.server.ts).

### Worked example: a login action

A hand-written sign-in action typically hand-rolls validation, password blanking, 401 → generic message, a rethrow for anything else, and a same-origin redirect. With `/kit` it becomes:

```ts
// src/routes/login/+page.server.ts
import { Form, State } from "@thomasfosterau/effect-forms";
import { CommandFailure, formAction } from "@thomasfosterau/effect-forms-svelte/kit";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { SessionCallError } from "#lib/server/api/binding";
import { safeRedirect } from "#lib/redirects";

const SignInFields = Schema.Struct({
  email: Schema.String,
  password: Schema.String,
  redirectTo: Schema.optional(Schema.String),
});

const signInForm = Form.make(SignInFields, {
  defaults: { email: "", password: "", redirectTo: undefined },
  id: "sign-in",
});

type SignIn = typeof SignInFields.Type;

/** Blank the password before a state is echoed back to the browser. */
const blankPassword = (state: State.FormState<SignIn>): State.FormState<SignIn> => ({
  ...state,
  data: { ...state.data, password: "" },
});

/** A 401 → one generic whole-form message (never reveal whether the email exists). */
const classify: CommandFailure.Classify = (error) =>
  error instanceof CommandFailure.CommandRejected &&
  error.cause instanceof SessionCallError &&
  error.cause.status === 401
    ? Option.some(CommandFailure.message(401, "Invalid email or password"))
    : Option.none();

export const actions = {
  default: formAction(
    signInForm,
    (input, { locals }) =>
      locals.session.signIn({ email: input.email, password: input.password, rememberMe: true }),
    (_, input) => safeRedirect(Option.fromUndefinedOr(input.redirectTo), "/"),
    { classify, redact: blankPassword, unrecognised: "throw" },
  ),
};
```

The runnable copy is [`packages/svelte/tests/kit/examples/login.page.server.ts`](https://github.com/thomasfosterau/effect-forms/blob/trunk/packages/svelte/tests/kit/examples/login.page.server.ts). [`login.example.test.ts`](https://github.com/thomasfosterau/effect-forms/blob/trunk/packages/svelte/tests/kit/login.example.test.ts) runs it against the real `@sveltejs/kit`, covering the success redirect, the off-site `redirectTo` guard, the 401 with a blanked password, and the rethrow.

The page renders server state without a client store:

```svelte
<script lang="ts">
  import { Focus } from "@thomasfosterau/effect-forms";
  import { formStateOf, issuesFor, rootIssuesOf, valueOf } from "@thomasfosterau/effect-forms-svelte/kit/FormStateReaders";
  import type { Login } from "#lib/schemas";
  let { form } = $props();
  const state = $derived(formStateOf(form));
  const email = Focus.root<typeof Login.Encoded>().key("email");
</script>

<form method="post">
  {#each rootIssuesOf(state) as message}<p role="alert">{message}</p>{/each}
  <input name={Focus.name(email)} value={valueOf(state, email)} />
  {#each issuesFor(state, email) as message}<small>{message}</small>{/each}
  <input name="password" type="password" />
</form>
```

With a client store, spread `Enhance.enhanceForm(form)` onto the `<form>` instead.
