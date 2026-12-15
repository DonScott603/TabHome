/**
 * @file bookmarks-pane.js: right pane, spaces > folders > bookmarks.
 *
 * Contract
 * - Owns all DOM inside `#bookmarks-pane` and touches nothing outside it, apart from the
 *   space > folder popover used to move a bookmark.
 * - Renders only from `chrome.storage.local` (`data`, `activeSpaceId`), never from the
 *   file. Re-renders when storage changes.
 * - Every edit is a storage mutation built with schema.js. A delete writes tombstones
 *   for the item and all of its descendants in that same mutation.
 * - `activeSpaceId` is per-browser UI state and never reaches the file.
 * - UI text says "folder"; the data model calls the same thing a "group".
 *
 * Spec: docs/build-plan.md §6 (Right pane).
 */
