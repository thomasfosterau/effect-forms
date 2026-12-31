// @vitest-environment happy-dom
/**
 * `form.validity` and `field.validity`, on a mounted component. Integration
 * tests: a real component and store over a stubbed transport.
 */
import { Result, State } from "@thomasfosterau/effect-forms";
import { flushSync, mount, unmount } from "svelte";
import { afterEach, assert, describe, expect, it, vi } from "vite-plus/test";
import Order from "./fixtures/Order.svelte";
import { blank, type OrderProps, type OrderStore } from "./fixtures/order.ts";

const cleanups: Array<() => void> = [];
const cleanUp = () => cleanups.splice(0).forEach((cleanup) => cleanup());

afterEach(() => {
  cleanUp();
  document.body.innerHTML = "";
});

const inputOf = (name: string): HTMLInputElement => {
  const input = document.querySelector(`[name="${name}"]`);
  assert.instanceOf(input, HTMLInputElement);
  return input;
};

const mountOrder = ({ options, ...props }: Omit<OrderProps, "onstore"> = {}) => {
  const stores: Array<OrderStore> = [];
  const component = mount(Order, {
    target: document.body,
    props: {
      ...props,
      options: { mode: { validation: "onBlur" }, ...options },
      onstore: (store: OrderStore) => stores.push(store),
    },
  });
  flushSync();
  cleanups.push(() => void unmount(component));
  const [store] = stores;
  assert.isDefined(store);
  return store;
};

/** Type `text` over what the input holds, then leave it, so its errors show. */
const type = (name: string, text: string) => {
  const input = inputOf(name);
  input.value = text;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new FocusEvent("blur"));
  flushSync();
};

/** Click the submit button, then wait for the submission to settle. */
const press = async () => {
  document.querySelector("button")?.click();
  await new Promise((resolve) => setTimeout(resolve, 20));
  flushSync();
};

/** What the server answers about an address it alone knows is used. */
const rejection = Result.failure<typeof blank, string>(
  State.invalid(
    { quantity: "3", email: "a@b.co" },
    { errors: { email: ["Already used"] }, isPosted: true },
  ),
);

const errorsOf = (store: OrderStore, key: "quantity" | "email") =>
  store.field((lens) => lens.key(key)).visibleErrors;

describe("field.attrs", () => {
  it("takes the input's type from the schema", () => {
    mountOrder();
    expect(inputOf("email").type).toBe("email");
    expect(inputOf("quantity").getAttribute("step")).toBe("any");
  });
});

describe.each([["both"], ["fields"]] as const)("validity attached for %s", (report) => {
  it("reports text a number input can't read, rather than a missing value", () => {
    const store = mountOrder({ report });
    type("quantity", "12e");
    store.validate();
    expect(errorsOf(store, "quantity")).toEqual(["Enter a number"]);
    type("quantity", "3");
    store.validate();
    expect(errorsOf(store, "quantity")).toEqual([]);
  });

  it("puts a visible error on the input, and takes it off once fixed", () => {
    const store = mountOrder({ report });
    expect(inputOf("quantity").validity.customError).toBe(false);
    type("quantity", "12");
    store.validate();
    flushSync();
    const [message] = errorsOf(store, "quantity");
    assert.isDefined(message);
    expect(inputOf("quantity").validationMessage).toBe(message);
    type("quantity", "3");
    store.validate();
    flushSync();
    expect(inputOf("quantity").validationMessage).toBe("");
  });
});

describe("form.validity", () => {
  it("only reads the inputs as store", () => {
    const store = mountOrder({ report: "store" });
    type("quantity", "12e");
    store.validate();
    flushSync();
    expect(errorsOf(store, "quantity")).toEqual(["Enter a number"]);
    expect(inputOf("quantity").validity.customError).toBe(false);
  });

  it("only writes to the inputs as native", () => {
    const store = mountOrder({ report: "native" });
    type("quantity", "12e");
    store.validate();
    flushSync();
    const [message] = errorsOf(store, "quantity");
    assert.isDefined(message);
    expect(message).not.toBe("Enter a number");
    expect(inputOf("quantity").validationMessage).toBe(message);
  });

  it("words what the browser found with validityMessages", async () => {
    const store = mountOrder({
      options: {
        validityMessages: { badInput: "Digits only", typeMismatch: (input) => `Not ${input.type}` },
      },
    });
    type("email", "a@b@c");
    type("quantity", "12e");
    store.validate();
    expect(errorsOf(store, "quantity")).toEqual(["Digits only"]);
    expect(errorsOf(store, "email")).toEqual(["Not email"]);
  });

  it("lets a submit button through a message only the server can clear", async () => {
    const send = vi.fn<NonNullable<NonNullable<OrderProps["options"]>["submit"]>>(
      async () => rejection,
    );
    const store = mountOrder({ options: { submit: send } });
    type("quantity", "3");
    type("email", "a@b.co");
    await press();
    expect(send).toHaveBeenCalledTimes(1);
    expect(errorsOf(store, "email")).toEqual(["Already used"]);
    expect(inputOf("email").validationMessage).toBe("Already used");
    await press();
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("leaves neither messages nor listeners once unmounted", async () => {
    const store = mountOrder();
    type("quantity", "12e");
    store.validate();
    flushSync();
    const quantity = inputOf("quantity");
    expect(quantity.validationMessage).toBe("Enter a number");
    cleanUp();
    flushSync();
    expect(quantity.validity.customError).toBe(false);
  });
});
