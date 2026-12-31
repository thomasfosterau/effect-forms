import * as Option from "effect/Option";
import * as Effect from "effect/Effect";
import * as Match from "effect/Match";
import * as Schema from "effect/Schema";
import * as SchemaParser from "effect/SchemaParser";
import { it } from "@effect/vitest";
import { describe, expect } from "vite-plus/test";
import { getError } from "../src/Errors.ts";
import { errorResult, failure, type FormActionResult, redirect, success } from "../src/Result.ts";
import { FormStateSchema, isValid, make, withError, withMessage } from "../src/State.ts";

describe("State.make", () => {
  it("defaults valid to no-errors and posted to false", () => {
    const state = make({ name: "" });
    expect(state).toMatchObject({
      id: "default",
      isValid: true,
      isPosted: false,
      data: { name: "" },
    });
  });

  it("derives valid=false when errors are present", () => {
    const state = make({ name: "" }, { errors: { name: ["Required"] } });
    expect(state.isValid).toBe(false);
    expect(isValid(state)).toBe(false);
  });

  it("only includes message/constraints when provided", () => {
    const state = make({ a: 1 });
    expect("message" in state).toBe(false);
    expect("constraints" in state).toBe(false);
  });
});

describe("withMessage / withError", () => {
  it("withMessage attaches a status payload", () => {
    const state = withMessage(make({ a: 1 }), { text: "Saved", type: "success" });
    expect(state.message).toEqual({ text: "Saved", type: "success" });
  });

  it("withError adds a field error and forces invalid", () => {
    const state = withError(make({ email: "x" }), ["email"], "Already taken");
    expect(state.isValid).toBe(false);
    expect(getError(state.errors, ["email"])).toEqual(Option.some(["Already taken"]));
  });
});

describe("FormStateSchema", () => {
  it.effect("round-trips a state across encode/decode", () =>
    Effect.gen(function* () {
      const schema = FormStateSchema(Schema.Struct({ name: Schema.String }));
      const state = make({ name: "Ada" }, { errors: { name: ["x"] } });
      const decoded = yield* SchemaParser.decodeEffect(schema)(state);
      expect(decoded.data).toEqual({ name: "Ada" });
      expect(decoded.isValid).toBe(false);
    }),
  );
});

describe("FormActionResult", () => {
  it("constructs and matches each variant", () => {
    const results: FormActionResult<{ a: number }>[] = [
      success(make({ a: 1 })),
      failure(make({ a: 2 })),
      redirect("/done"),
      errorResult("boom"),
    ];
    const tags = results.map((result) =>
      Match.value(result).pipe(
        Match.tag("Success", () => "ok"),
        Match.tag("Failure", () => "bad"),
        Match.tag("Redirect", (formRedirect) => formRedirect.location),
        Match.tag("Error", (formErrorResult) => formErrorResult.message),
        Match.exhaustive,
      ),
    );
    expect(tags).toEqual(["ok", "bad", "/done", "boom"]);
  });

  it("applies sensible default statuses", () => {
    expect(success(make({}, {})).status).toBe(200);
    expect(failure(make({}, {})).status).toBe(400);
    expect(redirect("/x").status).toBe(303);
    expect(errorResult("x").status).toBe(500);
  });
});
