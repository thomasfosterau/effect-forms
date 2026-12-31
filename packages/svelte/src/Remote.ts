/**
 * What the store needs of a SvelteKit remote form (`form` from `$app/server`),
 * described by its shape so that nothing here imports SvelteKit. Internal to
 * the store and `/kit`.
 *
 * @module effect-forms-svelte/Remote
 */

import { Errors, FormData as FormBody, Issues, Path, Validate } from "@thomasfosterau/effect-forms";
import * as Array from "effect/Array";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import type { Attachment } from "svelte/attachments";

/** A Standard Schema from `Input` to `Output`, typed as Effect's own adapter answers one. */
export type StandardSchema<Input, Output> = Pick<
  ReturnType<typeof Schema.toStandardSchemaV1<Schema.Codec<Output, Input>>>,
  "~standard"
>;

/** Whether `value` is a posted form, which SvelteKit builds of nothing but form values. */
const isRecord = (value: unknown): value is { readonly [key: string]: Path.FormValue } =>
  Predicate.isObject(value);

/** One submission of a {@link RemoteForm}: `submit` answers whether the server accepted it. */
export interface RemoteSubmission {
  submit(): Promise<boolean>;
}

/** What {@link RemoteForm.enhance} answers: in the browser, the attachment that handles the `<form>`. */
export interface RemoteWiring {
  readonly [attachment: symbol]: Attachment<HTMLFormElement>;
}

/** A result of the remote form's own: it has no `issues` until one is found. */
interface Reported {
  readonly issues?: ReadonlyArray<Issues.FormIssue>;
}

/** The {@link RemoteForm.fields} the store reads as a whole. */
export interface RemoteFields {
  /** Every message on the form, as its last validation left them. */
  allIssues(): Reported["issues"];
  /** What was posted, where the page answers a post made without JavaScript. */
  value(): Path.FormValue;
}

/** The part of SvelteKit's `RemoteForm` a store drives; a `for(id)` instance is one too. */
export interface RemoteForm extends RemoteSubmission {
  readonly action: string;
  readonly fields: RemoteFields;
  enhance(callback: (submission: RemoteSubmission) => Promise<void>): RemoteWiring;
  preflight(schema: StandardSchema<never, unknown>): RemoteSubmission;
}

/**
 * What an input posts, which its name tells SvelteKit: a number, whether it is
 * ticked, an entry for each item of a list, or (`"text"`) the text it holds.
 */
export type RemoteInput = "number" | "checkbox" | "select multiple" | "text";

/** A field of a remote form, and beneath it the fields it holds. */
type FieldNode = { as(type: RemoteInput): { readonly name: string } } & {
  readonly [segment: string | number]: FieldNode;
};

/** Whether `value` is a field: SvelteKit's proxy answers one for any path, so there is nothing to check. */
const isField = (value: unknown): value is FieldNode => Predicate.isObjectKeyword(value);

/** The name SvelteKit reads the field at `path` from, for an input that posts `type`. */
export const remoteName = (
  { fields }: RemoteForm,
  path: Issues.FormPath,
  type: RemoteInput,
): string =>
  isField(fields)
    ? Array.reduce<string | number, FieldNode>(
        path,
        fields,
        (node, segment) => node[segment] ?? node,
      ).as(type).name
    : Path.toString(path);

/** The field name in the name of a remote form's input: without its type prefix and its form's id. */
export const plainName = (name: string): string => name.replace(/^[nbi]:/, "").replace(/\/.*$/, "");

/**
 * The id of the elements of `remote`'s `<form>`: the function's own, and the
 * key of a `for(id)` instance, so a list of rows needs no ids of its own.
 */
export const remoteId = (remote: RemoteForm): string =>
  (new URLSearchParams(remote.action.slice(1)).get("/remote") ?? "").replace(/[^\w-]+/g, "-");

/** `data` with what `remote` says was posted over it. */
export function withPosted<A>(data: A, remote: RemoteForm): A;
export function withPosted(data: Path.FormValue, remote: RemoteForm): Path.FormValue {
  const posted = remote.fields.value();
  return Predicate.isObject(data) && Predicate.isObject(posted) ? { ...data, ...posted } : data;
}

/** The error tree of `remote`'s messages, or none. */
export const remoteErrors = (remote: RemoteForm): Errors.FormErrors =>
  Errors.issuesToErrors(remote.fields.allIssues() ?? []);

/**
 * `schema` as the Standard Schema a remote form validates with: a post reads
 * as the form's own validation reads its data, and the messages are the same
 * ones. `onResult` sees each result.
 */
export const standardSchema = <S extends Validate.ServiceFreeSchema>(
  schema: S,
  format: Issues.LeafFormatter = Issues.defaultLeafFormatter,
  onResult: (result: Validate.ValidationResult<S["Type"]>) => void = () => {},
): StandardSchema<never, S["Type"]> => ({
  "~standard": {
    version: 1,
    vendor: "effect-forms",
    validate: (posted) => {
      const result = Validate.validateValueSync(
        schema,
        FormBody.readInputs(FormBody.readUnticked(isRecord(posted) ? posted : {}, schema), schema),
        format,
      );
      onResult(result);
      return result.isValid
        ? { value: result.data }
        : { issues: Errors.flattenErrors(result.errors) };
    },
  },
});
