# Constraints

Native input attributes (`type`, `required`, `minlength`/`maxlength`, `min`/`max`, `pattern`, `step`, `multiple`, `accept`) derived from the schema AST by `Constraints.constraintsFromSchema`. See [Validation and state](validation.md) for where `constraints` appears in the form state.

- **Constraint derivation reads schema checks, not just optionality.** `constraintsFromSchema` walks each property's `.check()`s for the `representation` annotation Effect Schema's built-in checks carry (`isMinLength`, `isBetweenLength`, `isPattern`, `isGreaterThanOrEqualTo`, `isBetween`, `isMultipleOf`, `isInt`, …), unwraps `optional` / `NullOr` unions, and descends into struct and array-item shapes. A check with no recognised representation (a bare `Schema.filter` predicate) derives nothing — there's no attribute to guess at. Anything the walk can't (or shouldn't) infer goes through the `overrides` argument, which always wins on conflict.
- **A derived attribute never rejects what the schema accepts.** Where HTML can't express a check exactly, the attribute is left out and the check runs only in validation: a `pattern` only from an `isPattern` anchored at both ends (`^…$`, the anchors stripped, since HTML adds its own), with no `i` / `m` / `s` / `y` flag, that compiles under the `v` flag browsers use; `min` / `max` from an exclusive bound only on an integer field (`isGreaterThan(0)` on an `Int` is `min: 1`); and `step` only when `min`, HTML's step base, is a multiple of it. A number with no such `step` gets `step: "any"`, because an input without one rejects fractions.

## Input types

`type` is derived where the schema says what the input holds, and left out otherwise:

| Schema of the field                                        | `type`                          |
| ---------------------------------------------------------- | ------------------------------- |
| `Finite`, `Int`, `FiniteFromString`                        | `number`                        |
| `Boolean`, `Literal(true)`                                 | `checkbox`                      |
| `DateFromString` / `DateTimeUtcFromString`                 | `date` / `datetime-local`       |
| `URLFromString`                                            | `url`                           |
| `File`, or an array of them                                | `file`                          |
| Annotated `format`: `email`, `uri`, `url`, `date`, `time`  | `email`, `url`, `date`, `time`  |

- **A checkbox is `required` only for `Literal(true)`**, since `required` on one means "must be ticked".
- **`multiple`** is set for an array of files or literals, which one control can hold. Such a control is `required` only if the array can't be empty.
- **`accept`** comes from `FileField.isMimeType`, which [`FileField.make` and `many`](files.md) add.
- **A date input reads and writes its own format** (`2026-01-31`, or `2026-01-31T09:00` for `datetime-local`), so fill the field with that and not with a full ISO timestamp.

To choose for yourself, annotate the field with `formInput`. It wins over what is derived, and `overrides` wins over both:

```ts
const Booking = Schema.Struct({
  code: Schema.FiniteFromString.annotate({ formInput: { type: "text" } }),
  photo: Schema.File.annotate({ formInput: { type: "file", accept: "image/*" } }),
});
```

## Values from number inputs

Svelte and other frameworks bind a number input to a number, and to `null` once it is emptied, while a posted form carries text. `FormData.readInputs(data, schema)` puts bound data in the form the schema reads (a number becomes text for `FiniteFromString`; `null` becomes blank or absent), so checking in the browser agrees with the server. The controller and the Svelte store call it for you.
