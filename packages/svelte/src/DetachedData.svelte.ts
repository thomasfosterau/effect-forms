import { type Path } from "@thomasfosterau/effect-forms";

/**
 * An independent deep copy of form `data`, detached from the live `$state`
 * proxy (which `structuredClone` itself rejects).
 */
export const detachedData = <A extends Path.FormValue>(data: A): A => {
  // Svelte's `Snapshot<A>` cannot be related back to a generic `A`, and
  // computing it through the recursive `FormValue` constraint never
  // terminates, so the snapshot is typed one level deep (a leaf, or an object).
  const snapshot = $state.snapshot<Path.FormLeaf | object>(data);
  // SAFETY: `data` holds an `A`, and `$state.snapshot` of form data (plain,
  // structured-cloneable values) is a deep copy of the same shape; this is
  // the one point that claims `A` back.
  return snapshot as A;
};
