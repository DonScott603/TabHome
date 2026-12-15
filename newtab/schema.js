/**
 * @file schema.js: the data model and everything that computes on it.
 *
 * Contract
 * - Pure functions only: no DOM, no `chrome.*`, no I/O. Inputs are never mutated. Must
 *   stay importable from Node so `tools/` scripts can reuse it.
 * - Defines the version 1 shape shared by the file and `chrome.storage.local.data`:
 *   `{ version, updatedAt, spaces, groups, bookmarks, tombstones }`.
 * - `normalizeUrl(url)`: comparison key for duplicate detection only. Its result is
 *   never stored or opened.
 * - `merge(a, b)`: union by id, newer `updatedAt` wins (tie keeps `a`); tombstones
 *   remove items not edited since the deletion; orphans are dropped; tombstones older
 *   than 30 days are purged; `order` is renumbered within each parent.
 * - Deletes cascade: removing a space or group tombstones it and every descendant.
 * - IDs are UUIDs; timestamps are ISO-8601 UTC strings.
 *
 * Spec: docs/build-plan.md §3.
 */

/**
 * Comparison key for duplicate detection. Two URLs with the same key are duplicates.
 * Never store or open the result. Input that isn't a valid URL is returned unchanged.
 *
 * @param {string} url
 * @returns {string}
 */
export function normalizeUrl(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return url;
  }
  u.hash = "";
  u.hostname = u.hostname.toLowerCase().replace(/^www\./, "");
  if (u.pathname.length > 1) u.pathname = u.pathname.replace(/\/$/, "");
  return u.href;
}
