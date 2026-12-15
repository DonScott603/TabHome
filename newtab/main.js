/**
 * @file main.js: boot and wiring for the new tab page.
 *
 * Contract
 * - The only script index.html loads; every other module is reached from here.
 * - On load: starts the two panes, subscribes to `chrome.storage.onChanged` so the UI
 *   re-renders from storage, and registers the sync triggers (page load, window focus,
 *   local mutation). Debounce timings and serialization belong to sync.js.
 * - Renders the status bar: linked filename, last sync time, browser name, and any
 *   reconnect / link / flag message. Nothing else on the page reports sync state.
 * - Boot never calls `requestPermission`; that needs a user gesture, so it happens only
 *   from the Reconnect button.
 * - Holds no data logic and no pane markup.
 *
 * Spec: docs/build-plan.md §4-6.
 */

import { initBookmarksPane } from "./bookmarks-pane.js";
import { mutate } from "./sync.js";
import { initTabsPane } from "./tabs-pane.js";

const MESSAGE_VISIBLE_MS = 8000;

const status = document.querySelector("#status");
const idleStatus = status.textContent;
let messageTimer;

/** Shows a message in the status bar for a few seconds. */
function notify(message) {
  clearTimeout(messageTimer);
  status.textContent = message;
  messageTimer = setTimeout(() => {
    status.textContent = idleStatus;
  }, MESSAGE_VISIBLE_MS);
}

/** Runs an action, reporting a failure in the status bar instead of throwing. */
async function attempt(failure, action) {
  try {
    await action();
  } catch (error) {
    notify(`${failure}: ${error.message}`);
  }
}

initTabsPane(document.querySelector("#tabs-pane"), { attempt, notify });
const bookmarksPane = initBookmarksPane(document.querySelector("#bookmarks-pane"), { attempt });

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local") bookmarksPane.render();
});

// Temporary, until Phase 3 links the real file: run `await tabhomeDev.loadSeed()` in the
// page's console to REPLACE this browser's bookmarks with tabhome-bookmarks.json from the
// extension folder.
globalThis.tabhomeDev = {
  async loadSeed() {
    const response = await fetch(chrome.runtime.getURL("tabhome-bookmarks.json"));
    const seed = await response.json();
    await mutate(() => seed);
    return `${seed.spaces.length} spaces, ${seed.groups.length} folders, ${seed.bookmarks.length} bookmarks`;
  },
};
