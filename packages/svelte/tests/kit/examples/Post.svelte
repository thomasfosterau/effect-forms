<!-- Worked example: a form over the remote form in `posts.remote.ts`, which works without JavaScript. -->
<script lang="ts">
  import { type PostProps, postStore } from "./post.ts";

  const { remote, onstore }: PostProps = $props();

  // svelte-ignore state_referenced_locally
  const form = postStore(remote);
  // svelte-ignore state_referenced_locally
  onstore?.(form);

  const title = form.field((lens) => lens.key("title"));
  const isDraft = form.field((lens) => lens.key("isDraft"));
  const passphrase = form.field((lens) => lens.key("_passphrase"));
</script>

<form {...form.props} novalidate>
  <input {...title.attrs("text")} bind:value={title.value} />
  <p id={title.errorsId}>{title.visibleErrors.join()}</p>
  {#each form.data.tags as _, i (i)}
    {@const tag = form.field((o) => o.key("tags").at(i).orElse(""))}
    <input {...tag.attrs("text")} bind:value={tag.value} />
    <p id={tag.errorsId}>{tag.visibleErrors.join()}</p>
  {/each}
  <input {...isDraft.attrs()} type="checkbox" bind:checked={isDraft.value} />
  <input {...passphrase.attrs("password")} bind:value={passphrase.value} />
  <p id={passphrase.errorsId}>{passphrase.visibleErrors.join()}</p>
  <button type="submit">Save</button>
</form>
