import * as Cause from "effect/Cause";
import * as Logger from "effect/Logger";
import { assert, expect, vi } from "vite-plus/test";
import { CommandRejected } from "../../src/kit/CommandFailure.ts";

export const captureLogs = (): Array<Logger.Options<unknown>> => {
  const entries: Array<Logger.Options<unknown>> = [];
  const logger = Logger.make<unknown, void>((options) => {
    entries.push(options);
  });
  vi.spyOn(Logger.defaultLogger, "log").mockImplementation((options) => logger.log(options));
  return entries;
};

export const expectErrorLog = (entries: Array<Logger.Options<unknown>>): Cause.Cause<unknown> => {
  expect(entries).toHaveLength(1);
  const [entry] = entries;
  assert(entry !== undefined);
  expect(entry.logLevel).toBe("Error");
  expect(entry.message).toEqual(["Unrecognised form action command failure"]);
  return entry.cause;
};

export const expectRejectedLog = (
  entries: Array<Logger.Options<unknown>>,
  cause: unknown,
): void => {
  const logged = Cause.squash(expectErrorLog(entries));
  assert.instanceOf(logged, CommandRejected);
  expect(logged.cause).toBe(cause);
};
