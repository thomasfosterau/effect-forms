<!-- Worked example: the page of a two-step form that works without JavaScript. See `join.page.server.ts`. -->
<script lang="ts">
  import { enhanceForm } from "../../../src/kit/Enhance.ts";
  import { type JoinProps, joinStore } from "./join.ts";

  const { form: answered, onstore }: JoinProps = $props();

  const form = joinStore();
  // svelte-ignore state_referenced_locally
  if (answered?.form !== undefined) form.restore(answered.form);
  // svelte-ignore state_referenced_locally
  onstore?.(form);
</script>

<form {...enhanceForm(form)} novalidate>
  {#each form.stepInputs as input (input.name)}<input {...input} />{/each}

  {#if form.step === "about"}
    {@const email = form.field((o) => o.key("email"))}
    <input {...email.attrs("text")} bind:value={email.value} />
    <p id={email.errorsId}>{email.visibleErrors.join()}</p>
    {#each form.data.interests as _, i (i)}
      {@const interest = form.field((o) => o.key("interests").at(i).orElse(""))}
      <input {...interest.attrs("text")} bind:value={interest.value} />
    {/each}
  {:else}
    {@const name = form.field((o) => o.key("name"))}
    {@const password = form.field((o) => o.key("password"))}
    {@const confirm = form.field((o) => o.key("confirmPassword"))}
    <input {...name.attrs("text")} bind:value={name.value} />
    <p id={name.errorsId}>{name.visibleErrors.join()}</p>
    <input {...password.attrs("password")} bind:value={password.value} />
    <input {...confirm.attrs("password")} bind:value={confirm.value} />
    <p id={confirm.errorsId}>{confirm.visibleErrors.join()}</p>
    <button type="button" onclick={() => form.back()}>Back</button>
  {/if}
  <button type="submit">{form.isLastStep ? "Join" : "Next"}</button>
</form>
