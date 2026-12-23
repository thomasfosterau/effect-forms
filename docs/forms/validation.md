# Validation and state

How a schema becomes a form: `Form.make` binds an Effect Schema to a server-side validate-and-seed entry point. To compose a form field by field instead, see [Building a form incrementally](builder.md). Every module is listed in [Modules](modules.md).

## Usage

```ts
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import { Form } from "@thomasfosterau/effect-forms";

const Signup = Schema.Struct({
  name: Schema.String.check(Schema.isMinLength(2)),
  age: Schema.optional(Schema.FiniteFromString),
});

const signupForm = Form.make(Signup, {
  id: "signup",
  defaults: { name: "", age: undefined },
});

// In a server action / load:
declare const request: Request;
const state = await Effect.runPromise(signupForm.validate(request));
// state: { id, isValid, isPosted, data, errors, constraints, message? }
```

Modules are exposed as Effect-style namespaces (`Form`, `State`, `Result`, `Errors`, …). `Form.make(schema, { defaults })` is the server-side validate-and-seed entry point:

- **`validate(input)`** accepts a `FormData`, `URLSearchParams`, `Request`, or a plain object. It parses the body (nested `author.name` / `tags[0]` / `tags[]` notation; all-index nodes become arrays compacted in index order, except where the schema expects a record, so `qty[1042]` under a `Schema.Record` stays a key), decodes it through the schema collecting **every** field error (`errors: "all"`), and returns a serialisable [`FormState`](https://github.com/thomasfosterau/effect-forms/blob/trunk/packages/forms/src/State.ts) — valid with the decoded data, or invalid with the nested [`FormErrors`](https://github.com/thomasfosterau/effect-forms/blob/trunk/packages/forms/src/Errors.ts) tree and the **posted values preserved** so the form re-renders what the user typed. It is an `Effect`, so a schema that requires decoding services composes naturally; it never fails on the error channel (validation failures live in the returned state). A `Request` whose body can't be read as a form dies with `Form.UnreadableBody`, carrying the platform's rejection in `cause`; to handle that as a typed failure, read the body with `FormData.requestToObject(request, schema)` and pass `validate` the object.
- **`empty()`** seeds a blank, unposted form from the defaults — what a `load` returns to render a create form.

## Notes

- **Coercion is the schema's job.** An HTML body is all strings; build the schema from coercing leaves (`Schema.FiniteFromString`, `Schema.BooleanFromString`, the `Coerce` helpers) so the parsed object decodes cleanly. The parser never guesses types.
- **Update semantics.** A partial update says, per field, one of three things: set, clear or carry forward. The `Coerce` helpers and the `Command` coercions return it as a `TriState` (`Assign` / `Clear` / `CarryForward`); the `Command` adapters encode it onto the wire as the value, `null`, or an absent key, which is what an `optional(NullOr(...))` (effect-ext's `TriState.clearableNullOr`) update field decodes. `AdaptOverrides` return a `TriState` too.
- **Unreadable fields.** The adapters return a `Result`: a `jsonArray` or `structured` field posted as malformed JSON fails with a `Command.InvalidFieldPayload` (`InvalidJsonRowsError` or `InvalidStructuredJsonError`), which the all-string input schema can't catch. In an `Effect` command: `Effect.fromResult(adaptCreate(input)).pipe(Effect.flatMap(createThing))`. An override that parses its value may return a `Result` as well.
- **Tracing.** `validate`, a builder's `refineEffect` refinements, each async field validator and a `Controller` submission run in spans named `effect-forms/<Module>.<function>` (`effect-forms/Form.validate` carries `form.id`; `effect-forms/Validate.asyncFieldValidator` carries `form.field` and `form.trigger`, and leaves out the debounce), so a slow one shows in your app's traces.

## Compared with `effect/ui`'s `Validation`

`effect/ui` has a `Validation` module (experimental, since Effect 4.2) that also tracks a form's fields. This library doesn't build on it, because a posted form needs things it leaves out:

|                | `effect/ui` `Validation`                                    | This library                                                     |
| -------------- | ----------------------------------------------------------- | ---------------------------------------------------------------- |
| Rules          | A list of predicates and messages per field                 | One Schema for the whole form, shared by server and browser      |
| Shape          | A flat record of fields                                     | Nested structs, arrays and records, addressed by path            |
| Request bodies | Not decoded                                                 | `FormData` / `URLSearchParams` / `Request` decoded to that shape |
| Result         | Each field's state, derived for a `effect/ui` Model         | A JSON `FormState` that crosses the SSR boundary                 |

The field states do share their names: `Controller.fieldStatus` (the Svelte bindings' `field.meta.status`) answers `NotValidated`, `Validating`, `Valid` or `Invalid`. Use `Validation` for a form inside an `effect/ui` app that posts nothing.

See also [Errors](errors.md) and [Constraints](constraints.md).
