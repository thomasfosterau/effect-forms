/** The schema, blank state and props of `Signup.svelte`, whose types `tsc` can't read from the component. */
import { Constraints, State } from "@thomasfosterau/effect-forms";
import * as Schema from "effect/Schema";
import type { FormOptions, FormStore } from "../../src/FormStore.svelte.ts";

export const Signup = Schema.Struct({
  author: Schema.Struct({
    name: Schema.String.check(Schema.isMinLength(2)).annotate({ title: "Your name" }),
  }),
  email: Schema.NonEmptyString,
  hasAccepted: Schema.Boolean,
});
export type Signup = typeof Signup.Type;

export const blank: Signup = { author: { name: "" }, email: "", hasAccepted: false };

export const blankState = State.make<Signup, string>(blank, {
  id: "signup",
  constraints: Constraints.constraintsFromSchema(Signup),
});

export type SignupStore = FormStore<typeof Signup, Signup, string>;

export interface SignupProps {
  readonly options?: Omit<FormOptions<typeof Signup, Signup, string>, "layer" | "schema">;
  readonly onstore?: (store: SignupStore) => void;
}
