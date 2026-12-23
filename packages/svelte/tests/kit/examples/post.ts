/** The form of the `Post.svelte` component, whose remote form is `posts.remote.ts`. */
import { FormBuilder } from "@thomasfosterau/effect-forms";
import * as Schema from "effect/Schema";
import { createForm, type RemoteForm } from "../../../src/FormStore.svelte.ts";

const Filled = Schema.String.check(Schema.isMinLength(1, { message: "Fill this in" }));

export const post = FormBuilder.empty
  .addField("title", Filled)
  .addArrayField("tags", Filled)
  .addField("isDraft", Schema.Boolean)
  // Named with an underscore, so SvelteKit doesn't send it back to a page without JavaScript.
  .addField("_passphrase", Filled);

/** The component's store, over a remote form. */
export const postStore = (remote: RemoteForm) =>
  createForm(post, {
    remote,
    defaults: { title: "", tags: [""], isDraft: false, _passphrase: "" },
  });

export interface PostProps {
  /** `createPost`, or its `for(id)` instance where a page lists several. */
  readonly remote: RemoteForm;
  readonly onstore?: (store: ReturnType<typeof postStore>) => void;
}
