/**
 * @file saved-pages.js: pages saved from outside TabHome, on their way into the library.
 *
 * Contract
 * - `queuePage` puts a page on a waiting list in `chrome.storage.local`, under
 *   `savedPages`. `takePages` hands the list over and clears it.
 * - Why a list: the worker may be looking at a copy of the bookmarks that is days old. A
 *   bookmark written straight into a folder that another browser has since deleted would
 *   be dropped by the next merge. Pages wait here until sync.js has read the file.
 * - `addToInbox` is pure. It files pages in the first folder called "Inbox", in whichever
 *   space that is, and makes one if there is none.
 * - No DOM and no file access; both the page and the worker import this.
 *
 * Spec: docs/build-plan.md §7 (Phase 5).
 */

import { addItem, listItems } from "./schema.js";

const LOCK = "tabhome-saved-pages";
export const INBOX = "Inbox";

/** @param {{ url: string, title: string }} page */
export function queuePage(page) {
  return navigator.locks.request(LOCK, async () => {
    const { savedPages = [] } = await chrome.storage.local.get("savedPages");
    await chrome.storage.local.set({ savedPages: [...savedPages, page] });
  });
}

/**
 * Passes the waiting pages to `file` and clears the list once that has finished. If it
 * fails, or the page closes first, they stay on the list.
 */
export function takePages(file) {
  return navigator.locks.request(LOCK, async () => {
    const { savedPages = [] } = await chrome.storage.local.get("savedPages");
    if (!savedPages.length) return;
    await file(savedPages);
    await chrome.storage.local.remove("savedPages");
  });
}

/**
 * Adds pages to the Inbox, skipping any that are already in it.
 *
 * @param {object} data
 * @param {{ url: string, title: string }[]} pages
 * @param {string} [spaceId] where to make an Inbox if there is none
 * @param {string} now
 */
export function addToInbox(data, pages, spaceId, now) {
  let next = data;
  const add = (type, fields) => {
    const item = { id: crypto.randomUUID(), ...fields };
    next = addItem(next, type, item, now);
    return item;
  };

  const spaces = listItems(data, "space");
  const folders = spaces.flatMap((space) => listItems(data, "group", space.id));
  let inbox = folders.find((folder) => folder.name === INBOX);
  if (!inbox) {
    const space = spaces.find((s) => s.id === spaceId) ?? spaces[0] ?? add("space", { name: "Saved" });
    inbox = add("group", { name: INBOX, spaceId: space.id, color: null });
  }
  for (const { url, title } of pages) {
    const saved = listItems(next, "bookmark", inbox.id).some((bookmark) => bookmark.url === url);
    if (!saved) add("bookmark", { url, title, groupId: inbox.id });
  }
  return next;
}
