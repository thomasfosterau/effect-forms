// @vitest-environment happy-dom
/**
 * `EntityFormDefinition.createInput` / `updateInput` are `FormSchema`s over
 * `Command.FormInputRecord`, so a renderer seeds a store straight from a
 * definition — `createForm({ schema: definition.createInput, defaults:
 * definition.createDefaults })` — with no `FormStore` constructor, no
 * hand-written `FormState`, and no casts. Checked by the `check` task's type
 * gate; the store-building itself runs in `EntityForm.svelte.test.ts`.
 */
import type { Command } from "@thomasfosterau/effect-forms";
import * as Schema from "effect/Schema";
import type { Component } from "svelte";
import { describe, expectTypeOf, it } from "vite-plus/test";
import { defineEntityForm, type EntityFormInput } from "../src/EntityForm.ts";
import { createForm, type FormSchema, type FormStore } from "../src/FormStore.svelte.ts";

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

// Never invoked here: the call itself is what must type-check. One run of it
// lives in `EntityForm.svelte.test.ts`.
const seedCreate = () =>
  createForm({ schema: definition.createInput, defaults: definition.createDefaults });
const seedUpdate = () =>
  createForm({ schema: definition.updateInput, defaults: definition.updateDefaults });

describe("EntityFormDefinition input schemas", () => {
  it("are FormSchemas over Command.FormInputRecord", () => {
    expectTypeOf(definition.createInput).toExtend<FormSchema>();
    expectTypeOf(definition.updateInput).toExtend<FormSchema>();
    expectTypeOf<EntityFormInput["Type"]>().toExtend<Command.FormInputRecord>();
    expectTypeOf<Command.FormInputRecord>().toExtend<EntityFormInput["Type"]>();
    expectTypeOf<EntityFormInput["Encoded"]>().toExtend<Command.FormInputRecord>();
    expectTypeOf<Command.FormInputRecord>().toExtend<EntityFormInput["Encoded"]>();
    expectTypeOf(definition.createInput["Type"]).toExtend<Command.FormInputRecord>();
    expectTypeOf(definition.createInput["Encoded"]).toExtend<Command.FormInputRecord>();
    expectTypeOf(definition.updateInput["Type"]).toExtend<Command.FormInputRecord>();
    expectTypeOf(definition.updateInput["Encoded"]).toExtend<Command.FormInputRecord>();
  });

  it("seed a store through createForm with zero casts", () => {
    expectTypeOf(seedCreate).returns.toExtend<
      FormStore<EntityFormInput, Command.FormInputRecord>
    >();
    expectTypeOf(seedUpdate).returns.toExtend<
      FormStore<EntityFormInput, Command.FormInputRecord>
    >();
    expectTypeOf<ReturnType<typeof seedCreate>["data"]>().toExtend<Command.FormInputRecord>();
    expectTypeOf<Command.FormInputRecord>().toExtend<ReturnType<typeof seedCreate>["data"]>();
    expectTypeOf<ReturnType<typeof seedUpdate>["data"]>().toExtend<Command.FormInputRecord>();
    expectTypeOf<Command.FormInputRecord>().toExtend<ReturnType<typeof seedUpdate>["data"]>();
  });
});
