/**
 * @file sync.js: reconciles `chrome.storage.local` with the linked file.
 *
 * Contract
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
