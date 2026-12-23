# Building a form incrementally

`Form.make` binds a hand-written `Schema.Struct`. When you'd rather compose a form field by field — reusing field groups, merging them, and attaching whole-form (cross-field) rules — reach for `FormBuilder`:

```ts
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Form, FormBuilder } from "@thomasfosterau/effect-forms";

const signup = FormBuilder.empty
  .addField("email", Schema.String.check(Schema.isMinLength(3)))
  .addField("password", Schema.String.check(Schema.isMinLength(8)))
  .addField("confirm", Schema.String)
  .addArrayField("tags", Schema.String) // an array field
  .refine((v) =>
    v.password === v.confirm ? undefined : { path: ["confirm"], issue: "Passwords must match" },
  );

// Bind it exactly like a schema (defaults are derived when omitted):
const form = Form.fromBuilder(signup, { id: "signup" });
declare const request: Request; // the incoming submission
const state = await Effect.runPromise(form.validate(request));
```

`FormBuilder.buildSchema` collapses the builder into an ordinary `Schema.Struct` (array fields become `Schema.Array(item)`) with each synchronous `refine` applied as a struct-level check — so it decodes, derives constraints, and validates like any schema. `refineEffect` attaches an **asynchronous** whole-form rule (a uniqueness check against a service, say); Effect Schema has no effectful filter, so `Form.fromBuilder` runs those on the Effect validate path and folds their failures into the same error tree.

A builder is typed by its `Schema.Struct` fields, `FormBuilder<F, RefineR>`: `buildSchema` returns `Schema.Struct<F>` itself (its decoding services are the fields' own), and `RefineR` collects only the services the `refineEffect` rules need. Without `defaults`, `Form.fromBuilder` seeds a schema-derived blank per field and types it as what it is, `Field.Blanks<F>` (`""`, `[]` or a struct of blanks, which need not be a valid encoded value); pass `defaults` (the encoded values) to type the blank form as `FormBuilder.Encoded<F>`.

## Steps

`steps` splits a form into steps that are filled in, and validated, one at a time:

```ts
const join = FormBuilder.empty
  .addField("email", Schema.NonEmptyString)
  .addField("name", Schema.NonEmptyString)
  .addField("password", Schema.String.check(Schema.isMinLength(8)))
  .addField("confirmPassword", Schema.String)
  .refine(["password", "confirmPassword"], (v) =>
    v.password === v.confirmPassword ? undefined : { path: ["confirmPassword"], issue: "Passwords must match" },
  )
  .steps([
    { id: "about", fields: ["email", "name"] },
    { id: "account", fields: ["password", "confirmPassword"] },
  ]);

const form = Form.fromBuilder(join, { id: "join" });
const state = await Effect.runPromise(form.validateStep("about", request));
// Passed: state.isValid, and state.step === "account". Failed: state.step === "about", with its errors.
```

- **A step validates its own fields**, whatever the others hold. A field that no step names belongs to the last.
- **A refinement that names its fields** (`refine(fields, predicate)`, and `refineEffect` alike) runs in the step that completes them, once they are all valid. Its predicate sees only those fields. One that names none runs in the last step.
- **`form.submit(request)`** is what a page does with a post. The body says which step it comes from, in the hidden field `Steps.fieldName` (`__step`). A step before the last answers `StepAnswered`, with the form to show next. Anything else is validated whole and answers `WholeValidated`, so a form can't be completed by skipping a step.
- **Every state says which `step` to show**: the first when blank, and after the whole form fails, the first with an error.

The server keeps nothing between steps, so each post must carry the values of the others. The Svelte store renders them as hidden inputs: see [The store](../svelte/store.md#steps), and [/kit](../svelte/kit.md#multi-step-forms) for the page action. A hidden input can't hold a file, and a password shouldn't be written into a page, so ask for both in the last step.

Back to [Validation and state](validation.md); all modules are listed in [Modules](modules.md).
