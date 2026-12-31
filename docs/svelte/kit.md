# /kit

`@thomasfosterau/effect-forms-svelte/kit` holds the SvelteKit form-action glue: the derived page action, the JSON:API error routing, the idempotent create retry, the `$app/forms` enhance, the `PageProps["form"]` readers, and failure routing for action-only routes. The root entry (`@thomasfosterau/effect-forms-svelte`) stays framework-neutral Svelte; only `/kit` imports `@sveltejs/kit` and `$app/*`.

Each module is a namespace of `/kit`, and importable on its own from `/kit/<Module>`. `formAction` is also exported from `/kit` by itself. `RemoteForm` is importable only from `/kit/RemoteForm`: it needs `$app/server`, which can't load in the browser.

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
| `RemoteForm` | `remoteForm(builder, run, options?)` | A SvelteKit remote form over a builder: see [Remote forms](#remote-forms) |
| `ActionRedirect` | `userFixableMessage` / `withFailureParams` | Redirect-with-query failure routing for routes that have no page |

### Peers

- `@thomasfosterau/effect-ext` (`^0.1.0 || ^0.2.0 || ^0.3.0 || ^0.4.0 || ^0.5.0 || ^0.6.0 || ^0.7.0 || ^0.8.0 || ^0.9.0 || ^0.10.0 || ^0.11.0 || ^0.12.0 || ^0.13.0 || ^0.14.0 || ^0.15.0 || ^0.16.0 || ^0.17.0`) is a **required** peer: `defineEntityForm`'s `adaptOverrides` return its `TriState` (`Command.AdaptOverrides`). Import it from `@thomasfosterau/effect-ext/TriState`.
- `@sveltejs/kit` (`^3.0.0`) is an **optional** peer of the package and **required** by `/kit`. SvelteKit 2 is not supported. The repository's tests run against the SvelteKit version pinned in its `pnpm-workspace.yaml`.
- `$app/forms` and `$app/server` are SvelteKit virtual modules, not dependencies. They resolve because SvelteKit compiles this package (its `exports` carry the `svelte` condition), so `/kit` only works inside a SvelteKit build.
- `@thomasfosterau/effect-jsonapi` (`>=0.18.0`) is an **optional** peer used **for its types only**. `CommandFailure.ErrorObject` is `Document.ErrorObject`. At runtime a failure is recognised by its `_tag`, so an application's own `JsonapiError` with the same shape is recognised too.

### Commands and failures

A page action command is `(input, event) => Promise<O> | Effect<O, E, R>`; a framework-neutral `runFormAction` command is `(input, signal) => Promise<O> | Effect<O, E, R>`. An Effect command that needs services takes a [`runtime`](#services), and its typed failure `E` reaches the classifier as itself. A Promise's rejection (or a synchronous throw) reaches it as a `CommandFailure.CommandRejected` whose `cause` is the original value; `unrecognised: "throw"` and `idempotentCreate` rethrow that original value, not the wrapper. `locationFor(output, input)` builds the redirect, and must return a same-origin path such as `/organisations/${id}`. SvelteKit 3's `redirect` rejects an external location unless it is given `{ external }`, which `formAction` never passes, so an absolute URL on another origin (or a protocol-relative `//host/...`) makes the action throw an `Error` after the command has run. To send the user off-site, redirect to a same-origin route that performs the external redirect itself. `runFormAction` returns the location unchecked.

`runFormAction` and `formAction` run validation and the command with the request's `AbortSignal`. Aborting the request interrupts async refinements and Effect command fibers, and Promise commands receive the same signal so they can abort their own work. An aborted action rejects with `request.signal.reason` instead of logging an unrecognised failure or answering 500. Standalone `idempotentCreate` returns a function accepting an optional second `signal` argument, forwarded to both `create` and `fetchExisting`.

`jsonapiFailure`, the default classifier, recognises:

- `{ _tag: "JsonapiError", status, errors }`: effect-jsonapi's `ServerErrors.JsonapiError`, or any error of the same shape. Each error object goes to the field its `source.pointer` names (the whole attribute path: `/data/attributes/address/street` lands on `address.street`, `/data/attributes/tags/0` on `tags[0]`; see `pathFromPointer`), or to the root (the store's `formErrors`, `_errors` in the tree), at the cause's own status. `errors` must be an array of well-formed JSON:API error objects (checked against `Document.ErrorObject`'s shape); otherwise the failure is not recognised.
- `{ _tag: "ErrorResponse", status, message, document }`: effect-jsonapi's client-side decoded error. The document's error objects are routed as above. With no document (or one without well-formed error objects), the message goes to the root.
- An `Error` with a numeric `status`, such as a transport's 413: its message goes to the root.
- A `CommandRejected`: its `cause`, by the rules above.

Anything else, and any defect in an Effect command, is unexpected. By default it is logged (`Effect.logError`) and becomes `fail(500, { message })` with the generic message `Request could not be completed`, so no driver, SQL or upstream error text reaches the browser. Pass `unrecognised: "throw"` to hand it to `handleError` instead, or `unrecognised: "expose-message"` to answer with the cause's own `Error` message, for commands whose errors are known to be safe to show. `classify` replaces the classifier; compose with `CommandFailure.jsonapiFailure` to extend it. `idempotent: { clientId, fetchExisting }` turns on the client-id retry, using the same classifier to recognise a 409. Standalone `idempotentCreate` accepts an optional third `classify` argument. Action-only routes can pass a classifier as `userFixableMessage(cause, fallback, classify)`; its default composes `jsonapiFailure` with the legacy `HttpError` 400 case, and only classified 400, 409 and 422 failures redirect with a message.

### Services

A form whose refinements or schema need services, or a command that does, takes a `runtime`. Validation, the command and the re-fetch of `idempotent` all run on it, so its tracer and loggers apply too. For a `ManagedRuntime` of your own:

```ts
export const actions = {
  default: formAction(signupForm, (input) => Accounts.create(input), () => "/welcome", {
    runtime: { run: () => appRuntime },
  }),
};
```

`run` receives the `RequestEvent`, and `disposeAfterResponse`, where there is one, is called once the action has answered. That is the shape of `effect-sveltekit`'s `RequestRuntimeProvider`, so that one works as it is. `runFormAction` has no event, so its `runtime` is the `ManagedRuntime` itself. The option is required exactly when something needs a service; a form and command that need none can still take it, for its tracer and loggers. [Remote forms](#remote-forms) take the same option.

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

### Remote forms

[Remote forms](https://svelte.dev/docs/kit/remote-functions#form) are SvelteKit's alternative to form actions, behind the `experimental.remoteFunctions` option of its Vite plugin. `remoteForm` makes one from a `FormBuilder` and a command, and the store's `remote` option submits to it:

```ts
// src/routes/posts/posts.remote.ts
import { redirect } from "@sveltejs/kit";
import { remoteForm } from "@thomasfosterau/effect-forms-svelte/kit/RemoteForm";
import { posts } from "#lib/server/posts";
import { post } from "./post";

export const createPost = remoteForm(post, async (values) => {
  await posts.create(values);
  redirect(303, "/posts");
});
```

```svelte
<script lang="ts">
  import { createForm } from "@thomasfosterau/effect-forms-svelte";
  import { post } from "./post";
  import { createPost } from "./posts.remote";

  const form = createForm(post, {
    remote: createPost,
    defaults: { title: "", isDraft: false },
  });
  const title = form.field((o) => o.key("title"));
  const isDraft = form.field((o) => o.key("isDraft"));
</script>

<form {...form.props}>
  <input {...title.attrs("text")} bind:value={title.value} />
  <p id={title.errorsId}>{title.visibleErrors.join()}</p>
  <input {...isDraft.attrs()} type="checkbox" bind:checked={isDraft.value} />
  <button>Save</button>
</form>
```

- **Builder.** The page and the remote module take the same builder. The browser never sees the remote form's schema, so the store can't get it from `createPost`. A refinement only the server can run goes on the remote module's copy: `remoteForm(post.refineEffect(...), run)`.
- **Names.** SvelteKit reads the inputs itself, and requires its own names for them. `field.attrs(type)` gives the right one for that type of input. Where you can't spread it, use `form.nameAt(focus, type)`.
- **Checks.** A form the schema refuses isn't sent. Otherwise the server decodes the post, runs the builder's `refineEffect` refinements and then the command. The issues of each reach the store's `serverErrors`, array items included. `onSubmit` runs only for a form the schema accepts, and what it changes in `formData` isn't sent. The refinements run only for a submission, not for SvelteKit's own `validate()`.
- **Failures.** `classify` recognises a command failure as `formAction`'s does, and reports it on the form. SvelteKit's `error`, `redirect` and `invalid` work as usual. Anything else is thrown for `handleError`, or passed to `translateError`. The page shows it as SvelteKit does, on the nearest error page, unless the store has an `onError`.
- **After success.** SvelteKit follows a redirect, or reruns the page's `load` functions. The store then takes what was sent as saved. It isn't cleared, as SvelteKit's own handler would: call `form.reset()` in `onUpdated` for that. The command's output is `createPost.result`.
- **Several on a page.** Give each store its own instance, `remote: createPost.for(row.id)`. The form's `id` comes from it.

#### Services in a remote form

A command or refinement that needs services takes a `runtime`, as [`formAction`'s do](#services). With `effect-sveltekit`'s `RequestRuntimeProvider`, pass `SvelteKit.translate` as `translateError`. For a `ManagedRuntime` of your own:

```ts
export const createPost = remoteForm(post, (values) => Posts.create(values), {
  runtime: { run: () => appRuntime },
});
```

#### Without JavaScript

The form posts to the page, which shows the messages and what was typed. SvelteKit sends back every field except one whose name starts with an underscore, so **name a password field `_password`**. `formAction`'s `redact` has no equivalent here. A form with [steps](#multi-step-forms) needs JavaScript over a remote form; use `formAction` where it must work without.

The runnable copy is [`Post.svelte`](https://github.com/thomasfosterau/effect-forms/blob/trunk/packages/svelte/tests/kit/examples/Post.svelte) and its [`posts.remote.ts`](https://github.com/thomasfosterau/effect-forms/blob/trunk/packages/svelte/tests/kit/examples/posts.remote.ts).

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

## Keeping a submission on the device

`enhanceForm` takes a `keep` option for an app that works offline. `store` gets the submission's `FormData`, and resolves to `None` once it is stored, or to a form state whose errors show as a server's would:

```svelte
<form {...enhanceForm(form, { keep: { store: (data) => outbox.add("task", data) } })}>
  …
  <div role="status">
    {#if Option.contains(form.sent, "kept")}Saved on this device.{/if}
  </div>
</form>
```

- **When.** Without trying the network, when `when()` says so: the default is `!navigator.onLine`, and a page rendered from the device passes `() => true`. A request that gets no answer is stored too.
- **Errors.** An answer that is an error still shows as one, whether it came from the action, a proxy or the CSRF check. SvelteKit gives a non-JSON `500` the same result as no answer, so that one is stored.
- **Ids.** A request that got no answer may still have reached the server. Store the id the form posted, so sending it again can't add a second row.
- **After.** `form.sent` is `kept` or `accepted` until the next submission starts. Both apply the store's `resetForm` and call its `onSent`.
