/**
 * @file sync.js: owns the stored bookmarks data and reconciles it with the linked file.
 *
 * Contract
 * - `mutate()` is the only way the UI changes `data`. Every write to `data`, including
 *   the ones `pull()` makes, happens under one lock shared by all of this browser's
 *   TabHome pages, so two open pages can't overwrite each other's changes.
 * - The file is touched through two operations only:
 *   - `pull()`: read file, merge with storage, write storage; if the merge differs from
 *     what the file held, follow with `push()`.
 *   - `push()`: read the file again, merge with storage, write the file. The re-read
 *     right before writing is what stops one browser clobbering another. Never skip it.
 * - Triggers: pull on page load and window focus (debounced about 2 s); push after a
 *   local mutation (debounced about 1.5 s).
 * - Operations are serialized, so a pull and a push never interleave.
 * - Failures are recorded in `lastError` and never thrown at the UI, which keeps working
 *   from storage. With no linked file, both operations do nothing.
 * - No DOM. Merge rules live in schema.js; file access lives in file-store.js.
 *
 * Spec: docs/build-plan.md §4.
 */

import { emptyData } from "./schema.js";

const DATA_LOCK = "tabhome-data";

/** The stored spaces, folders and bookmarks; empty until something is saved. */
export async function loadData() {
  const { data } = await chrome.storage.local.get("data");
  return data ?? emptyData();
}

/**
 * Applies one change to the stored data.
 *
 * @param {(data: object, now: string) => object} change returns the new data; throwing
 *   leaves storage untouched
 */
export function mutate(change) {
  return navigator.locks.request(DATA_LOCK, async () => {
    const now = new Date().toISOString();
    const data = change(await loadData(), now);
    await chrome.storage.local.set({ data: { ...data, updatedAt: now } });
  });
}
