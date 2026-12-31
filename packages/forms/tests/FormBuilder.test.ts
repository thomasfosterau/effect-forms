import * as Option from "effect/Option";
import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Order from "effect/Order";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";
import * as SchemaParser from "effect/SchemaParser";
import { it } from "@effect/vitest";
import { describe, expect } from "vite-plus/test";
import { getError } from "../src/Errors.ts";
import { fromBuilder } from "../src/Form.ts";
import { buildSchema, empty, isFormBuilder } from "../src/FormBuilder.ts";

describe("FormBuilder composition", () => {
  it("accumulates fields via addField (key+schema, def, array) and merge", () => {
    const names = empty.addField("name", Schema.String).addField("age", Schema.FiniteFromString);
    const extra = empty.addArrayField("tags", Schema.String);
    const builder = names.merge(extra);

    expect(isFormBuilder(builder)).toBe(true);
    expect(Array.sort(Record.keys(builder.fields), Order.String)).toEqual(["age", "name", "tags"]);
  });

  it("is immutable — addField returns a new builder", () => {
    const base = empty.addField("a", Schema.String);
    const extended = base.addField("b", Schema.String);
    expect(Record.keys(base.fields)).toEqual(["a"]);
    expect(Record.keys(extended.fields)).toEqual(["a", "b"]);
  });
});

describe("FormBuilder.buildSchema", () => {
  const builder = empty
    .addField("name", Schema.String.check(Schema.isMinLength(2)))
    .addField("age", Schema.FiniteFromString)
    .addArrayField("tags", Schema.String);

  it.effect("collapses to a schema that decodes fields and array items", () =>
    Effect.gen(function* () {
      const schema = buildSchema(builder);
      const decoded = yield* SchemaParser.decodeEffect(schema)({
        name: "Ada",
        age: "31",
        tags: ["x", "y"],
      });
      expect(decoded).toEqual({ name: "Ada", age: 31, tags: ["x", "y"] });
    }),
  );
});

describe("FormBuilder sync refine (cross-field)", () => {
  const builder = empty
    .addField("password", Schema.String)
    .addField("confirm", Schema.String)
    .refine((value) =>
      value.password === value.confirm ? undefined : { path: ["confirm"], issue: "must match" },
    )
    // A field added after the refinement: it still runs against the wider values.
    .addField("hint", Schema.optional(Schema.String));
  const form = fromBuilder(builder);

  it.effect("passes when the cross-field rule holds", () =>
    Effect.gen(function* () {
      const state = yield* form.validate({ password: "secret", confirm: "secret" });
      expect(state.isValid).toBe(true);
    }),
  );

  it.effect("routes a cross-field failure to the targeted field", () =>
    Effect.gen(function* () {
      const state = yield* form.validate({ password: "secret", confirm: "nope" });
      expect(state.isValid).toBe(false);
      expect(getError(state.errors, ["confirm"])).toEqual(Option.some(["must match"]));
    }),
  );
});

describe("FormBuilder refine annotations", () => {
  it("carries the caller's annotations onto the schema check", () => {
    const schema = buildSchema(
      empty
        .addField("a", Schema.String)
        .refine(() => undefined, { title: "Always valid", description: "A test check" }),
    );
    expect(schema.ast.checks?.[0]?.annotations?.title).toBe("Always valid");
  });
});

describe("Form.fromBuilder", () => {
  const builder = empty
    .addField("name", Schema.String.check(Schema.isMinLength(2)))
    .addArrayField("tags", Schema.String);
  const form = fromBuilder(builder, { id: "signup" });

  it("derives blank encoded defaults when none are given", () => {
    expect(form.empty().data).toEqual({ name: "", tags: [] });
  });

  it.effect("retains posted values on a field failure", () =>
    Effect.gen(function* () {
      const state = yield* form.validate({ name: "A", tags: ["x"] });
      expect(state.isValid).toBe(false);
      expect(state.data.name).toBe("A");
      expect(Option.isSome(getError(state.errors, ["name"]))).toBe(true);
    }),
  );
});

describe("FormBuilder async refineEffect", () => {
  const builder = empty
    .addField("name", Schema.String)
    .refineEffect((value) =>
      Effect.succeed(
        value.name === "taken" ? { path: ["name"], issue: "already taken" } : undefined,
      ),
    )
    // A field added after the refinement: it still runs against the wider values.
    .addField("nickname", Schema.optional(Schema.String));
  const form = fromBuilder(builder);

  it.effect("passes when the async rule holds", () =>
    Effect.gen(function* () {
      const state = yield* form.validate({ name: "free" });
      expect(state.isValid).toBe(true);
    }),
  );

  it.effect("folds an async failure into the error tree", () =>
    Effect.gen(function* () {
      const state = yield* form.validate({ name: "taken" });
      expect(state.isValid).toBe(false);
      expect(getError(state.errors, ["name"])).toEqual(Option.some(["already taken"]));
    }),
  );
});
