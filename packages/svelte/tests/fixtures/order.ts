/** The schema, blank state and props of `Order.svelte`, whose types `tsc` can't read from the component. */
import { Constraints, State } from "@thomasfosterau/effect-forms";
import * as Schema from "effect/Schema";
import type { FormOptions, FormStore } from "../../src/FormStore.svelte.ts";
import type { ValidityReport } from "../../src/Validity.ts";

export const Order = Schema.Struct({
  quantity: Schema.FiniteFromString.check(Schema.isBetween({ minimum: 1, maximum: 9 })),
  email: Schema.String.check(Schema.isPattern(/^\S+@\S+$/, { format: "email" })),
});
export type Order = typeof Order.Encoded;

export const blank: Order = { quantity: "", email: "" };

export const blankState = State.make<Order, string>(blank, {
  id: "order",
  constraints: Constraints.constraintsFromSchema(Order),
});

export type OrderStore = FormStore<typeof Order, Order, string>;

export interface OrderProps {
  readonly options?: Omit<FormOptions<typeof Order, Order, string>, "layer" | "schema">;
  /** Attach the whole form with this, or each field on its own. */
  readonly report?: ValidityReport | "fields";
  readonly onstore?: (store: OrderStore) => void;
}
