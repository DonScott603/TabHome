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

import { initTabsPane } from "./tabs-pane.js";

const ERROR_VISIBLE_MS = 8000;

const status = document.querySelector("#status");
const idleStatus = status.textContent;
let errorTimer;

/** Shows a failed action in the status bar for a few seconds. */
function showError(message) {
  clearTimeout(errorTimer);
  status.textContent = message;
  errorTimer = setTimeout(() => {
    status.textContent = idleStatus;
  }, ERROR_VISIBLE_MS);
}

initTabsPane(document.querySelector("#tabs-pane"), showError);
