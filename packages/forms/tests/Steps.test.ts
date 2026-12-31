import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Record from "effect/Record";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as Controller from "../src/Controller.ts";
import * as Errors from "../src/Errors.ts";
import * as Focus from "../src/Focus.ts";
import * as Form from "../src/Form.ts";
import * as FormBuilder from "../src/FormBuilder.ts";
import * as Path from "../src/Path.ts";
import * as Result from "../src/Result.ts";
import * as State from "../src/State.ts";
import * as Steps from "../src/Steps.ts";

const LongName = Schema.String.check(Schema.isMinLength(2));

/** Three steps; `newsletter` is in none, so it is the last one's. */
const signup = FormBuilder.empty
  .addField("email", LongName)
  .addField("password", LongName)
  .addField("confirm", Schema.String)
  .addField("name", LongName)
  .addField("age", Schema.FiniteFromString)
  .addField("plan", LongName)
  .addField("newsletter", LongName)
  .refine(["password", "confirm"], ({ password, confirm }) =>
    password === confirm ? undefined : { path: ["confirm"], issue: "Must match" },
  )
  .refineEffect(["email"], ({ email }) =>
    Effect.succeed(email === "taken" ? { path: ["email"], issue: "Taken" } : undefined),
  )
  .refine(["name", "email"], ({ name, email }) =>
    name === email ? { path: ["name"], issue: "Not your email" } : undefined,
  )
  .refine((all) => (all.plan === "gold" && all.age < 18 ? "Gold is for adults" : undefined))
  .steps([
    { id: "account", fields: ["email", "password", "confirm"] },
    { id: "profile", fields: ["name", "age"] },
    { id: "plan", fields: ["plan"] },
  ]);

const form = Form.fromBuilder(signup, { id: "signup" });

const account = { email: "ada", password: "secret", confirm: "secret" };
const profile = { name: "Ada", age: "36" };
const plan = { plan: "gold", newsletter: "yes" };

const post = (body: Readonly<Record<string, string>>, step?: string) =>
  new URLSearchParams(step === undefined ? body : { ...body, [Steps.fieldName]: step });

/** The names of the fields with an error. */
const failing = (errors: Errors.FormErrors) =>
  Errors.flattenErrors(errors).map((issue) => Path.toString(issue.path));

describe("Form.validateStep", () => {
  it.effect("reports only the step's own fields", () =>
    Effect.gen(function* () {
      const state = yield* form.validateStep("account", post({ email: "a", password: "pw" }));
      assert.isFalse(state.isValid);
      assert.isTrue(state.isPosted);
      assert.strictEqual(state.step, "account");
      assert.sameMembers(failing(state.errors), ["email", "confirm"]);
      assert.strictEqual(state.data.email, "a");
    }),
  );

  it.effect("answers the next step, not yet posted, with what was sent kept", () =>
    Effect.gen(function* () {
      const state = yield* form.validateStep("account", post(account));
      assert.isTrue(state.isValid);
      assert.isFalse(state.isPosted);
      assert.strictEqual(state.step, "profile");
      assert.deepStrictEqual<unknown>(state.data, { ...form.empty().data, ...account });
    }),
  );

  it.effect("runs a refinement in the step that completes its fields", () =>
    Effect.gen(function* () {
      const mismatch = yield* form.validateStep("account", post({ ...account, confirm: "no" }));
      assert.deepStrictEqual(mismatch.errors, { confirm: ["Must match"] });
      const taken = yield* form.validateStep("account", post({ ...account, email: "taken" }));
      assert.deepStrictEqual(taken.errors, { email: ["Taken"] });
      const same = yield* form.validateStep(
        "profile",
        post({ ...account, ...profile, name: "ada" }),
      );
      assert.deepStrictEqual(same.errors, { name: ["Not your email"] });
    }),
  );

  it.effect("skips a refinement whose fields aren't all there", () =>
    Effect.gen(function* () {
      const state = yield* form.validateStep("profile", post(profile));
      assert.isTrue(state.isValid);
      assert.strictEqual(state.step, "plan");
    }),
  );

  it.effect("gives the last step the fields and refinements no step claims", () =>
    Effect.gen(function* () {
      const blank = yield* form.validateStep("plan", post({}));
      assert.sameMembers(failing(blank.errors), ["plan", "newsletter"]);
      const child = { ...account, ...profile, ...plan, age: "9" };
      const state = yield* form.validateStep("plan", post(child));
      assert.deepStrictEqual(state.errors, { _errors: ["Gold is for adults"] });
      const passed = yield* form.validateStep("plan", post({ ...child, age: "36" }));
      assert.isTrue(passed.isValid && passed.isPosted);
      assert.strictEqual(passed.step, "plan");
    }),
  );
});

describe("Form.submit", () => {
  it.effect("validates a step before the last alone, and leaves its marker out of the data", () =>
    Effect.gen(function* () {
      const submitted = yield* form.submit(post({ ...account, email: "a" }, "account"));
      assert.propertyVal(submitted, "_tag", "StepAnswered");
      assert.strictEqual(submitted.state.step, "account");
      assert.notProperty(submitted.state.data, Steps.fieldName);
    }),
  );

  it.effect(
    "validates the whole form from the last step, and goes back to the first at fault",
    () =>
      Effect.gen(function* () {
        const body = { ...account, ...profile, ...plan };
        const done = yield* form.submit(post(body, "plan"));
        assert.propertyVal(done, "_tag", "WholeValidated");
        assert.isTrue(done.state.isValid);
        assert.deepStrictEqual(done.state.data, { ...body, age: 36 });
        const back = yield* form.submit(post({ ...body, name: "", plan: "" }, "plan"));
        assert.isFalse(back.state.isValid);
        assert.strictEqual(back.state.step, "profile");
        assert.notProperty(back.state.data, Steps.fieldName);
      }),
  );

  it.effect("never takes a step it doesn't know for a passed one", () =>
    Effect.gen(function* () {
      const submitted = yield* form.submit(post(account, "nowhere"));
      assert.propertyVal(submitted, "_tag", "WholeValidated");
      assert.isFalse(submitted.state.isValid);
    }),
  );

  it.effect("keeps a field of that name in a form without steps", () =>
    Effect.gen(function* () {
      const plain = Form.fromBuilder(FormBuilder.empty.addField(Steps.fieldName, LongName));
      const submitted = yield* plain.submit(post({}, "kept"));
      assert.deepStrictEqual(submitted.state.data, { [Steps.fieldName]: "kept" });
      assert.notProperty(submitted.state, "step");
    }),
  );
});

describe("FormBuilder.steps", () => {
  it("refuses two steps of one id, merged ones included", () => {
    const one = FormBuilder.empty.addField("a", Schema.String).steps([{ id: "x", fields: ["a"] }]);
    const other = FormBuilder.empty.addField("b", Schema.String);
    assert.throws(() => one.merge(other.steps([{ id: "x", fields: ["b"] }])), /"x"/);
    const merged = one.merge(other.steps([{ id: "y", fields: ["b"] }]));
    assert.deepStrictEqual(
      merged.stepList.map((step) => step.id),
      ["x", "y"],
    );
  });
});

type Data = Readonly<
  Record<"email" | "password" | "confirm" | "name" | "age" | "plan" | "newsletter", string>
>;
const blank: Data = {
  email: "",
  password: "",
  confirm: "",
  name: "",
  age: "",
  plan: "",
  newsletter: "",
};
const root = Focus.root<Data>();

const makeController = (
  source: State.FormState<Data>,
  options: Omit<Controller.ControllerOptions<Data>, "steps"> = {},
) =>
  Option.match(Controller.stepsOf(signup), {
    onNone: () => Controller.make(source, options),
    onSome: (steps) => Controller.make(source, { ...options, steps }),
  });

describe("Controller: steps", () => {
  it.effect("holds a failing step, showing its errors and no later one's", () =>
    Effect.gen(function* () {
      const controller = yield* makeController(State.make(blank));
      assert.isFalse(yield* controller.next);
      const state = yield* SubscriptionRef.get(controller.state);
      assert.deepStrictEqual(state.step, Option.some("account"));
      assert.sameMembers(failing(state.errors.client), ["email", "password"]);
      assert.isNotEmpty(yield* controller.visibleErrorsAt(root.key("email")));
    }),
  );

  it.effect("moves on from a passing step, back, and on again", () =>
    Effect.gen(function* () {
      const controller = yield* makeController(State.make({ ...blank, ...account }));
      assert.isTrue(yield* controller.next);
      const moved = yield* SubscriptionRef.get(controller.state);
      assert.deepStrictEqual(moved.step, Option.some("profile"));
      assert.isTrue(moved.isValid && !moved.isPosted);
      yield* controller.dispatch(Controller.back);
      yield* controller.dispatch(Controller.back);
      const returned = yield* SubscriptionRef.get(controller.state);
      assert.deepStrictEqual(returned.step, Option.some("account"));
      assert.strictEqual(returned.data.email, "ada");
    }),
  );

  it.effect("stays at the last step once it passes", () =>
    Effect.gen(function* () {
      const data = { ...blank, ...account, ...profile, ...plan };
      const controller = yield* makeController(State.make(data, { step: "plan" }));
      assert.isTrue(yield* controller.next);
      const state = yield* SubscriptionRef.get(controller.state);
      assert.deepStrictEqual(state.step, Option.some("plan"));
    }),
  );

  it.effect("validates only the steps reached as the user types", () =>
    Effect.gen(function* () {
      const source = State.make({ ...blank, ...account }, { step: "profile" });
      const controller = yield* makeController(source, { mode: { validation: "onBlur" } });
      yield* controller.dispatch(Controller.set(root.key("confirm"), "no"));
      yield* controller.dispatch(Controller.blur(root.key("name")));
      const state = yield* SubscriptionRef.get(controller.state);
      assert.sameMembers(failing(state.errors.client), ["confirm", "name"]);
    }),
  );

  it.effect("goes nowhere while an input of the step holds text it can't read", () =>
    Effect.gen(function* () {
      const source = State.make({ ...blank, ...account, ...profile }, { step: "profile" });
      const controller = yield* makeController(source);
      const issue = { message: "Enter a number", isUnreadable: true };
      yield* controller.dispatch(Controller.reportInput(["age"], Option.some(issue)));
      assert.isFalse(yield* controller.next);
      const state = yield* SubscriptionRef.get(controller.state);
      assert.deepStrictEqual(state.errors.client, { age: ["Enter a number"] });
    }),
  );

  it.effect("goes to the first step at fault when the server refuses the whole form", () =>
    Effect.gen(function* () {
      const data = { ...blank, ...account, ...profile, ...plan };
      const controller = yield* makeController(State.make(data, { step: "plan" }));
      const errors = Errors.issuesToErrors([
        { path: ["plan"], message: "Sold out" },
        { path: ["name"], message: "Reserved" },
      ]);
      yield* controller.submit(
        Effect.succeed(Result.failure(State.invalid(data, { errors, isPosted: true }), 409)),
      );
      const refused = yield* SubscriptionRef.get(controller.state);
      assert.deepStrictEqual(refused.step, Option.some("profile"));
      // The server has the final say again on the next submission, so it doesn't hold the step.
      assert.isTrue(yield* controller.next);
      assert.deepStrictEqual(yield* controller.visibleErrorsAt(root.key("plan")), ["Sold out"]);
    }),
  );

  it.effect("starts over on a reset, and keeps its step through a snapshot", () =>
    Effect.gen(function* () {
      const controller = yield* makeController(State.make({ ...blank, ...account }));
      yield* controller.next;
      yield* controller.dispatch(Controller.reset());
      const reset = yield* SubscriptionRef.get(controller.state);
      assert.deepStrictEqual(reset.step, Option.some("account"));
      yield* controller.dispatch(Controller.hydrate(State.make(blank, { step: "plan" })));
      const restored = yield* SubscriptionRef.get(controller.state);
      assert.deepStrictEqual(restored.step, Option.some("plan"));
    }),
  );

  it.effect("moves on once for two presses that wait on one refinement", () =>
    Effect.gen(function* () {
      const asked = yield* Ref.make(0);
      const answer = yield* Deferred.make<void>();
      const slow = FormBuilder.empty
        .addField("email", LongName)
        .addField("name", Schema.String)
        .addField("plan", Schema.String)
        .refineEffect(["email"], () =>
          Ref.update(asked, (count) => count + 1).pipe(
            Effect.andThen(Deferred.await(answer)),
            Effect.as(true),
          ),
        )
        .steps([
          { id: "account", fields: ["email"] },
          { id: "profile", fields: ["name"] },
          { id: "plan", fields: ["plan"] },
        ]);
      const steps = Option.getOrUndefined(Controller.stepsOf(slow));
      assert.isDefined(steps);
      const controller = yield* Controller.make(
        State.make({ email: "ada", name: "", plan: "" }),
        steps === undefined ? {} : { steps },
      );
      const pressed = yield* Effect.forkChild(
        Effect.all([controller.next, controller.next], { concurrency: "unbounded" }),
        { startImmediately: true },
      );
      const waiting = yield* SubscriptionRef.get(controller.state);
      assert.isNotEmpty(Record.keys(waiting.validating));
      yield* Deferred.succeed(answer, undefined);
      assert.deepStrictEqual(yield* Fiber.join(pressed), [true, false]);
      const state = yield* SubscriptionRef.get(controller.state);
      assert.deepStrictEqual(state.step, Option.some("profile"));
      assert.deepStrictEqual(state.validating, {});
      assert.strictEqual(yield* Ref.get(asked), 2);
    }),
  );
});
