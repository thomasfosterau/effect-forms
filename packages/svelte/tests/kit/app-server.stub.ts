/**
 * SvelteKit's remote forms without a SvelteKit build. `$app/server` is aliased
 * here in `vite.config.ts`: `form` and `getRequestEvent` are SvelteKit's own,
 * and so is what {@link inBrowser} answers, the browser's half of a form. Only
 * the client around that half is mocked: a submission reaches the server's
 * half directly, in SvelteKit's own encoding.
 */
import { isRedirect, type RequestEvent } from "@sveltejs/kit";
import type * as Server from "$app/server";
import type { FormData } from "@thomasfosterau/effect-forms";
import * as MutableHashMap from "effect/MutableHashMap";
import * as Option from "effect/Option";
import { assert, vi } from "vite-plus/test";
import type { RemoteForm } from "../../src/FormStore.svelte.ts";
import { requestEvent } from "./fixtures.ts";

vi.mock("../../node_modules/@sveltejs/kit/src/runtime/client/client.js", () => ({
  ...client,
  _goto: client.goto,
}));
vi.mock(
  "../../node_modules/@sveltejs/kit/src/runtime/client/remote-functions/shared.svelte.js",
  () => ({
    remote_request: (...args: Parameters<typeof remoteRequest>) => remoteRequest(...args),
    fail_unhandled_refreshes: vi.fn<() => void>(),
  }),
);
vi.mock("../../node_modules/@sveltejs/kit/src/runtime/app/state/client.svelte.js", () => ({
  page: { url: new URL("https://example.test/posts") },
}));
vi.mock("../../node_modules/@sveltejs/kit/src/runtime/app/paths/client.js", () => ({
  base: "",
  app_dir: "_app",
}));

/** What a submission does to the page, as SvelteKit's client would. */
export const client = {
  query_responses: {},
  goto: vi.fn<(location: string) => Promise<void>>(async () => {}),
  refreshAll: vi.fn<() => Promise<void>>(async () => {}),
  handle_error: vi.fn<(error: Error) => Promise<Error>>(async (error) => error),
  set_nearest_error_page: vi.fn<(error: Error) => void>(),
};

type FormBody = FormData.FormBodyRecord;

/** What SvelteKit's `form` answers a submission with. */
interface Output {
  readonly issues?: ReadonlyArray<{ readonly message: string }>;
}

/** The members of a remote form that SvelteKit keeps to itself. */
interface Internals {
  readonly __: {
    id: string;
    readonly fn: (
      data: FormBody,
      meta: FormBody,
      formData?: globalThis.FormData,
    ) => Promise<Output>;
  };
}

/** One request, as SvelteKit passes it to everything that runs for it. */
export interface RequestStore {
  readonly event: RequestEvent;
  readonly state: { readonly remote: { readonly data?: FormBody } };
}

const { form } = await vi.importActual<Pick<typeof Server, "form">>(
  "../../node_modules/@sveltejs/kit/src/runtime/app/server/remote/form.js",
);
const { form: clientForm } = await vi.importActual<{ readonly form: (id: string) => RemoteForm }>(
  "../../node_modules/@sveltejs/kit/src/runtime/client/remote-functions/form.svelte.js",
);
const { getRequestEvent, with_request_store: during } = await vi.importActual<
  Pick<typeof Server, "getRequestEvent"> & {
    readonly with_request_store: <A>(store: RequestStore, run: () => A) => A;
  }
>("@sveltejs/kit/internal/server");
const { deserialize_binary_form: readBody } = await vi.importActual<{
  readonly deserialize_binary_form: (
    request: Request,
    id: string,
  ) => Promise<{
    readonly data: FormBody;
    readonly meta: FormBody;
    readonly form_data?: globalThis.FormData;
  }>;
}>("../../node_modules/@sveltejs/kit/src/runtime/form-utils.js");

/** `during(store, run)` runs what a request does, such as rendering its page. */
export { during, form, getRequestEvent };

const isInternal = (remote: RemoteForm): remote is RemoteForm & Internals => "__" in remote;

const internals = (remote: RemoteForm): Internals["__"] => {
  assert(isInternal(remote), "not a remote form of the server");
  const { __: members } = remote;
  return members;
};

export const requestStore = (request: Request, isRemoteRequest = false): RequestStore => ({
  event: { ...requestEvent(request, {}), isRemoteRequest },
  state: { remote: {} },
});

/** Post the request of `store` to `remote`. */
export const submitTo = async (store: RequestStore, remote: RemoteForm): Promise<Output> => {
  const { id, fn } = internals(remote);
  const { data, meta, form_data: formData } = await readBody(store.event.request, id);
  return during(store, () => fn(data, meta, formData));
};

const served = MutableHashMap.empty<string, RemoteForm>();

/** Serve `remote` as SvelteKit does an export of a `.remote.ts` module, under `id`. */
export const serve = (id: string, remote: RemoteForm): void => {
  internals(remote).id = id;
  MutableHashMap.set(served, id, remote);
};

/** The browser's half of the form served under `id`, which is all a page there has of it. */
export function inBrowser<F extends RemoteForm>(id: string, remote: F): F;
export function inBrowser(id: string): RemoteForm {
  return clientForm(id);
}

const remoteRequest = async (
  url: string,
  { headers, body }: { headers: HeadersInit; body: Blob },
) => {
  const remote = MutableHashMap.get(served, url.replace("/_app/remote/", ""));
  assert(Option.isSome(remote), `nothing is served at ${url}`);
  const request = new Request(`https://example.test${url}`, {
    method: "POST",
    headers,
    body: await body.arrayBuffer(),
  });
  return submitTo(requestStore(request, true), remote.value).then(
    (output) => ({ _: output }),
    (error) => (isRedirect(error) ? { redirect: error.location } : Promise.reject(error)),
  );
};
