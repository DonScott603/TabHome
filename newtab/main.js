/**
 * @file main.js: boot and wiring for the new tab page.
 *
 * Contract
 * - The only script index.html loads; every other module is reached from here.
 * - On load: starts the two panes, subscribes to `chrome.storage.onChanged` so the UI
 *   re-renders from storage, and registers the sync triggers (page load, returning to
 *   the page, a page saved from the toolbar). Debounce timings and serialization belong
 *   to sync.js, which also pushes after each local mutation.
 * - Owns the filter box and tells both panes what to show. Keys are handled in
 *   keyboard.js.
 * - Renders the status bar: linked filename, last sync time, browser name, and any
 *   reconnect / link / flag message. Nothing else on the page reports sync state.
 * - Boot never calls `requestPermission`; that needs a user gesture, so it happens only
 *   from the Reconnect button and when a file is picked.
 * - Holds no data logic and no pane markup.
 *
 * Spec: docs/build-plan.md §4-6.
 */

import { initBookmarksPane } from "./bookmarks-pane.js";
import { initKeyboard } from "./keyboard.js";
import { linkExistingFile, linkNewFile, pull, pullSoon, reconnectFile, syncStatus } from "./sync.js";
import { initTabsPane } from "./tabs-pane.js";
import { browserName, setText, toWords } from "./util.js";

const MESSAGE_VISIBLE_MS = 8000;

/* Status bar */

const status = document.querySelector("#status");
const reconnectButton = document.querySelector("#reconnect-file");
const linkButton = document.querySelector("#link-file");
const newFileButton = document.querySelector("#new-file");

let syncText = "";
let message = ""; // covers the sync text while it lasts
let messageTimer;
let latestStatusRender = 0;

/** Shows a message in the status bar for a few seconds. */
function notify(text) {
  clearTimeout(messageTimer);
  message = text;
  messageTimer = setTimeout(() => {
    message = "";
    setText(status, syncText);
  }, MESSAGE_VISIBLE_MS);
  setText(status, message);
}

/** Runs an action, reporting a failure in the status bar instead of throwing. */
async function attempt(failure, action) {
  try {
    await action();
  } catch (error) {
    notify(`${failure}: ${error.message}`);
  }
}

const renderStatus = () => attempt("Couldn't check the linked file", async () => {
  const thisRender = ++latestStatusRender;
  const sync = await syncStatus();
  if (thisRender !== latestStatusRender) return; // a newer one has started
  syncText = describeSync(sync);
  setText(status, message || syncText);
  reconnectButton.hidden = sync.state !== "disconnected";
  linkButton.hidden = newFileButton.hidden = !["unlinked", "failed"].includes(sync.state);
});

function describeSync({ state, fileName, lastSyncAt, lastError }) {
  switch (state) {
    case "unsupported":
      return "File access is disabled in this browser — enable brave://flags/#file-system-access-api and restart.";
    case "unlinked":
      return "Not linked to a file — bookmarks live in this browser only.";
    case "disconnected":
      return `${fileName} is disconnected — changes stay in this browser until you reconnect it.`;
    case "failed":
      return `${lastError.split("\n")[0]} — changes stay in this browser for now.`;
    case "linked":
      return [fileName, lastSyncAt && `synced ${clockTime(lastSyncAt)}`, browserName()]
        .filter(Boolean)
        .join(" · ");
  }
}

function clockTime(iso) {
  return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
}

reconnectButton.addEventListener("click", () => attempt("Couldn't reconnect the file", reconnectFile));
linkButton.addEventListener("click", () => attempt("Couldn't link that file", linkExistingFile));
newFileButton.addEventListener("click", () => attempt("Couldn't create the file", linkNewFile));

/* Panes */

const tabsPane = initTabsPane(document.querySelector("#tabs-pane"), { attempt, notify });
const bookmarksPane = initBookmarksPane(document.querySelector("#bookmarks-pane"), {
  attempt,
  notify,
  searchAllSpaces,
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  const changed = (...keys) => keys.some((key) => key in changes);
  if (changed("data", "activeSpaceId", "collapsedGroupIds", "fileLinked")) bookmarksPane.render();
  if (changed("fileLinked", "lastSyncAt", "lastError")) renderStatus();
  if (changes.savedPages?.newValue) syncNow();
});

/* Filter */

const filterBox = document.querySelector("#filter");
const allSpacesBox = document.querySelector("#all-spaces");
let filterShown = Promise.resolve();

function applyFilter() {
  const filter = { words: toWords(filterBox.value), allSpaces: allSpacesBox.checked };
  filterShown = Promise.all([tabsPane.setFilter(filter), bookmarksPane.setFilter(filter)]);
}

function searchAllSpaces(on) {
  if (allSpacesBox.checked === on) return;
  allSpacesBox.checked = on;
  applyFilter();
  if (on) filterBox.focus();
}

filterBox.addEventListener("input", applyFilter);
allSpacesBox.addEventListener("change", applyFilter);
initKeyboard(filterBox, {
  clearFilter() {
    filterBox.value = "";
    applyFilter();
  },
  filterShown: () => filterShown,
});

/* Sync triggers */

const syncNow = () => attempt("Couldn't sync", pull);

renderStatus();
syncNow();

// Coming back to this page is the moment to pick up what another browser saved. `focus`
// alone misses it when the cursor is in the address bar, where a new tab puts it.
function onReturn() {
  if (!document.hidden) pullSoon();
}
window.addEventListener("focus", onReturn);
document.addEventListener("visibilitychange", onReturn);
chrome.windows.onFocusChanged.addListener((windowId) => {
  if (windowId !== chrome.windows.WINDOW_ID_NONE) onReturn();
});
