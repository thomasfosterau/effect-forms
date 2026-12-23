/** The schema, blank state and props of `Upload.svelte`, whose types `tsc` can't read from the component. */
import { Constraints, FileField, State } from "@thomasfosterau/effect-forms";
import * as Schema from "effect/Schema";
import type { FormOptions, FormStore } from "../../src/FormStore.svelte.ts";

export const Upload = Schema.Struct({
  avatar: Schema.optional(FileField.make({ accept: ["image/*"], maxSize: 10 })),
  attachments: FileField.many({ accept: [".pdf"], maxItems: 2 }),
});
export type Upload = typeof Upload.Type;

export const blank: Upload = { attachments: [] };

export const blankState = State.make<Upload, string>(blank, {
  id: "upload",
  constraints: Constraints.constraintsFromSchema(Upload),
});

export type UploadStore = FormStore<typeof Upload, Upload, string>;

export interface UploadProps {
  readonly options?: Omit<FormOptions<typeof Upload, Upload, string>, "layer" | "schema">;
  /** Attributes after `form.props`. */
  readonly attributes?: Readonly<Record<string, string>>;
  readonly onstore?: (store: UploadStore) => void;
}
