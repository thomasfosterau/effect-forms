/**
 * Between a form's inputs and the store, through the browser's Constraint
 * Validation API: the DOM half of `FormStore.validity`. Internal to the store.
 *
 * @module effect-forms-svelte/Validity
 */

import type { Controller } from "@thomasfosterau/effect-forms";
import * as Array from "effect/Array";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";

/** A form control that takes a value. */
export type Control = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

/**
 * Which way validity flows: `"native"` puts each field's first visible error
 * on its input, for the browser to show; `"store"` turns what the browser
 * finds wrong with an input into one of the field's errors; `"both"` does both.
 */
export type ValidityReport = "native" | "store" | "both";

/** A message for something the browser found wrong with an input: text, or a function of the input. */
export type ValidityMessage = string | ((control: Control) => string);

/** The messages for what the browser finds wrong with an input. */
export interface ValidityMessages {
  /** The input can't read its text (`12e` in a number input), so its value is empty. */
  readonly badInput: ValidityMessage;
  /** The text isn't an email address or URL, in an input of that type. */
  readonly typeMismatch: ValidityMessage;
  /** The value falls between the steps of a number, date or time input. */
  readonly stepMismatch: ValidityMessage;
}

/** The {@link ValidityMessages} for what the form's options leave out. */
const defaultMessages: ValidityMessages = {
  badInput: ({ type }) => (type === "number" ? "Enter a number" : "Enter a complete value"),
  typeMismatch: ({ type }) => (type === "email" ? "Enter an email address" : "Enter a full URL"),
  stepMismatch: "Enter an allowed value",
};

/** Whether `element` is a {@link Control}. */
export const isControl = (element: Element): element is Control =>
  element instanceof HTMLInputElement ||
  element instanceof HTMLSelectElement ||
  element instanceof HTMLTextAreaElement;

/**
 * The controls of `form` that name one field (`tags[]`, which names no one
 * item, is left out). `nameOf` reads a control's field name.
 */
export const namedControls = (
  form: HTMLFormElement,
  nameOf: (control: Control) => string,
): ReadonlyArray<Control> =>
  Array.filter(Array.fromIterable(form.elements), isControl).filter((control) => {
    const name = nameOf(control);
    return name !== "" && !name.endsWith("[]");
  });

/** What the browser finds wrong with `control`, of the things a schema can't see or would word worse. */
export const issueOf = (
  control: Control,
  messages: Partial<ValidityMessages> = {},
): Option.Option<Controller.InputIssue> => {
  const kinds = ["badInput", "typeMismatch", "stepMismatch"] as const;
  return Option.map(
    Array.findFirst(kinds, (kind) => control.validity[kind]),
    (kind) => {
      const message = messages[kind] ?? defaultMessages[kind];
      return {
        message: Predicate.isString(message) ? message : message(control),
        isUnreadable: kind === "badInput",
      };
    },
  );
};

/** Whether `button` submits its form. */
const isSubmitter = (button: Element): button is HTMLButtonElement | HTMLInputElement =>
  (button instanceof HTMLButtonElement && button.type === "submit") ||
  (button instanceof HTMLInputElement && (button.type === "submit" || button.type === "image"));

/**
 * Run `lift` as a submit button of `form()` is pressed and `restore` once the
 * browser has decided whether to submit. A message put on an input would
 * otherwise block the submission that could clear it: an error the server
 * found stays until the server answers again.
 */
export const aroundSubmit = (
  root: Document,
  form: () => Option.Option<HTMLFormElement>,
  lift: () => void,
  restore: () => void,
): (() => void) => {
  const onClick = ({ target }: MouseEvent): void => {
    const button = target instanceof Element ? target.closest("button, input") : null;
    if (Predicate.isNull(button) || !isSubmitter(button) || !Option.contains(form(), button.form))
      return;
    lift();
    setTimeout(restore);
  };
  root.addEventListener("click", onClick, true);
  return () => root.removeEventListener("click", onClick, true);
};
