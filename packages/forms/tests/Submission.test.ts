import * as Option from "effect/Option";
import { assert, describe, expect, it } from "vite-plus/test";
import { type FormActionResult, failure, success } from "../src/Result.ts";
import { make as makeFormState } from "../src/State.ts";
import { computeDataApplication, resultToUpdate } from "../src/Submission.ts";
import { computeTainted, isAnyTainted } from "../src/Tainted.ts";

describe("resultToUpdate", () => {
  it("Success → data + errors + valid", () => {
    const update = resultToUpdate(success(makeFormState({ a: 1 })));
    expect(update).toMatchObject({ data: { a: 1 }, isValid: true });
  });

  it("Failure → data + errors + invalid", () => {
    const update = resultToUpdate(failure(makeFormState({ a: 1 }, { errors: { a: ["x"] } })));
    expect(update.isValid).toBe(false);
    expect(update.errors).toEqual({ a: ["x"] });
  });

  it("Redirect → redirect location", () => {
    const result: FormActionResult<unknown> = { _tag: "Redirect", status: 303, location: "/done" };
    expect(resultToUpdate(result)).toEqual({ redirect: "/done" });
  });

  it("Error → error message", () => {
    const result: FormActionResult<unknown> = { _tag: "Error", status: 500, message: "boom" };
    expect(resultToUpdate(result)).toEqual({ error: "boom", isValid: false });
  });
});

describe("computeDataApplication", () => {
  const initial = { title: "Old" };
  const submittedData = { title: "New" };

  it("on a plain successful submit, adopts the server data and rebases the baseline to it", () => {
    const appliedData = { title: "New (echoed)" };
    const applied = computeDataApplication({
      isSuccess: true,
      appliedData,
      initial,
      submittedData,
      resetForm: false,
      autoSubmit: false,
    });
    expect(applied).toEqual({ data: Option.some(appliedData), rebaseTo: Option.some(appliedData) });
  });

  it("on a failed submit, adopts the server data but does not rebase the baseline", () => {
    const appliedData = { title: "New" };
    const applied = computeDataApplication({
      isSuccess: false,
      appliedData,
      initial,
      submittedData,
      resetForm: false,
      autoSubmit: false,
    });
    expect(applied).toEqual({ data: Option.some(appliedData), rebaseTo: Option.none() });
  });

  it("with resetForm, a successful submit reverts data and rebases the baseline to the original seed", () => {
    const applied = computeDataApplication({
      isSuccess: true,
      appliedData: { title: "New" },
      initial,
      submittedData,
      resetForm: true,
      autoSubmit: false,
    });
    expect(applied).toEqual({ data: Option.some(initial), rebaseTo: Option.some(initial) });
  });

  it("with resetForm, a failed submit adopts the server data (not the seed) and does not rebase", () => {
    const appliedData = { title: "New" };
    const applied = computeDataApplication({
      isSuccess: false,
      appliedData,
      initial,
      submittedData,
      resetForm: true,
      autoSubmit: false,
    });
    expect(applied).toEqual({ data: Option.some(appliedData), rebaseTo: Option.none() });
  });

  it("auto-submit keeps local data as-is, but rebases the baseline to the submitted snapshot on success", () => {
    const applied = computeDataApplication({
      isSuccess: true,
      appliedData: { title: "server echo" },
      initial,
      submittedData,
      resetForm: false,
      autoSubmit: true,
    });
    expect(applied).toEqual({ data: Option.none(), rebaseTo: Option.some(submittedData) });
  });

  it("auto-submit does not rebase on a failed submit", () => {
    const applied = computeDataApplication({
      isSuccess: false,
      appliedData: { title: "server echo" },
      initial,
      submittedData,
      resetForm: false,
      autoSubmit: true,
    });
    expect(applied).toEqual({ data: Option.none(), rebaseTo: Option.none() });
  });

  it("save-then-navigate: after a successful submit, the field is no longer tainted against the new baseline", () => {
    const seeded = { title: "Old" };
    const edited = { title: "Saved" };

    // Before submitting, the edit is tainted against the seed.
    expect(isAnyTainted(computeTainted(seeded, edited))).toBe(true);

    // A successful submit rebases the baseline to what was actually saved.
    const applied = computeDataApplication({
      isSuccess: true,
      appliedData: edited,
      initial: seeded,
      submittedData: edited,
      resetForm: false,
      autoSubmit: false,
    });
    assert(Option.isSome(applied.rebaseTo));
    const rebasedInitial = applied.rebaseTo.value;

    // The `beforeunload` guard's `isTainted` check now sees no changes.
    expect(isAnyTainted(computeTainted(rebasedInitial, edited))).toBe(false);
  });
});
