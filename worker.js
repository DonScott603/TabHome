/**
 * @file worker.js: saving a page when no TabHome page is open.
 *
 * Contract
 * - Adds the toolbar button and the "Save to TabHome" right-click item. Either one puts
 *   the page on the waiting list (newtab/saved-pages.js), and that is all: the bookmarks
 *   and the file are never touched from here. The next TabHome page files it.
 * - The browser stops this worker whenever it likes, so nothing is kept in variables
 *   between events.
 * - The button itself shows whether it worked, because there is no status bar here.
 *
 * Spec: docs/build-plan.md §7 (Phase 5).
 */

import { queuePage } from "./newtab/saved-pages.js";

const FEEDBACK_MS = 2500;
const SAVED = { text: "✓", color: "#2563d9" }; // --accent-text and --error in newtab.css
const FAILED = { text: "!", color: "#d13b3b" };

chrome.runtime.onInstalled.addListener(async () => {
  await chrome.contextMenus.removeAll(); // a reload can find the old item still there
  chrome.contextMenus.create({
    id: "save",
    title: "Save to TabHome",
    contexts: ["page", "selection", "image", "link"],
    documentUrlPatterns: ["http://*/*", "https://*/*", "file://*/*"],
  });
});

chrome.action.onClicked.addListener((tab) => save(tab));
chrome.contextMenus.onClicked.addListener((info, tab) => save(tab, info.linkUrl));

/** Saves the page in a tab, or the link that was right-clicked on it. */
async function save(tab, linkUrl) {
  const url = linkUrl ?? (tab.url || tab.pendingUrl);
  if (/^[a-z]+:\/\/newtab\/?$/.test(url)) return; // TabHome itself
  const title = linkUrl ? linkUrl.replace(/^https?:\/\/(www\.)?/, "") : tab.title || url;
  try {
    await queuePage({ url, title });
    await showResult(tab.id, SAVED, "Saved to TabHome");
  } catch (error) {
    await showResult(tab.id, FAILED, `Couldn't save to TabHome: ${error.message}`);
  }
}

async function showResult(tabId, { text, color }, title) {
  await chrome.action.setBadgeBackgroundColor({ tabId, color });
  await chrome.action.setBadgeText({ tabId, text });
  await chrome.action.setTitle({ tabId, title });
  await new Promise((resolve) => setTimeout(resolve, FEEDBACK_MS));
  await chrome.action.setBadgeText({ tabId, text: "" });
}
