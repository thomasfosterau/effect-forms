<!-- A form whose errors meet the browser's own validation, for `Validity.test.ts`. -->
<script lang="ts">
  import { createForm } from "../../src/FormStore.svelte.ts";
  import { blankState, Order, type OrderProps } from "./order.ts";

  const { options = {}, report = "both", onstore }: OrderProps = $props();

  // svelte-ignore state_referenced_locally
  const form = createForm(blankState, { ...options, schema: Order });
  // svelte-ignore state_referenced_locally
  onstore?.(form);

  const quantity = form.field((lens) => lens.key("quantity"));
  const email = form.field((lens) => lens.key("email"));
  // svelte-ignore state_referenced_locally
  const isPerField = report === "fields";
  // svelte-ignore state_referenced_locally
  const wholeForm = report === "fields" ? undefined : form.validity({ report });
</script>

<form {...form.props} {@attach wholeForm}>
  <input
    {...quantity.attrs()}
    type="number"
    bind:value={quantity.value}
    {@attach isPerField && quantity.validity}
  />
  <input {...email.attrs()} bind:value={email.value} {@attach isPerField && email.validity} />
  <button>Order</button>
</form>
