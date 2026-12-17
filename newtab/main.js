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
 *   reconnect / link / flag message. Nothing else on the page reports sync state. Its dot
 *   goes with the text beside it: green for synced, amber for something to do, red for an
 *   error, none for anything else.
 * - Owns the Roomy / Compact setting: `compact` in `chrome.storage.local`, so per browser,
 *   and a class on `<body>`. The sizes are in newtab.css.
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

let syncLine = { text: "", dot: "" };
let message = null; // covers the sync line while it lasts
let messageTimer;
let latestStatusRender = 0;

function showStatus() {
  const { text, dot } = message ?? syncLine;
  setText(status, text);
  status.title = text; // a narrow window cuts it off
  status.dataset.dot = dot;
}

/** Shows a message in the status bar for a few seconds. */
function notify(text, dot = "") {
  clearTimeout(messageTimer);
  message = { text, dot };
  messageTimer = setTimeout(() => {
    message = null;
    showStatus();
  }, MESSAGE_VISIBLE_MS);
  showStatus();
}

/** Runs an action, reporting a failure in the status bar instead of throwing. */
async function attempt(failure, action) {
  try {
    await action();
  } catch (error) {
    notify(`${failure}: ${error.message}`, "error");
  }
}

const renderStatus = () => attempt("Couldn't check the linked file", async () => {
  const thisRender = ++latestStatusRender;
  const sync = await syncStatus();
  if (thisRender !== latestStatusRender) return; // a newer one has started
  syncLine = describeSync(sync);
  showStatus();
  reconnectButton.hidden = sync.state !== "disconnected";
  linkButton.hidden = newFileButton.hidden = !["unlinked", "failed"].includes(sync.state);
});

function describeSync({ state, fileName, lastSyncAt, lastError }) {
  switch (state) {
    case "unsupported":
      return attention("File access is disabled in this browser — enable brave://flags/#file-system-access-api and restart.");
    case "unlinked":
      return attention("Not linked to a file — bookmarks live in this browser only.");
    case "disconnected":
      return attention(`${fileName} is disconnected — changes stay in this browser until you reconnect it.`);
    case "failed":
      return { text: `${lastError.split("\n")[0]} — changes stay in this browser for now.`, dot: "error" };
    case "linked":
      return {
        text: [fileName, lastSyncAt && `synced ${clockTime(lastSyncAt)}`, browserName()].filter(Boolean).join(" · "),
        dot: lastSyncAt ? "ok" : "",
      };
  }
}

const attention = (text) => ({ text, dot: "attention" });

function clockTime(iso) {
  return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
}

reconnectButton.addEventListener("click", () => attempt("Couldn't reconnect the file", reconnectFile));
linkButton.addEventListener("click", () => attempt("Couldn't link that file", linkExistingFile));
newFileButton.addEventListener("click", () => attempt("Couldn't create the file", linkNewFile));

/* Density */

const densityButton = document.querySelector("#density");

function showDensity(compact = false) {
  document.body.classList.toggle("compact", compact);
  setText(densityButton, compact ? "Roomy view" : "Compact view"); // what a click gives
}

densityButton.addEventListener("click", () => attempt("Couldn't change the view", () =>
  chrome.storage.local.set({ compact: !document.body.classList.contains("compact") })));

// Before the panes, so the first rows drawn already have the right size.
await attempt("Couldn't read the view setting", async () => {
  showDensity((await chrome.storage.local.get("compact")).compact);
});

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
  if (changed("compact")) showDensity(changes.compact.newValue);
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
