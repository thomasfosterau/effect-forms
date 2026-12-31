<!-- A form with a single file input and a multiple one, for `FileField.test.ts`. -->
<script lang="ts">
  import { createForm } from "../../src/FormStore.svelte.ts";
  import { blankState, Upload, type UploadProps } from "./upload.ts";

  const { options = {}, attributes = {}, onstore }: UploadProps = $props();

  // svelte-ignore state_referenced_locally
  const form = createForm(blankState, { ...options, schema: Upload });
  // svelte-ignore state_referenced_locally
  onstore?.(form);

  const avatar = form.field((lens) => lens.key("avatar"));
  const attachments = form.field((lens) => lens.key("attachments"));
  const avatarFile = form.files((lens) => lens.key("avatar"));
  const attachmentFiles = form.files((lens) => lens.key("attachments"));
</script>

<form {...form.props} {...attributes}>
  <input {...avatar.attrs()} type="file" bind:files={avatarFile.list} />
  <input {...attachments.attrs()} type="file" bind:files={attachmentFiles.list} />
  <button>Send</button>
</form>
