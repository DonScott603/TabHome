/**
 * @file settings.js: the settings panel behind the gear button.
 *
 * Contract
 * - Owns all DOM inside `#settings`. The gear opens and closes it by `popovertarget`, which
 *   also handles Escape, a click outside, and where the focus goes afterwards.
 * - To add a setting: a `<fieldset class="setting">` in index.html, and a section here that
 *   shows its value and saves changes. Settings are per browser: they go in
 *   `chrome.storage.local` under a key of their own, never in the bookmarks file.
 * - View: Roomy or Compact. `compact` in storage, and a class on `<body>`. The sizes are in
 *   newtab.css.
 * - Linked file: says what the status bar says about the file, and can change or reconnect
 *   it at any time. Failures go to the status bar, like all others.
 *
 * Spec: docs/build-plan.md §6 (Settings).
 */

import { linkExistingFile, reconnectFile } from "./sync.js";
import { setText } from "./util.js";

/**
 * Starts the panel. Resolves once the page has the right view, so that the first rows drawn
 * already have the right size.
 *
 * @param {HTMLElement} root the `#settings` element
 * @param {{ attempt: Function }} page helper from main.js
 * @returns {Promise<{
 *   showView: (compact?: boolean) => void,
 *   showFile: (state: string, text: string) => void,
 * }>} call `showView` when `compact` changes in storage, and `showFile` with the state from
 *   `syncStatus()` and the status bar's text for it
 */
export async function initSettings(root, { attempt }) {
  /* View */

  const viewSetting = root.querySelector("#view-setting");

  function showView(compact = false) {
    document.body.classList.toggle("compact", compact);
    for (const choice of viewSetting.querySelectorAll("input")) {
      choice.checked = (choice.value === "compact") === compact;
      choice.autofocus = choice.checked; // gets the focus when the panel opens
    }
  }

  viewSetting.addEventListener("change", ({ target }) => attempt("Couldn't change the view", () =>
    chrome.storage.local.set({ compact: target.value === "compact" })));

  /* Linked file */

  const fileText = root.querySelector(".linked-file");
  const changeButton = root.querySelector(".change-file");
  const changeHint = root.querySelector(".change-hint");
  const reconnectButton = root.querySelector(".reconnect-file");

  function showFile(state, text) {
    const supported = state !== "unsupported";
    const linked = supported && state !== "unlinked";
    setText(fileText, text);
    setText(changeButton, linked ? "Change file" : "Link file");
    changeButton.hidden = changeHint.hidden = !supported;
    reconnectButton.hidden = !linked;
  }

  changeButton.addEventListener("click", () => attempt("Couldn't link that file", linkExistingFile));
  reconnectButton.addEventListener("click", () => attempt("Couldn't reconnect the file", reconnectFile));

  await attempt("Couldn't read the view setting", async () => {
    showView((await chrome.storage.local.get("compact")).compact);
  });
  return { showView, showFile };
}
