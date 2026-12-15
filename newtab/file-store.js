/**
 * @file file-store.js: File System Access wrapper for the one bookmarks file.
 *
 * Contract
 * - Picks the file (open existing or create new), persists its handle through idb.js,
 *   queries and requests permission, reads, and writes.
 * - Picking and `requestPermission` must be called from a user gesture. At boot this
 *   module only queries permission.
 * - Feature-detects `window.showOpenFilePicker`. Brave hides it behind a flag, so its
 *   absence is a state to report, not an error.
 * - A corrupt or empty file reads as the empty schema, with the raw text passed back so
 *   the caller can record it in `lastError`.
 * - A write is one `createWritable()`, `write`, `close` sequence. Callers must have read
 *   and merged first (see sync.js); this module does not merge.
 *
 * Spec: docs/build-plan.md §5.
 */
