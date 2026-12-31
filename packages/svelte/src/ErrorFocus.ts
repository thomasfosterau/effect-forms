/**
 * Moving the user to what a failed submission reported: the DOM half of
 * `FormStore.focusErrors`. Internal to the store.
 *
 * @module effect-forms-svelte/ErrorFocus
 */

import type { Summary } from "@thomasfosterau/effect-forms";
import * as Array from "effect/Array";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Predicate from "effect/Predicate";
import { isControl } from "./Validity.ts";

/** Where focus goes when a submission fails: the first invalid field, the error summary, or nowhere. */
export type FocusOnError = "first-invalid" | "summary" | false;

/** How the page scrolls to what a failed submission reported, or `false` to leave it be. */
export type ScrollToError = "smooth" | "auto" | false;

/** How {@link moveTo} moves. */
export interface Movement {
  readonly focus: boolean;
  readonly scroll: ScrollToError;
}

/** Somewhere to move to, and where in the viewport it should end up. */
export interface Destination {
  readonly element: HTMLElement;
  readonly block: ScrollLogicalPosition;
}

/** What can take focus: a control that is neither hidden nor disabled, or an element given a `tabindex`. */
const FOCUSABLE = ["input:not([type=hidden])", "select", "textarea", "button", "[tabindex]"]
  .map((selector) => `${selector}:not(:disabled)`)
  .join(", ");

/** `element` if it can take focus, else the first thing in it that can (a group's first option). */
const focusableIn = (element: HTMLElement): Option.Option<HTMLElement> =>
  element.matches(FOCUSABLE)
    ? Option.some(element)
    : Option.fromNullishOr(element.querySelector<HTMLElement>(FOCUSABLE));

/** The element with `id` in `form`'s document. */
const byId = (form: HTMLFormElement, id: string): Option.Option<HTMLElement> =>
  Option.fromNullishOr(form.ownerDocument.getElementById(id));

/** The first of `form`'s controls named `name`, for an input that carries no field id. */
const byName = (form: HTMLFormElement, name: string): Option.Option<HTMLElement> =>
  Array.findFirst(
    Array.fromIterable(form.elements),
    (element): element is HTMLElement =>
      element instanceof HTMLElement &&
      element.getAttribute("name") === name &&
      element.matches(FOCUSABLE),
  );

/** Document order, by position in the tree. */
const documentOrder: Order.Order<Node> = Order.make((left, right) => {
  if (left === right) return 0;
  return left.compareDocumentPosition(right) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1;
});

/**
 * The input of the first field, in document order, that `entries` report on:
 * centred, so its label shows. `inputName` is what a field's inputs are named.
 */
export const firstInvalid = (
  form: HTMLFormElement,
  entries: ReadonlyArray<Summary.Entry>,
  inputName: (entry: Summary.Entry) => string,
): Option.Option<Destination> => {
  const inputs = Array.map(entries, (entry) =>
    Option.flatMap(byId(form, entry.fieldId), focusableIn).pipe(
      Option.orElse(() => byName(form, inputName(entry))),
    ),
  );
  return Option.map(
    Array.head(Array.sort(Array.getSomes(inputs), documentOrder)),
    (element): Destination => ({ element, block: "center" }),
  );
};

/** The error summary element, wherever it is in the document: from its top, as it may be tall. */
export const summaryOf = (form: HTMLFormElement, id: string): Option.Option<Destination> =>
  Option.map(byId(form, id), (element) => ({ element, block: "start" }));

/** Whether the user has asked for less motion. */
const prefersReducedMotion = (element: HTMLElement): boolean => {
  const view = element.ownerDocument.defaultView;
  return (
    Predicate.isNotNull(view) &&
    Predicate.isFunction(view.matchMedia) &&
    view.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
};

/** Scroll to the destination and focus it, as the movement says. */
export const moveTo = ({ element, block }: Destination, { focus, scroll }: Movement): void => {
  // The browser's own scroll on focus would override `scroll`.
  if (focus) element.focus({ preventScroll: true });
  if (scroll === false) return;
  const behavior = scroll === "smooth" && prefersReducedMotion(element) ? "auto" : scroll;
  element.scrollIntoView({ behavior, block });
  // An error put on the input itself is the browser's to show.
  if (focus && isControl(element) && element.validity.customError) element.reportValidity();
};
