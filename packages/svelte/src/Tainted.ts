/**
 * Tainted-field tracking, re-exported from the core's
 * {@link module:effect-forms/Tainted}.
 *
 * @module effect-forms-svelte/Tainted
 */

import { Tainted } from "@thomasfosterau/effect-forms";

/** A nested tree mirroring the form data, `true` where a leaf has changed. */
export type TaintedFields = Tainted.TaintedFields;

export const { computeTainted, deepEqual, isAnyTainted, isTaintedAt, taintedLeafPaths } = Tainted;
