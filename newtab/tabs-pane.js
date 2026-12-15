/**
 * @file tabs-pane.js: left pane, the live tab manager for the current browser.
 *
 * Contract
 * - Owns all DOM inside `#tabs-pane` and touches nothing outside it, apart from the
 *   save-to-folder popover its rows open.
 * - Reads live state from `chrome.tabs` / `chrome.windows`. Tabs are never stored.
 * - Lists tabs grouped by window; supports activate, close, save to a folder,
 *   duplicate badges, and "Close duplicates" (keeps the oldest of each set).
 * - Re-renders on `chrome.tabs` events, debounced about 100 ms.
 * - Duplicate detection compares `schema.normalizeUrl` output; opened and saved URLs
 *   are always the originals.
 * - Saving a tab is a storage mutation. This module never touches the file.
 *
 * Spec: docs/build-plan.md §6 (Left pane).
 */
