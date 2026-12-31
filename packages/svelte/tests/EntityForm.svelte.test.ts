// @vitest-environment happy-dom
/**
 * The renderer path pinned at runtime: `defineEntityForm`'s derived
 * `createInput` / `updateInput` feed `createForm({ schema, defaults })`
 * directly (the compile-time half is `EntityForm.types.test.ts`) — the store
 * seeds from the definition's blank defaults with no `FormStore` constructor
 * and no hand-written `FormState`.
 */
import * as Schema from "effect/Schema";
import type { Component } from "svelte";
import { describe, expect, it } from "vite-plus/test";
import { defineEntityForm } from "../src/EntityForm.ts";
import { createForm } from "../src/FormStore.svelte.ts";

const Uuid = Schema.String.check(Schema.isUUID());
const CreateThing = Schema.Struct({
  id: Schema.optional(Uuid),
  title: Schema.String,
  parentId: Uuid,
});
const UpdateThing = Schema.Struct({
  id: Uuid,
  title: Schema.optional(Schema.String),
  parentId: Schema.optional(Schema.NullOr(Uuid)),
});
const Picker: Component<{ readonly label: string }> = () => ({});

const definition = defineEntityForm(
  {
    create: CreateThing,
    update: UpdateThing,
    submit: { create: () => "Create thing", update: () => "Save changes" },
  },
  (entryBuilders) => [
    entryBuilders.custom("parentId", Picker, () => ({ label: "Parent" })),
    entryBuilders.text("title", { label: () => "Title" }),
  ],
);

describe("createForm over an entity-form definition", () => {
  it("seeds the create store from definition.createInput and definition.createDefaults", () => {
    const store = createForm({
      schema: definition.createInput,
      defaults: definition.createDefaults,
    });
    expect(store.data).toEqual(definition.createDefaults);
  });

  it("seeds the update store from definition.updateInput and definition.updateDefaults", () => {
    const store = createForm({
      schema: definition.updateInput,
      defaults: definition.updateDefaults,
    });
    expect(store.data).toEqual(definition.updateDefaults);
  });
});
