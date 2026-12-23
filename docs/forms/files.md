# Files

`FileField` makes the schema of an `<input type="file">`: which types it takes, how large, and how many. The browser checks them before the upload, and the server checks them again.

```ts
import * as Schema from "effect/Schema";
import { FileField } from "@thomasfosterau/effect-forms";

const Application = Schema.Struct({
  photo: Schema.optional(FileField.make({ accept: ["image/*"], maxSize: 2_000_000 })),
  attachments: FileField.many({ accept: ["application/pdf"], maxSize: 10_000_000, maxItems: 5 }),
});
// constraints: photo       → { type: "file", accept: "image/*", required: false }
//              attachments → { type: "file", accept: "application/pdf", multiple: true, required: false }
```

- `accept` takes MIME types (`image/png`), wildcards (`image/*`) and extensions (`.csv`). It is the check `FileField.isMimeType`, which also works on a `Schema.File` of your own.
- `maxSize` is in bytes.
- `many` may be empty unless you set `minItems`. One input holds the whole list, so messages about a file belong to the list's field and start with the file's name: `notes.txt: expected a file of type application/pdf`.
- `messages` replaces the default wording: `{ accept: "Choose a PDF" }`.

**The type is a claim, not a fact.** A browser names it from the file's extension, and anyone can post another. Check the contents on the server before you trust them.

## What an empty input means

A browser posts an empty, nameless file for an input with nothing chosen. `FormData.formDataToObject` reads it as absent, or as `[]` for a list. So wrap an optional file in `Schema.optional`, not `Schema.NullOr`.

A required single file has no blank value to give `Form.make` as a default. Build that form with `FormBuilder`, whose blanks need not be valid.

## Files in the form state

JSON and SvelteKit's action data can't carry a `File`. `State.withoutFiles(state)` replaces each one with `{ name, size, type }`. `/kit`'s `formAction` does this for you.

A browser won't let a page refill a file input from a server's answer. When the server refuses a form, the controller and the Svelte store keep the files the user chose, so they needn't choose them again. Without JavaScript they must.

In Svelte, bind the input with [`form.files`](../svelte/field-handles.md#files).
