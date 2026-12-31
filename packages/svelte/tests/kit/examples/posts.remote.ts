/**
 * Worked example: the remote form of `Post.svelte`. Its command and the
 * builder's refinement run on the application's runtime. Executed by
 * `remote-form.example.test.ts`.
 */
import { redirect } from "@sveltejs/kit";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import { remoteForm } from "../../../src/kit/RemoteForm.ts";
import { JsonapiError } from "../fixtures.ts";
import { post } from "./post.ts";

export const posts: Array<{
  readonly title: string;
  readonly tags: ReadonlyArray<string>;
  readonly isDraft: boolean;
}> = [];

/** The titles already used, which only the server knows. */
class Titles extends Context.Service<
  Titles,
  { readonly isTaken: (title: string) => Effect.Effect<boolean> }
>()("example/Titles") {}

const runtime = ManagedRuntime.make(
  Layer.succeed(Titles)({
    isTaken: (title) => Effect.sync(() => posts.some((each) => each.title === title)),
  }),
);

export const createPost = remoteForm(
  post.refineEffect(["title"], ({ title }) =>
    Effect.map(
      Effect.flatMap(Titles, (titles) => titles.isTaken(title)),
      (isTaken) => (isTaken ? { path: ["title"], issue: "Already used" } : undefined),
    ),
  ),
  Effect.fnUntraced(function* ({ title, tags, isDraft }) {
    const banned = tags.indexOf("banned");
    if (banned !== -1) {
      return yield* new JsonapiError({
        status: 422,
        errors: [{ detail: "Not allowed", source: { pointer: `/data/attributes/tags/${banned}` } }],
      });
    }

    posts.push({ title, tags, isDraft });
    return isDraft ? { title } : redirect(303, "/posts");
  }),
  { runtime: { run: () => runtime } },
);
