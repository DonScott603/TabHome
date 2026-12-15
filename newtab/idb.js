/**
 * @file idb.js: minimal IndexedDB helper for the file handle.
 *
 * Contract
 * - Stores one thing: the `FileSystemFileHandle`, in db `tabhome`, store `handles`, key
 *   `bookmarksFile`. Handles are not JSON-serializable, so they cannot go in
 *   `chrome.storage`.
 * - Bookmarks and settings never go here.
 * - Promise-based get / set / delete. Errors reject; file-store.js decides what to do.
 *
 * Spec: docs/build-plan.md §5.
 */
