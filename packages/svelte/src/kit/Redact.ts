/**
 * The default redaction {@link formAction} applies to a form state before it
 * is echoed back to the browser.
 *
 * @module effect-forms-svelte/kit/Redact
 */

import * as Array from "effect/Array";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as String from "effect/String";
import { FileField, Path, type State } from "@thomasfosterau/effect-forms";

/** Words in a field name that mark its value as a secret. */
const SENSITIVE_WORDS: ReadonlyArray<string> = [
  "password",
  "passwd",
  "passphrase",
  "passcode",
  "secret",
  "pin",
  "otp",
  "cvc",
  "cvv",
];

/** Whether a field name (camelCase, snake_case or kebab-case) names a secret. */
const isSensitiveName = (name: string): boolean =>
  Array.some(
    String.split(String.toLowerCase(name.replace(/([a-z0-9])([A-Z])/g, "$1 $2")), /[^a-z0-9]+/),
    (word) => Array.contains(SENSITIVE_WORDS, word),
  );

type FormRecord = { readonly [key: string]: Path.FormValue };

const isList = (value: Path.FormValue): value is ReadonlyArray<Path.FormValue> =>
  Array.isArray(value);

/** A plain object (not a class instance such as a `Date`): what the walk rebuilds. */
const isPlainRecord = (value: Path.FormValue): value is FormRecord => {
  if (!Predicate.isObject(value)) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

/** `value` with every secret blanked and every file described; `None` for a file that is a secret. */
const redactValue = (value: Path.FormValue, sensitive: boolean): Option.Option<Path.FormValue> => {
  if (Path.isBlob(value)) {
    return sensitive ? Option.none() : Option.some({ ...FileField.describe(value) });
  }
  if (isList(value)) {
    return Option.some(Array.getSomes(Array.map(value, (item) => redactValue(item, sensitive))));
  }
  if (isPlainRecord(value)) {
    return Option.some(
      Record.getSomes(
        Record.map(value, (item, key) => redactValue(item, sensitive || isSensitiveName(key))),
      ),
    );
  }
  return Option.some(sensitive && Predicate.isString(value) ? "" : value);
};

/**
 * The default `redact` of {@link formAction} and {@link runFormAction}: blank
 * every string under a field whose name marks a secret (a word such as
 * `password`, `passphrase`, `passcode`, `secret`, `pin`, `otp`, `cvc` or
 * `cvv`, in camelCase, snake_case or kebab-case: `newPassword`,
 * `client_secret`), and replace every posted `File` with its name, size and
 * type (or drop it, under such a field), so neither rides a response body back
 * to the browser. Class instances (a `Date`, a decoded value) are
 * kept whole. Compose with it when passing your own `redact`:
 * `(state) => blankApiKey(redactSensitive(state))`.
 */
export const redactSensitive = <A, Message = unknown>(
  state: State.FormState<A, Message>,
): State.FormState<A, Message> => ({
  ...state,
  // SAFETY: form data is a `FormValue` tree (posted values, or a decoded form
  // value), and the walk keeps its shape: it only blanks strings and describes
  // `File`s, which can't be serialised back to the browser anyway.
  data: Option.getOrElse(redactValue(state.data as Path.FormValue, false), () => state.data) as A,
});

/**
 * `state` with every file in its data replaced by its name, size and type,
 * typed as it was: what a form action answers has to serialise, and the store
 * that receives it keeps the files it already holds.
 */
export const describedFiles = <A, Message = unknown>(
  state: State.FormState<A, Message>,
): State.FormState<A, Message> => ({
  ...state,
  // SAFETY: as above, the walk keeps the data's shape around the files.
  data: FileField.describeFiles(state.data) as A,
});
