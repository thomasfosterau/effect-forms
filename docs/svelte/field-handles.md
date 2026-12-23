# Field handles and focuses

Every store method that addresses one field takes a **focus**: a typed [`Focus`](https://github.com/thomasfosterau/effect-forms/blob/trunk/packages/forms/src/Focus.ts) from the core, built on Effect's `effect/Optic`. Build one from the store's `root` (`form.root.key("author").key("name")`), or pass a function of it (`(o) => o.key("author").key("name")`). The names follow `Optic`:

- `.key("name")` focuses a property. A misspelt key is a compile error. So is `.key` through an optional (`X | undefined`) value: step through that with `.defined()` first.
- `.at(i)` focuses an array item. Use it also for a record entry that may be absent. It is an _optional_ focus: out of range it reads as `None` and a write leaves the data unchanged.
- `.orElse(fallback)` turns an optional focus into one that always reads a value (`fallback` where it finds none). Use it on the focus of an input that needs something to render.

A focus also carries its path, so the input's `name` attribute (`author.name`, `tags[0]`), the error tree and the touched / dirty bookkeeping all use the same segments.

## `form.field(focus)`

`form.field(focus)` (modelled on TanStack Form's `FieldApi`) returns a typed, reactive [`FieldHandle`](https://github.com/thomasfosterau/effect-forms/blob/trunk/packages/svelte/src/FormStore.svelte.ts). It bundles everything one input needs, so you don't wire each part against the store separately:

```svelte
<script lang="ts">
  const name = form.field((o) => o.key("author").key("name")); // FieldHandle<A, string>
  const tags = form.root.key("tags");
</script>

<input {...name.attrs("text")} bind:value={name.value} />
<ul id={name.errorsId}>{#each name.visibleErrors as message}<li>{message}</li>{/each}</ul>

{#each form.data.tags as _, i (i)}
  {@const tag = form.field(tags.at(i).orElse(""))}
  <input {...tag.attrs("text")} bind:value={tag.value} />
  <ul id={tag.errorsId}>{#each tag.visibleErrors as message}<li>{message}</li>{/each}</ul>
{/each}
```

`field.value` has the field's own type, read and written through the focus's optic, so no cast is involved. `field` takes a focus that always finds its value (a lens). For an array item, add a fallback with `.orElse(…)` as above.

## `field.attrs(type?)`

`attrs` returns the attributes to spread onto the field's input:

| Attribute          | Value                                                                                     |
| ------------------ | ----------------------------------------------------------------------------------------- |
| `id`               | The form's `id` and the field's path: `signup-author.name`. Also `field.id`.              |
| `name`, `type`     | `field.name`, and the type you pass, or else the one [derived from the schema](../forms/constraints.md#input-types). |
| `aria-invalid`     | `"true"` while the field has `visibleErrors`, so an untouched field isn't called invalid. |
| `aria-describedby` | `field.errorsId`: put it on the element that lists the messages.                          |
| `required`, …      | The native [constraints](../forms/constraints.md).                                        |
| `onblur`           | `field.handleBlur`                                                                        |

The ids depend only on the form's `id` and the path, so the server's HTML and the browser agree on them. Give each form on a page its own `id`.

- **An attribute of your own** goes after the spread, where it wins. To add a hint, name both elements: `aria-describedby="name-hint {name.errorsId}"`.
- **A checkbox** needs a literal `type="checkbox"` as well, for Svelte's `bind:checked`. It is `required` only when the schema is `Literal(true)`, because `required` on a checkbox means "must be ticked".
- **A radio group**'s options share one field, so give each its own `id` after the spread, and put `field.id` on the `<fieldset>`.

`field.meta` exposes TanStack-style field state:

- `isBlurred`: lost focus at least once.
- `isTouched`: `isBlurred || isDirty`.
- `isDirty`: changed away from the default at some point. It is **persistent**: unlike `taintedAt`, it does not clear when the value reverts to the default. Only `reset()` clears it.
- `isDefaultValue`: the current value equals the default. Flips back on revert.
- `status`: `"NotValidated"` until something judges the current value, `"Validating"` while its async validators run, then `"Valid"` or `"Invalid"`. It goes by the field's own messages whether or not they show yet, and an edit that nothing revalidates returns it to `"NotValidated"`.

`isDirty` only tracks writes made through `field.value = …`, `form.set(focus, value)` or the array mutators. A form that binds `bind:value={form.data.x}` directly, bypassing them, never marks that field dirty.

## Files

`form.files(focus)` connects a file input to its field, single or `multiple`. Bind its `list` to the input, and read or change the files through `value`:

```svelte
<script lang="ts">
  const attachments = form.field((o) => o.key("attachments"));
  const files = form.files((o) => o.key("attachments"));
</script>

<form {...form.props}>
  <input {...attachments.attrs()} type="file" bind:files={files.list} />
  {#each files.value as file, i}
    <button type="button" onclick={() => (files.value = files.value.filter((_, at) => at !== i))}>
      Remove {file.name}
    </button>
  {/each}
</form>
```

`value` is always a list. A single field holds its first file, or `undefined`.

A form with a file field needs `enctype="multipart/form-data"`. `form.props`, `/kit`'s `enhanceForm(form)` and `use:form.enhance` set it. They log a warning if the form names another.

See [Files](../forms/files.md) for the schema.

## Errors

`form.errorsAt(focus)` returns the messages attached to that field, as `readonly string[]`:

| What                                             | Read                                                    |
| ------------------------------------------------ | ------------------------------------------------------- |
| A nested field                                   | `form.errorsAt((o) => o.key("author").key("name"))`     |
| An array item (`tags[0]`)                        | `form.errorsAt((o) => o.key("tags").at(0))`             |
| An array's own messages ("at least one tag")     | `form.errorsAt((o) => o.key("tags"))`                   |
| A branch's own (cross-field) messages            | `form.errorsAt((o) => o.key("author"))`                 |
| The form as a whole (`_errors`: a 409, a rejected command) | `form.formErrors`                             |
| Everything in a section                          | `form.errorsUnder((o) => o.key("author"))` / `form.hasErrorsAt(…)` |
| Gated by the validation mode                     | `form.visibleErrorsAt(focus)` / `field.visibleErrors`   |

`form.errors` (and `clientErrors` / `serverErrors`) is the plain `Errors.FormErrors` JSON tree, for code that walks it. A path that arrives at runtime (a server pointer, say) is read with the core's `Errors.getError(form.errors, path)`.

## Error summary and focus

`form.errorSummary` lists every visible field message as `{ fieldId, name, label, message }`, in the schema's field order. Spread `form.summaryProps` onto the element that shows it:

```svelte
{#if form.errorSummary.length > 0}
  <div {...form.summaryProps}>
    <h2>There is a problem</h2>
    {#each form.errorSummary as { fieldId, label, message }}
      <a href="#{fieldId}">{label}: {message}</a>
    {/each}
  </div>
{/if}
```

A field's label is its entry in the `labels` option, else the `title` annotation on its schema (`Schema.String.annotate({ title: "Author name" })`, or `Schema.annotateKey`), else its name. Messages on the form as a whole belong to no field: read them from `form.formErrors`.

When a submission fails, the store moves the user to what went wrong:

```ts
const form = createForm(data.form, {
  schema: Signup,
  focusOnError: "first-invalid", // the default; or "summary", or false
  scrollToError: "auto", // the default; or "smooth", or false
  labels: { "author.name": "Author name" },
  // Optional: check in the browser first, and don't send an invalid form.
  onSubmit: ({ cancel }) => {
    if (!form.validate()) cancel();
  },
});
```

- `"first-invalid"` focuses the first invalid field in the document, found by `field.id` or else by `name`.
- `"summary"` focuses the element with `form.summaryProps`, which then also has `role="alert"`.
- `false` leaves focus and scroll alone, unless you also set `scrollToError`.

This runs after the server answers with errors, and after `onSubmit` cancels a form that `validate()` found invalid. Such a form counts as posted (`isPosted`), so its errors show. It never runs for an auto-submit, which would take focus from the field being typed in. If you report errors with `setServerState`, call `form.focusErrors(formElement)` afterwards; `/kit`'s `enhanceForm` does.

A sticky header can cover the summary: set `scroll-margin-top` on it.

## The browser's own validation

A browser finds some problems the store can't. `12e` in a number input reads as empty, so the schema would call it missing. Attach `form.validity()` to tie the two together:

```svelte
<form {...form.props} {@attach form.validity()}>
  <input {...age.attrs()} type="number" bind:value={age.value} />
</form>
```

`validity({ report })` takes:

- `"store"`: text an input can't read, and an email, URL or step the browser rejects, become the field's own client errors. They show through `visibleErrors` like any other.
- `"native"`: each field's first visible error goes on its input through `setCustomValidity`, so the browser shows it in its bubble and `:invalid` matches. The messages never block a submit button.
- `"both"`: the default.

It covers the inputs with a field's `name`. For one input, attach the field: `<input {...age.attrs()} {@attach age.validity} />`.

The browser's bubble needs a form without `novalidate`. With `novalidate`, the attachment still reports what it finds to the store.

The messages are English. Replace them with a string, or a function of the input:

```ts
const form = createForm(data.form, {
  schema: Signup,
  validityMessages: {
    badInput: "Saisissez un nombre",
    typeMismatch: (input) => (input.type === "email" ? "Adresse invalide" : "URL invalide"),
    stepMismatch: "Valeur non autorisée",
  },
});
```

See [The store](store.md) for the rest of the store API and [Validation](validation.md) for modes and per-field validators.
