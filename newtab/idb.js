/**
 * @file idb.js: minimal IndexedDB helper for the file handle.
 *
 * Contract
 * - Stores one thing: the `FileSystemFileHandle`, in db `tabhome`, store `handles`, key
 *   `bookmarksFile`. Handles are not JSON-serializable, so they cannot go in
 *   `chrome.storage`.
 * - Bookmarks and settings never go here.
 * - Promise-based get / set. Errors reject; the caller decides what to do.
 *
 * Spec: docs/build-plan.md §5.
 */

const STORE = "handles";

/** The stored value, or undefined. */
export function get(key) {
  return withStore("readonly", (store) => store.get(key));
}

export function set(key, value) {
  return withStore("readwrite", (store) => store.put(value, key));
}

async function withStore(mode, use) {
  const opening = indexedDB.open("tabhome", 1);
  opening.onupgradeneeded = () => opening.result.createObjectStore(STORE);
  const db = await settled(opening);
  try {
    return await settled(use(db.transaction(STORE, mode).objectStore(STORE)));
  } finally {
    db.close(); // waits for the transaction to finish
  }
}

function settled(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
