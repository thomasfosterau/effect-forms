import * as Option from "effect/Option";
import { describe, expect, it, vi } from "vite-plus/test";
import { CommandFailure } from "../../src/kit/index.ts";
import { idempotentCreate } from "../../src/kit/FormAction.ts";
import { conflict409, ErrorResponse, JsonapiError, testFailure } from "./fixtures.ts";

type Input = { readonly id?: string; readonly name: string };

describe("idempotentCreate", () => {
  it("passes a successful create straight through", async () => {
    const fetchExisting = vi.fn<(id: string) => Promise<string>>(async (id) => id);
    const create = idempotentCreate(async (input: Input) => `created-${input.name}`, fetchExisting);
    await expect(create({ id: "a", name: "x" })).resolves.toBe("created-x");
    expect(fetchExisting).not.toHaveBeenCalled();
  });

  it("re-fetches the submitted id on a 409 and returns it", async () => {
    const fetchExisting = vi.fn<(id: string) => Promise<string>>(async (id) => `existing-${id}`);
    const create = idempotentCreate<Input, string>(async () => {
      throw conflict409();
    }, fetchExisting);
    await expect(create({ id: "a", name: "x" })).resolves.toBe("existing-a");
    expect(fetchExisting).toHaveBeenCalledWith("a", expect.any(AbortSignal));
  });

  it("recognises effect-jsonapi's client-side ErrorResponse at 409 too", async () => {
    const create = idempotentCreate<Input, string>(
      async () => {
        throw new ErrorResponse({ status: 409, message: "Conflict", document: Option.none() });
      },
      async (id) => id,
    );
    await expect(create({ id: "a", name: "x" })).resolves.toBe("a");
  });

  it("re-fetches a custom conflict recognised by the supplied classifier", async () => {
    class CustomConflict extends Error {
      readonly _tag = "CustomConflict" as const;
    }
    const conflict = new CustomConflict("Already created");
    const fetchExisting = vi.fn<(id: string) => Promise<string>>(async (id) => `existing-${id}`);
    const classify: CommandFailure.Classify = (error) =>
      error instanceof CommandFailure.CommandRejected && error.cause instanceof CustomConflict
        ? Option.some(CommandFailure.message(409, error.cause.message))
        : CommandFailure.jsonapiFailure(error);
    const create = idempotentCreate<Input, string>(
      async () => {
        throw conflict;
      },
      fetchExisting,
      classify,
    );
    await expect(create({ id: "a", name: "x" })).resolves.toBe("existing-a");
    expect(fetchExisting).toHaveBeenCalledWith("a", expect.any(AbortSignal));
  });

  it("rethrows the ORIGINAL conflict when the re-fetch fails", async () => {
    const conflict = conflict409("Position collision.");
    const create = idempotentCreate<Input, string>(
      async () => {
        throw conflict;
      },
      async () => {
        throw testFailure("not found");
      },
    );
    await expect(create({ id: "a", name: "x" })).rejects.toBe(conflict);
  });

  it("rethrows a 409 when the input carries no id", async () => {
    const conflict = conflict409();
    const fetchExisting = vi.fn<(id: string) => Promise<string>>(async (id) => id);
    const create = idempotentCreate<Input, string>(async () => {
      throw conflict;
    }, fetchExisting);
    await expect(create({ name: "x" })).rejects.toBe(conflict);
    await expect(create({ id: "", name: "x" })).rejects.toBe(conflict);
    expect(fetchExisting).not.toHaveBeenCalled();
  });

  it("rethrows any non-409 failure unchanged", async () => {
    const unprocessable = new JsonapiError({ status: 422, errors: [] });
    const fetchExisting = vi.fn<(id: string) => Promise<string>>(async (id) => id);
    const create = idempotentCreate<Input, string>(async () => {
      throw unprocessable;
    }, fetchExisting);
    await expect(create({ id: "a", name: "x" })).rejects.toBe(unprocessable);
    expect(fetchExisting).not.toHaveBeenCalled();
  });

  it("aborts the create Promise when the supplied signal aborts", async () => {
    const controller = new AbortController();
    const reason = new DOMException("Abandoned", "AbortError");
    let resolveStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      resolveStarted = resolve;
    });
    let createSignal!: AbortSignal;
    let abortObserved = false;
    const create = idempotentCreate<Input, string>(
      (_input, signal) => {
        createSignal = signal;
        return new Promise<string>((_resolve, reject) => {
          resolveStarted();
          signal.addEventListener(
            "abort",
            () => {
              abortObserved = true;
              reject(signal.reason);
            },
            { once: true },
          );
        });
      },
      async (id) => id,
    );
    const pending = create({ id: "a", name: "x" }, controller.signal);
    await started;
    controller.abort(reason);
    await expect(pending).rejects.toBe(reason);
    expect(createSignal.aborted).toBe(true);
    expect(abortObserved).toBe(true);
  });

  it("aborts the re-fetch Promise when the supplied signal aborts", async () => {
    const controller = new AbortController();
    const reason = new DOMException("Abandoned", "AbortError");
    let resolveStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      resolveStarted = resolve;
    });
    let fetchSignal!: AbortSignal;
    let abortObserved = false;
    const create = idempotentCreate<Input, string>(
      async () => {
        throw conflict409();
      },
      (_id, signal) => {
        fetchSignal = signal;
        return new Promise<string>((_resolve, reject) => {
          resolveStarted();
          signal.addEventListener(
            "abort",
            () => {
              abortObserved = true;
              reject(signal.reason);
            },
            { once: true },
          );
        });
      },
    );
    const pending = create({ id: "a", name: "x" }, controller.signal);
    await started;
    controller.abort(reason);
    await expect(pending).rejects.toBe(reason);
    expect(fetchSignal.aborted).toBe(true);
    expect(abortObserved).toBe(true);
  });
});
