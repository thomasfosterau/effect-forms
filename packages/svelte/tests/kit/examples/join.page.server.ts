/**
 * Worked example: the action of a two-step form (`Join.svelte`), which works
 * without JavaScript. `formAction` validates each posted step, and runs the
 * command once the last one completes the form. Executed by
 * `join.example.test.ts`.
 */
import { formAction } from "@thomasfosterau/effect-forms-svelte/kit";
import { JsonapiError } from "../fixtures.ts";
import { joinForm } from "./join.ts";

export const members: Array<{
  readonly email: string;
  readonly interests: ReadonlyArray<string>;
  readonly name: string;
}> = [];

export const actions = {
  default: formAction(
    joinForm,
    async ({ email, interests, name }) => {
      if (members.some((member) => member.email === email)) {
        throw new JsonapiError({
          status: 409,
          errors: [{ detail: "Already used", source: { pointer: "/data/attributes/email" } }],
        });
      }
      members.push({ email, interests, name });
      return email;
    },
    (email) => `/welcome?email=${encodeURIComponent(email)}`,
  ),
};
