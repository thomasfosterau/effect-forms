/** The two-step form of the `Join.svelte` page and its action, `join.page.server.ts`. */
import { Form, FormBuilder, type Result } from "@thomasfosterau/effect-forms";
import * as Schema from "effect/Schema";
import { createForm } from "../../../src/FormStore.svelte.ts";

const Filled = Schema.String.check(Schema.isMinLength(1, { message: "Fill this in" }));

const join = FormBuilder.empty
  .addField("email", Filled)
  .addArrayField("interests", Filled)
  .addField("name", Filled)
  .addField("password", Filled)
  .addField("confirmPassword", Schema.String)
  .refine(["password", "confirmPassword"], ({ password, confirmPassword }) =>
    password === confirmPassword
      ? undefined
      : { path: ["confirmPassword"], issue: "Passwords must match" },
  )
  .steps([
    { id: "about", fields: ["email", "interests"] },
    // Last, since a password isn't sent back to the page and so can't be carried to a later step.
    { id: "account", fields: ["name", "password", "confirmPassword"] },
  ]);

export const joinForm = Form.fromBuilder(join, {
  id: "join",
  defaults: { email: "", interests: [""], name: "", password: "", confirmPassword: "" },
});

/** The page's store. */
export const joinStore = () =>
  createForm(join, { id: joinForm.id, defaults: joinForm.empty().data });

export interface JoinProps {
  /** SvelteKit's `form` prop: what the action answered, if this page follows a post. */
  readonly form?: Result.FormActionData<ReturnType<typeof joinForm.empty>["data"]>;
  readonly onstore?: (store: ReturnType<typeof joinStore>) => void;
}
