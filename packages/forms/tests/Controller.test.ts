import { assert, describe, it } from "@effect/vitest";
import * as Array from "effect/Array";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";
import * as Controller from "../src/Controller.ts";
import * as Errors from "../src/Errors.ts";
import * as Focus from "../src/Focus.ts";
import * as FormBuilder from "../src/FormBuilder.ts";
import type { FormPath } from "../src/Issues.ts";
import * as Result from "../src/Result.ts";
import * as State from "../src/State.ts";
import { SubmissionFailed } from "../src/Submission.ts";
import * as Validate from "../src/Validate.ts";

const Post = Schema.Struct({
  title: Schema.String.check(Schema.isMinLength(3)),
  rows: Schema.Array(Schema.Struct({ name: Schema.String })),
});
type Post = typeof Post.Type;

const root = Focus.root<Post>();
const title = root.key("title");
const rows = root.key("rows");
const rowName = (index: number) => rows.at(index).key("name");

const blank: Post = { title: "", rows: [{ name: "a" }, { name: "b" }, { name: "c" }] };
const seed = State.make<Post, string>(blank);

const get = <A, Message>(form: {
  readonly state: Controller.FormController<A, Message>["state"];
}) => SubscriptionRef.get(form.state);

const serverErrorsAt = (state: Controller.ControllerState<Post, string>, path: FormPath) =>
  Option.getOrElse(Errors.getError(state.errors.server, path), () => []);

const clientErrorsAt = (state: Controller.ControllerState<Post, string>, path: FormPath) =>
  Option.getOrElse(Errors.getError(state.errors.client, path), () => []);

describe("Controller: which errors show", () => {
  it.effect("onBlur mode shows a field's errors once it is touched", () =>
    Effect.gen(function* () {
      const form = yield* Controller.make(seed, { schema: Post, mode: { validation: "onBlur" } });
      yield* form.dispatch(Controller.set(title, "ab"));
      yield* form.dispatch(Controller.validate);
      assert.deepStrictEqual(yield* form.visibleErrorsAt(title), []);
      yield* form.dispatch(Controller.blur(title));
      assert.lengthOf(yield* form.visibleErrorsAt(title), 1);
    }),
  );

  it.effect("onChange mode validates an edit and shows only the tainted field's errors", () =>
    Effect.gen(function* () {
      const form = yield* Controller.make(seed, { schema: Post, mode: { validation: "onChange" } });
      yield* form.dispatch(Controller.set(rowName(0), "z"));
      assert.lengthOf(clientErrorsAt(yield* get(form), ["title"]), 1);
      assert.deepStrictEqual(yield* form.visibleErrorsAt(title), []);
      yield* form.dispatch(Controller.set(title, "ab"));
      assert.lengthOf(yield* form.visibleErrorsAt(title), 1);
    }),
  );

  it.effect("onSubmit mode shows nothing before a post, then revalidates each edited field", () =>
    Effect.gen(function* () {
      const form = yield* Controller.make(seed, { schema: Post });
      yield* form.dispatch(Controller.validate);
      assert.deepStrictEqual(yield* form.visibleErrorsAt(title), []);
      yield* form.dispatch(
        Controller.hydrate(State.invalid(blank, { errors: { title: ["Taken"] }, isPosted: true })),
      );
      assert.deepStrictEqual(yield* form.visibleErrorsAt(title), ["Taken"]);
      yield* form.dispatch(Controller.set(title, "ab"));
      const messages = yield* form.visibleErrorsAt(title);
      assert.lengthOf(messages, 1);
      assert.notDeepEqual(messages, ["Taken"]);
      yield* form.dispatch(Controller.set(title, "abc"));
      assert.deepStrictEqual(yield* form.visibleErrorsAt(title), []);
      assert.isTrue((yield* get(form)).isValid);
    }),
  );
});

describe("Controller: array edits carry per-row state", () => {
  const withRowError = Controller.make<Post, string>(
    State.make(blank, { errors: { rows: { "1": { name: ["Taken"] } } }, isPosted: true }),
  ).pipe(Effect.tap((form) => form.dispatch(Controller.touch(rowName(1)))));

  const cases: ReadonlyArray<readonly [string, Controller.Edited<Post>, Option.Option<number>]> = [
    ["insertItem above", Controller.insertItem(rows, 0, { name: "z" }), Option.some(2)],
    ["removeItem above", Controller.removeItem(rows, 0), Option.some(0)],
    ["swap", Controller.swap(rows, 1, 2), Option.some(2)],
    ["move", Controller.move(rows, 1, 0), Option.some(0)],
    ["append", Controller.append(rows, { name: "z" }), Option.some(1)],
    ["removeItem of the row", Controller.removeItem(rows, 1), Option.none()],
    ["replaceItem of the row", Controller.replaceItem(rows, 1, { name: "z" }), Option.none()],
    ["clearItems", Controller.clearItems(rows), Option.none()],
  ];
  it.effect.each(cases)("%s", ([, edit, expected]) =>
    Effect.gen(function* () {
      const form = yield* withRowError;
      yield* form.dispatch(edit);
      const state = yield* get(form);
      const at = [0, 1, 2, 3].filter((index) =>
        Array.isReadonlyArrayNonEmpty(serverErrorsAt(state, ["rows", index, "name"])),
      );
      assert.deepStrictEqual(at, Option.toArray(expected));
      const touched = [0, 1, 2, 3].filter((index) => state.touched[`rows[${index}].name`] === true);
      assert.deepStrictEqual(touched, Option.toArray(expected));
      assert.isTrue(state.dirtied["rows"]);
    }),
  );

  it.effect("does nothing for an index out of range", () =>
    Effect.gen(function* () {
      const form = yield* withRowError;
      const before = yield* get(form);
      yield* form.dispatch(Controller.removeItem(rows, 3));
      yield* form.dispatch(Controller.replaceItem(rows, -1, { name: "z" }));
      yield* form.dispatch(Controller.swap(rows, 0, 9));
      yield* form.dispatch(Controller.move(rows, 1, 1));
      assert.strictEqual(yield* get(form), before);
    }),
  );

  it.effect("replaceItem runs the validators of the fields it changed", () =>
    Effect.gen(function* () {
      const seen: Array<string> = [];
      const form = yield* Controller.make(seed, {
        validators: [
          Validate.on(rowName(1), {
            onChange: (name) => {
              seen.push(name);
              return undefined;
            },
          }),
        ],
      });
      yield* form.dispatch(Controller.replaceItem(rows, 1, { name: "z" }));
      yield* form.dispatch(Controller.replaceItem(rows, 0, { name: "y" }));
      assert.deepStrictEqual(seen, ["z"]);
    }),
  );
});

class Names extends Context.Service<
  Names,
  { readonly isTaken: (name: string) => Effect.Effect<boolean> }
>()("test/Names") {}

describe("Controller: async validators", () => {
  const asked: Array<string> = [];
  const taken = Effect.provideService(Names, {
    isTaken: (name) =>
      Effect.sync(() => {
        asked.push(name);
        return name === "taken";
      }).pipe(Effect.delay("1 second")),
  });
  const makeForm = Effect.suspend(() => {
    asked.length = 0;
    return Controller.make(seed, {
      validators: [
        Validate.on(title, {
          onChangeAsync: (value) =>
            Effect.gen(function* () {
              const names = yield* Names;

              return !(yield* names.isTaken(value)) || "Taken";
            }),
          asyncDebounce: "100 millis",
        }),
      ],
    });
  }).pipe(taken);

  it.effect("debounces, keeps only the latest run, and reports while it runs", () =>
    Effect.gen(function* () {
      const form = yield* makeForm;
      yield* form.dispatch(Controller.set(title, "t"));
      yield* TestClock.adjust("50 millis");
      yield* form.dispatch(Controller.set(title, "taken"));
      yield* TestClock.adjust("100 millis");
      const key = Controller.validatorKey(["title"], "change");
      assert.property((yield* get(form)).validating, key);
      yield* TestClock.adjust("1 second");
      const state = yield* get(form);
      assert.deepStrictEqual(asked, ["taken"]);
      assert.deepStrictEqual(clientErrorsAt(state, ["title"]), ["Taken"]);
      assert.isFalse(state.isValid);
      assert.deepStrictEqual(state.validating, {});
    }),
  );

  it.effect.each([
    ["reset", Controller.reset<Post>()],
    ["cancel", Controller.cancel],
  ] as const)("%s interrupts a run in flight", ([, event]) =>
    Effect.gen(function* () {
      const form = yield* makeForm;
      yield* form.dispatch(Controller.set(title, "taken"));
      yield* TestClock.adjust("500 millis");
      yield* form.dispatch(event);
      yield* TestClock.adjust("5 seconds");
      const state = yield* get(form);
      assert.deepStrictEqual(asked, []);
      assert.deepStrictEqual(state.validating, {});
      assert.deepStrictEqual(state.errors, Errors.emptySourced);
      // The controller still works.
      yield* form.dispatch(Controller.set(title, "taken!"));
      yield* TestClock.adjust("5 seconds");
      assert.deepStrictEqual(asked, ["taken!"]);
    }),
  );

  it.effect("interrupts its fibers when its scope closes", () =>
    Effect.gen(function* () {
      yield* Effect.scoped(
        Effect.flatMap(makeForm, (form) => form.dispatch(Controller.set(title, "taken"))),
      );
      yield* TestClock.adjust("5 seconds");
      assert.deepStrictEqual(asked, []);
    }),
  );

  it.effect("replaces the previous refinements run's messages, keeping the schema's", () =>
    Effect.gen(function* () {
      const builder = FormBuilder.empty
        .addField("title", Schema.String)
        .refineEffect(({ title: value }) =>
          Effect.succeed(value === "no" ? { path: ["title"], issue: "Not no" } : undefined),
        );
      const at = Focus.root<{ readonly title: string }>().key("title");
      const form = yield* Controller.make(State.make({ title: "no" }), {
        schema: FormBuilder.buildSchema(builder),
        refinements: Option.getOrElse(
          Controller.refinementsOf(builder),
          () => () => Effect.die("the builder has a refinement"),
        ),
      });
      yield* form.dispatch(Controller.validate);
      assert.deepStrictEqual((yield* get(form)).errors.client, { title: ["Not no"] });
      assert.isFalse((yield* get(form)).isValid);
      yield* form.dispatch(Controller.set(at, "yes"));
      yield* form.dispatch(Controller.validate);
      assert.deepStrictEqual((yield* get(form)).errors.client, {});
      assert.isTrue((yield* get(form)).isValid);
    }),
  );
});

describe("Controller: a binding that owns the data", () => {
  it.effect("adopt leaves changes for the next observe to handle", () =>
    Effect.gen(function* () {
      const seen: Array<string> = [];
      const form = yield* Controller.make(seed, {
        validators: [
          Validate.on(title, {
            onChange: (value) => {
              seen.push(value);
              return undefined;
            },
          }),
        ],
      });
      const data = { ...blank, title: "typed" };
      yield* form.dispatch(Controller.adopt(data));
      assert.deepStrictEqual(seen, []);
      assert.isTrue(Controller.isTaintedAt(yield* get(form), ["title"]));
      yield* form.dispatch(Controller.observe(data));
      yield* form.dispatch(Controller.observe(data));
      assert.deepStrictEqual(seen, ["typed"]);
    }),
  );
});

const saved = (data: Post) => Result.success(State.make<Post, string>(data, { message: "Saved" }));

const fail = (message: string) => Effect.fail(new SubmissionFailed({ message }));

describe("Controller: submissions", () => {
  it.effect("turns delayed on after the delay, then rebases onto what was saved", () =>
    Effect.gen(function* () {
      const form = yield* Controller.make(seed);
      yield* form.dispatch(Controller.set(title, "Hello"));
      const answer = yield* Deferred.make<Result.FormActionResult<Post, string>>();
      const fiber = yield* Effect.forkChild(form.submit(Deferred.await(answer)), {
        startImmediately: true,
      });
      assert.isTrue((yield* get(form)).submitting);
      yield* TestClock.adjust("499 millis");
      assert.isFalse((yield* get(form)).delayed);
      yield* TestClock.adjust("1 millis");
      assert.isTrue((yield* get(form)).delayed);

      yield* Deferred.succeed(answer, saved({ ...blank, title: "Hello!" }));
      yield* Fiber.join(fiber);
      const state = yield* get(form);
      assert.isFalse(state.submitting);
      assert.isFalse(state.delayed);
      assert.strictEqual(state.data.title, "Hello!");
      assert.isFalse(Controller.isTaintedAt(state, []));
      assert.deepStrictEqual(state.message, Option.some("Saved"));
      assert.deepStrictEqual(state.lastSubmitOutcome, Option.some("success"));

      yield* form.dispatch(Controller.revert);
      assert.strictEqual((yield* get(form)).data.title, "Hello");
    }),
  );

  it.effect("a failure replaces the client errors with the server's", () =>
    Effect.gen(function* () {
      const form = yield* Controller.make(seed, { schema: Post });
      yield* form.dispatch(Controller.validate);
      yield* form.submit(
        Effect.succeed(Result.failure(State.invalid(blank, { errors: { title: ["Taken"] } }))),
      );
      const state = yield* get(form);
      assert.deepStrictEqual(state.errors, { client: {}, server: { title: ["Taken"] } });
      assert.isTrue(state.isPosted);
      assert.deepStrictEqual(state.lastSubmitOutcome, Option.some("failure"));
    }),
  );

  it.effect("reports a failed send, a failing hook and an error result through onError", () =>
    Effect.gen(function* () {
      const form = yield* Controller.make(seed);
      const errors = yield* Ref.make<ReadonlyArray<string>>([]);
      const onError = (message: string) => Ref.update(errors, (all) => [...all, message]);
      yield* form.submit(fail("offline"), { onError });
      yield* form.submit(Effect.succeed(saved(blank)), { onError, onResult: () => fail("hook") });
      yield* form.submit(Effect.succeed(Result.errorResult("boom")), { onError });
      assert.deepStrictEqual(yield* Ref.get(errors), ["offline", "hook", "boom"]);
      const state = yield* get(form);
      assert.isFalse(state.submitting);
      assert.isFalse(state.isPosted);
      assert.strictEqual(state.submissionAttempts, 3);
      assert.deepStrictEqual(state.lastSubmitOutcome, Option.some("failure"));
    }),
  );

  it.effect("hands a redirect to its hook and leaves the data alone", () =>
    Effect.gen(function* () {
      const form = yield* Controller.make(seed);
      const location = yield* Ref.make("");
      yield* form.dispatch(Controller.set(title, "Hello"));
      yield* form.submit(Effect.succeed(Result.redirect("/done")), {
        onRedirect: (to) => Ref.set(location, to),
      });
      assert.strictEqual(yield* Ref.get(location), "/done");
      assert.strictEqual((yield* get(form)).data.title, "Hello");
    }),
  );

  it.effect(
    "auto-submits once a debounced change is valid, and again for an edit made meanwhile",
    () =>
      Effect.gen(function* () {
        const sent: Array<string> = [];
        const start = yield* Ref.make<Effect.Effect<void>>(Effect.void);
        const form = yield* Controller.make(seed, {
          schema: Post,
          mode: { validation: "onChange", debounce: "200 millis", autoSubmit: true },
          onAutoSubmit: Effect.flatten(Ref.get(start)),
        });
        yield* Ref.set(
          start,
          Effect.gen(function* () {
            const { data } = yield* get(form);
            sent.push(data.title);
            yield* form.submit(Effect.delay(Effect.succeed(saved(data)), "1 second"));
          }).pipe(Effect.forkDetach, Effect.asVoid),
        );
        yield* form.dispatch(Controller.set(title, "ab"));
        yield* TestClock.adjust("200 millis");
        assert.deepStrictEqual(sent, []);
        yield* form.dispatch(Controller.set(title, "abc"));
        yield* form.dispatch(Controller.set(title, "abcd"));
        yield* TestClock.adjust("200 millis");
        assert.deepStrictEqual(sent, ["abcd"]);

        // Sent while the first is in flight, as a binding that can't overlap submissions would skip it.
        yield* form.dispatch(Controller.adopt({ ...blank, title: "abcde" }));
        yield* TestClock.adjust("1 second");
        assert.strictEqual((yield* get(form)).data.title, "abcde");
        yield* TestClock.adjust("200 millis");
        assert.deepStrictEqual(sent, ["abcd", "abcde"]);
        yield* TestClock.adjust("1 minute");
        assert.deepStrictEqual(sent, ["abcd", "abcde"]);
      }),
  );
});

const statusOf = (form: Controller.FormController<Post, string>, path: FormPath) =>
  Effect.map(get(form), (state) => Controller.fieldStatus(state, path));

const noAdmin = (value: string) => value !== "admin" || "Reserved";

describe("Controller: a field's own validators and the whole form", () => {
  it.effect("a debounced validation keeps their messages, and doesn't auto-submit over them", () =>
    Effect.gen(function* () {
      const sent = yield* Ref.make(0);
      const form = yield* Controller.make(seed, {
        schema: Post,
        mode: { validation: "onChange", debounce: "200 millis", autoSubmit: true },
        validators: [Validate.on(title, { onChange: noAdmin })],
        onAutoSubmit: Ref.update(sent, (count) => count + 1),
      });
      yield* form.dispatch(Controller.set(title, "admin"));
      yield* TestClock.adjust("1 second");
      assert.deepStrictEqual(yield* form.visibleErrorsAt(title), ["Reserved"]);
      assert.isFalse((yield* get(form)).isValid);
      assert.strictEqual(yield* Ref.get(sent), 0);
      yield* form.dispatch(Controller.set(title, "someone"));
      yield* TestClock.adjust("1 second");
      assert.deepStrictEqual(yield* form.visibleErrorsAt(title), []);
      assert.strictEqual(yield* Ref.get(sent), 1);
    }),
  );

  it.effect("validating the form keeps what sync, blur and async validators each said", () =>
    Effect.gen(function* () {
      const form = yield* Controller.make(seed, {
        schema: Post,
        validators: [
          Validate.on(title, {
            onChange: noAdmin,
            onBlur: () => "Unusual",
            onChangeAsync: () => Effect.succeed("Taken"),
          }),
        ],
      });
      yield* form.dispatch(Controller.set(title, "admin"));
      yield* TestClock.adjust("1 second");
      yield* form.dispatch(Controller.blur(title));
      yield* form.dispatch(Controller.validate);
      const messages = clientErrorsAt(yield* get(form), ["title"]);
      assert.sameMembers([...messages], ["Reserved", "Unusual", "Taken"]);
      yield* form.dispatch(Controller.adopt({ ...blank, title: "other" }));
      yield* form.dispatch(Controller.validate);
      assert.notInclude(clientErrorsAt(yield* get(form), ["title"]), "Reserved");
    }),
  );

  it.effect("a validator that passes hides neither the schema's message nor another's", () =>
    Effect.gen(function* () {
      const form = yield* Controller.make(seed, {
        schema: Post,
        mode: { validation: "onChange" },
        validators: [
          Validate.on(title, {
            onChange: (value) => value !== "ab" || "Reserved",
            onBlur: () => undefined,
            onChangeAsync: () => Effect.succeed(true),
          }),
        ],
      });
      yield* form.dispatch(Controller.set(title, "a"));
      yield* TestClock.adjust("1 second");
      assert.lengthOf(clientErrorsAt(yield* get(form), ["title"]), 1);
      yield* form.dispatch(Controller.set(title, "ab"));
      yield* form.dispatch(Controller.blur(title));
      yield* TestClock.adjust("1 second");
      const messages = clientErrorsAt(yield* get(form), ["title"]);
      assert.lengthOf(messages, 2);
      assert.include(messages, "Reserved");
    }),
  );

  it.effect("their messages and the dirty flag follow a row that moves", () =>
    Effect.gen(function* () {
      const form = yield* Controller.make(State.make<Post, string>({ ...blank, title: "Hello" }), {
        schema: Post,
        validators: [Validate.on(rowName(1), { onChange: noAdmin })],
      });
      yield* form.dispatch(Controller.set(rowName(1), "admin"));
      yield* form.dispatch(Controller.move(rows, 1, 0));
      yield* form.dispatch(Controller.validate);
      const state = yield* get(form);
      assert.deepStrictEqual(clientErrorsAt(state, ["rows", 0, "name"]), ["Reserved"]);
      assert.deepStrictEqual(clientErrorsAt(state, ["rows", 1, "name"]), []);
      assert.isTrue(state.dirtied["rows[0].name"]);
      assert.isUndefined(state.dirtied["rows[1].name"]);
    }),
  );

  it.effect("an async answer about a row that has moved away is dropped", () =>
    Effect.gen(function* () {
      const form = yield* Controller.make(seed, {
        validators: [
          Validate.on(rowName(1), {
            onChangeAsync: () => Effect.as(Effect.sleep("1 second"), "Taken"),
          }),
        ],
      });
      yield* form.dispatch(Controller.set(rowName(1), "z"));
      yield* form.dispatch(Controller.removeItem(rows, 0));
      yield* TestClock.adjust("1 minute");
      assert.deepStrictEqual(clientErrorsAt(yield* get(form), ["rows", 1, "name"]), []);
    }),
  );
});

describe("Controller: a field's status", () => {
  it.effect("follows the last validation, until the field is edited", () =>
    Effect.gen(function* () {
      const form = yield* Controller.make(seed, { schema: Post });
      assert.strictEqual(yield* statusOf(form, ["title"]), "NotValidated");
      yield* form.dispatch(Controller.validate);
      assert.strictEqual(yield* statusOf(form, ["title"]), "Invalid");
      assert.strictEqual(yield* statusOf(form, ["rows", 0, "name"]), "Valid");
      yield* form.dispatch(Controller.set(rowName(0), "z"));
      assert.strictEqual(yield* statusOf(form, ["rows", 0, "name"]), "NotValidated");
      assert.strictEqual(yield* statusOf(form, ["rows", 1, "name"]), "Valid");
      yield* form.dispatch(Controller.reset());
      assert.strictEqual(yield* statusOf(form, ["title"]), "NotValidated");
    }),
  );

  it.effect("an edited array's own validators don't judge its rows", () =>
    Effect.gen(function* () {
      const form = yield* Controller.make(seed, {
        validators: [Validate.on(rows, { onChange: () => undefined })],
      });
      yield* form.dispatch(Controller.append(rows, { name: "" }));
      assert.strictEqual(yield* statusOf(form, ["rows"]), "Valid");
      assert.strictEqual(yield* statusOf(form, ["rows", 3, "name"]), "NotValidated");
    }),
  );

  it.effect("is Validating while an async validator runs, for that field only", () =>
    Effect.gen(function* () {
      const form = yield* Controller.make(seed, {
        validators: [
          Validate.on(title, {
            onChangeAsync: (value) =>
              Effect.as(Effect.sleep("1 second"), value === "free" ? undefined : "Taken"),
          }),
        ],
      });
      yield* form.dispatch(Controller.set(title, "free"));
      assert.strictEqual(yield* statusOf(form, ["title"]), "Validating");
      assert.strictEqual(yield* statusOf(form, ["rows"]), "NotValidated");
      yield* TestClock.adjust("1 second");
      assert.strictEqual(yield* statusOf(form, ["title"]), "Valid");
      yield* form.dispatch(Controller.set(title, "used"));
      yield* TestClock.adjust("1 second");
      assert.strictEqual(yield* statusOf(form, ["title"]), "Invalid");
    }),
  );
});

describe("Controller: refuse", () => {
  it.effect("shows every error, and then revalidates a field as it is fixed", () =>
    Effect.gen(function* () {
      const form = yield* Controller.make(seed, { schema: Post });
      yield* form.dispatch(Controller.validate);
      assert.deepStrictEqual(yield* form.visibleErrorsAt(title), []);
      yield* form.dispatch(Controller.refuse);
      assert.lengthOf(yield* form.visibleErrorsAt(title), 1);
      yield* form.dispatch(Controller.set(title, "Hello"));
      assert.deepStrictEqual(yield* form.visibleErrorsAt(title), []);
      assert.strictEqual((yield* get(form)).submissionAttempts, 0);
    }),
  );
});

describe("Controller: what an input finds wrong with its text", () => {
  const Person = Schema.Struct({ age: Schema.optional(Schema.Finite), size: Schema.Finite });
  type Person = typeof Person.Type;
  const person = Focus.root<Person>();
  const size = person.key("size");
  const issue = { message: "Enter a number", isUnreadable: true };
  const makePerson = Controller.make<Person, string>(
    State.make<Person, string>({ size: Number.NaN }),
    {
      schema: Person,
    },
  );
  const messagesAt = (state: Controller.ControllerState<Person, string>, path: FormPath) =>
    Option.getOrElse(Errors.getError(state.errors.client, path), () => []);

  it.effect("replaces the validators' message for the blank, until the input can be read", () =>
    Effect.gen(function* () {
      const form = yield* makePerson;
      yield* form.dispatch(Controller.reportInput(size.path, Option.some(issue)));
      yield* form.dispatch(Controller.validate);
      assert.deepStrictEqual(messagesAt(yield* get(form), ["size"]), ["Enter a number"]);
      assert.isFalse((yield* get(form)).isValid);
      yield* form.dispatch(Controller.refuse);
      yield* form.dispatch(Controller.reportInput(size.path, Option.none()));
      const [message] = messagesAt(yield* get(form), ["size"]);
      assert.isDefined(message);
      assert.notStrictEqual(message, "Enter a number");
      yield* form.dispatch(Controller.set(size, 4));
      assert.isTrue((yield* get(form)).isValid);
    }),
  );

  it.effect("makes a blank optional field invalid", () =>
    Effect.gen(function* () {
      const form = yield* makePerson;
      yield* form.dispatch(Controller.set(size, 4));
      yield* form.dispatch(Controller.reportInput(["age"], Option.some(issue)));
      yield* form.dispatch(Controller.validate);
      assert.isFalse((yield* get(form)).isValid);
      yield* form.dispatch(Controller.reset());
      yield* form.dispatch(Controller.set(size, 4));
      yield* form.dispatch(Controller.validate);
      assert.isTrue((yield* get(form)).isValid);
    }),
  );

  it.effect("yields to the validators about text it can read", () =>
    Effect.gen(function* () {
      const form = yield* Controller.make(seed, { schema: Post });
      const mismatch = { message: "Not an email", isUnreadable: false };
      yield* form.dispatch(Controller.reportInput(title.path, Option.some(mismatch)));
      yield* form.dispatch(Controller.validate);
      assert.notDeepEqual(clientErrorsAt(yield* get(form), ["title"]), ["Not an email"]);
      yield* form.dispatch(Controller.set(title, "Hello"));
      yield* form.dispatch(Controller.validate);
      assert.deepStrictEqual(clientErrorsAt(yield* get(form), ["title"]), ["Not an email"]);
    }),
  );

  it.effect("follows its row when rows move", () =>
    Effect.gen(function* () {
      const form = yield* Controller.make(seed, { schema: Post });
      yield* form.dispatch(Controller.reportInput(["rows", 1, "name"], Option.some(issue)));
      yield* form.dispatch(Controller.removeItem(rows, 0));
      yield* form.dispatch(Controller.validate);
      assert.deepStrictEqual(clientErrorsAt(yield* get(form), ["rows", 0, "name"]), [
        "Enter a number",
      ]);
    }),
  );
});
