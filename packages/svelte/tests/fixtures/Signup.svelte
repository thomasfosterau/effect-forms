<!-- A form built from `field.attrs` and `form.errorSummary`, for `Accessibility.test.ts`. -->
<script lang="ts">
  import { createForm } from "../../src/FormStore.svelte.ts";
  import { blankState, Signup, type SignupProps } from "./signup.ts";

  const { options = {}, onstore }: SignupProps = $props();

  // svelte-ignore state_referenced_locally
  const form = createForm(blankState, { ...options, schema: Signup });
  // svelte-ignore state_referenced_locally
  onstore?.(form);

  const email = form.field((lens) => lens.key("email"));
  const name = form.field((lens) => lens.key("author").key("name"));
  const terms = form.field((lens) => lens.key("hasAccepted"));
</script>

{#if form.errorSummary.length > 0}
  <div {...form.summaryProps}>
    {#each form.errorSummary as { fieldId, label, message } (fieldId + message)}
      <a href="#{fieldId}">{label}: {message}</a>
    {/each}
  </div>
{/if}

<!-- `email` comes before `name` here, and after it in the schema. -->
<form {...form.props} novalidate>
  <input {...email.attrs("email")} bind:value={email.value} />
  <ul id={email.errorsId}>
    {#each email.visibleErrors as m (m)}<li>{m}</li>{/each}
  </ul>
  <input {...name.attrs("text")} bind:value={name.value} />
  <ul id={name.errorsId}>
    {#each name.visibleErrors as m (m)}<li>{m}</li>{/each}
  </ul>
  <input type="checkbox" {...terms.attrs("checkbox")} bind:checked={terms.value} />
  <button>Sign up</button>
</form>
