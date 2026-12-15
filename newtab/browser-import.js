/**
 * @file browser-import.js: copies the browser's own bookmarks into a TabHome folder.
 *
 * Contract
 * - Reads `chrome.bookmarks` only when asked to, and never changes it.
 * - The browser's folders are flattened into one, kept in the browser's order.
 * - Leaves out pages already saved anywhere in TabHome, so a second import only adds what
 *   is new, and `javascript:` bookmarklets, which an extension page can't run.
 *   Addresses that differ in the `#` part count as different pages.
 *
 * Spec: docs/build-plan.md §7 (Phase 4).
 */

import { addItem, listItems, normalizeUrl } from "./schema.js";

/** Every bookmark the browser holds, as `{ url, title }`. */
export async function readBrowserBookmarks() {
  const flatten = (nodes) => nodes.flatMap(({ children, url, title }) =>
    children ? flatten(children) : url ? [{ url, title: title || url }] : []);
  return flatten(await chrome.bookmarks.getTree());
}

/** The ones an import would add. */
export function selectNew(data, found) {
  const key = (url) => normalizeUrl(url) + (url.match(/#.*/)?.[0] ?? "");
  const known = new Set(data.bookmarks.map((bookmark) => key(bookmark.url)));
  return found.filter(({ url }) => {
    if (/^javascript:/i.test(url) || known.has(key(url))) return false;
    known.add(key(url));
    return true;
  });
}

/** Adds the new ones to the named folder of a space, creating the folder if needed. */
export function addImported(data, found, spaceId, folderName, now) {
  let next = data;
  let folder = listItems(data, "group", spaceId).find((group) => group.name === folderName);
  if (!folder) {
    folder = { id: crypto.randomUUID(), name: folderName, spaceId, color: null };
    next = addItem(next, "group", folder, now);
  }
  for (const { url, title } of selectNew(data, found)) {
    next = addItem(next, "bookmark", { id: crypto.randomUUID(), url, title, groupId: folder.id }, now);
  }
  return next;
}
