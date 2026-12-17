/**
 * @file tabs-pane.js: left pane, the live tab manager for the current browser.
 *
 * Contract
 * - Owns all DOM inside `#tabs-pane` and touches nothing outside it, apart from the
 *   save-to-folder popover its rows open.
 * - Reads live state from `chrome.tabs` / `chrome.windows`. Tabs are never stored.
 * - Lists tabs grouped by window; supports activate, close, save to a folder,
 *   duplicate badges, and "Close duplicates" (keeps the oldest of each set, except that
 *   the page the button was clicked on always survives). The button shows how many tabs
 *   it would close.
 * - Actions run through `attempt` from main.js, which reports failures in the status bar.
 * - Re-renders on `chrome.tabs` events, coalesced to one render per 100 ms or so.
 * - Duplicate badges compare `schema.normalizeUrl` output. "Close duplicates" only closes
 *   tabs whose full URLs match, `#` part included: sites like Gmail keep the view there,
 *   so tabs that differ in it may hold different work. Opened and saved URLs are always
 *   the originals.
 * - With a filter set, lists only the tabs that match. Badges and "Close duplicates" still
 *   look at all of them.
 * - The last thing in the pane is the recently closed tabs (recently-closed.js), which keep
 *   themselves current.
 * - Saving a tab is a storage mutation. This module never touches the file.
 *
 * Spec: docs/build-plan.md §6 (Open tabs).
 */

import { openFolderPicker } from "./bookmarks-pane.js";
import { initRecentlyClosed } from "./recently-closed.js";
import { addItem, normalizeUrl } from "./schema.js";
import { mutate } from "./sync.js";
import {
  button,
  coalesce,
  displayHost,
  dropStale,
  element,
  faviconLetter,
  faviconUrl,
  getOrCreate,
  matches,
  plural,
  setChildren,
  setText,
} from "./util.js";

const RENDER_DELAY_MS = 100;

/**
 * Starts the pane: renders once, then keeps itself current from browser events.
 *
 * @param {HTMLElement} root the `#tabs-pane` element
 * @param {{ attempt: Function, notify: Function }} status reporting helpers from main.js
 * @returns {{ setFilter: (filter: { words: string[] }) => Promise<void> }}
 */
export function initTabsPane(root, { attempt, notify }) {
  const body = root.querySelector(".pane-body");
  const closeDuplicatesButton = root.querySelector("#close-duplicates");
  const closeCount = closeDuplicatesButton.querySelector(".pill");

  const windowViews = new Map(); // window id -> view
  const tabViews = new Map(); // tab id -> view
  const noMatches = element("p", "empty", "No tabs match.");
  const recentlyClosed = initRecentlyClosed({ attempt });
  let words = []; // what the filter asks for; empty means show everything

  async function render() {
    const [windows, thisWindow] = await Promise.all([
      chrome.windows.getAll({ populate: true, windowTypes: ["normal"] }),
      chrome.windows.getCurrent(), // the one this page is in, focused or not
    ]);
    windows.sort((a, b) => a.id - b.id);
    const tabs = windows.flatMap((w) => w.tabs);

    dropStale(windowViews, windows);
    dropStale(tabViews, tabs);

    const copies = new Map(); // tab id -> size of its duplicate set
    for (const set of findDuplicates(tabs, normalizeUrl)) {
      for (const tab of set) copies.set(tab.id, set.length);
    }

    const sections = windows.flatMap((w, i) => {
      const shown = w.tabs.filter((tab) => matches(words, { title: tab.title ?? "", url: tabUrl(tab) }));
      if (!shown.length) return [];
      const view = getOrCreate(windowViews, w.id, createWindowView);
      const count = plural(w.tabs.length, "tab");
      setText(view.name, `Window ${i + 1}`);
      view.here.hidden = w.id !== thisWindow.id;
      setText(view.count, words.length ? `${shown.length} of ${count}` : count);
      const rows = shown.map((tab) => {
        const tabView = getOrCreate(tabViews, tab.id, createTabView);
        updateTabView(tabView, tab, copies.get(tab.id) ?? 1);
        return tabView.el;
      });
      setChildren(view.list, rows);
      return view.el;
    });
    setChildren(body, [...(sections.length ? sections : [noMatches]), recentlyClosed.el]);
    const extras = findDuplicates(tabs, fullUrl).reduce((sum, set) => sum + set.length - 1, 0);
    setText(closeCount, String(extras));
    closeDuplicatesButton.hidden = extras === 0;
  }

  /** Saves the tab as it was when the picker opened, even if it has since moved on. */
  function saveTab(anchor, { tab }) {
    const url = tabUrl(tab);
    const title = tab.title || url;
    const save = (folder, space) => attempt("Couldn't save that tab", async () => {
      const bookmark = { id: crypto.randomUUID(), url, title, groupId: folder.id };
      await mutate((data, now) => addItem(data, "bookmark", bookmark, now));
      notify(`Saved to ${space.name} / ${folder.name}`);
    });
    attempt("Couldn't list folders", () => openFolderPicker(anchor, save));
  }

  const refresh = () => attempt("Couldn't list tabs", render);
  const scheduleRefresh = coalesce(refresh, RENDER_DELAY_MS);

  body.addEventListener("click", (event) => {
    const row = event.target.closest(".tab-row");
    if (!row) return;
    const tabId = Number(row.dataset.tabId);
    const saveButton = event.target.closest(".tab-save");
    if (saveButton) {
      saveTab(saveButton, tabViews.get(tabId));
    } else if (event.target.closest(".tab-close")) {
      attempt("Couldn't close that tab", () => chrome.tabs.remove(tabId));
    } else {
      attempt("Couldn't switch to that tab", () => activateTab(tabId));
    }
  });

  closeDuplicatesButton.addEventListener("click", () => {
    attempt("Couldn't close duplicates", closeDuplicates);
  });

  for (const event of [
    chrome.tabs.onCreated,
    chrome.tabs.onRemoved,
    chrome.tabs.onUpdated,
    chrome.tabs.onMoved,
    chrome.tabs.onActivated,
    chrome.tabs.onAttached, // with onDetached: a tab dragged to another window
    chrome.tabs.onDetached,
    chrome.tabs.onReplaced,
    chrome.windows.onRemoved,
  ]) {
    event.addListener(scheduleRefresh);
  }

  refresh();
  return {
    setFilter(filter) {
      words = filter.words;
      return Promise.all([refresh(), recentlyClosed.setFilter(words)]);
    },
  };
}

/* Tab actions */

async function activateTab(tabId) {
  const tab = await chrome.tabs.update(tabId, { active: true });
  await chrome.windows.update(tab.windowId, { focused: true });
}

/** Works from a fresh query, so it never acts on a list that has gone stale. */
async function closeDuplicates() {
  const [tabs, self] = await Promise.all([
    chrome.tabs.query({ windowType: "normal" }),
    chrome.tabs.getCurrent(),
  ]);
  const extras = findDuplicates(tabs, fullUrl).flatMap((set) => {
    const keep = set.find((tab) => tab.id === self?.id) ?? oldest(set);
    return set.filter((tab) => tab !== keep).map((tab) => tab.id);
  });
  await chrome.tabs.remove(extras);
}

/** Tabs carry no creation time, but the browser hands out ids in increasing order. */
function oldest(tabs) {
  return tabs.reduce((a, b) => (a.id < b.id ? a : b));
}

/** Sets of two or more tabs whose URLs give the same `key`. */
function findDuplicates(tabs, key) {
  const sets = Map.groupBy(
    tabs.filter((tab) => tabUrl(tab)),
    (tab) => key(tabUrl(tab)),
  );
  return [...sets.values()].filter((set) => set.length > 1);
}

const fullUrl = (url) => url;

/** A tab that hasn't finished its first navigation has only a pending URL. */
function tabUrl(tab) {
  return tab.url || tab.pendingUrl || "";
}

/* Views */

function createWindowView() {
  const el = element("section", "window");
  const heading = element("h2", "window-heading");
  const name = element("span", "window-name");
  const here = element("span", "pill pill-quiet", "this window");
  const count = element("span", "window-count");
  heading.append(name, " ", here, " ", count);
  const list = element("ul", "tab-list");
  el.append(heading, list);
  return { el, name, here, count, list };
}

function createTabView(tabId) {
  const el = element("li", "tab-row");
  el.dataset.tabId = tabId;

  const main = button("tab-main");
  const favicon = element("span", "favicon");
  favicon.ariaHidden = "true";
  const title = element("span", "tab-title");
  const badge = element("span", "badge pill");
  const host = element("span", "tab-host");
  main.append(favicon, title, badge, host);

  const save = button("icon-button tab-save", "+");
  const close = button("icon-button tab-close", "×");

  const actions = element("div", "tab-actions");
  actions.append(save, close);

  el.append(main, actions);
  return { el, main, favicon, title, badge, host, save, close, faviconKey: null, tab: null };
}

function updateTabView(view, tab, copies) {
  const url = tabUrl(tab);
  const title = tab.title || url;
  view.tab = tab;

  setText(view.title, title);
  setText(view.host, displayHost(url));
  setText(view.badge, copies > 1 ? `×${copies}` : "");
  view.badge.hidden = copies < 2;
  view.main.title = `${title}\n${url}`;
  view.main.ariaCurrent = tab.active ? "true" : null;
  view.save.ariaLabel = `Save ${title} to a folder`;
  view.close.ariaLabel = `Close ${title}`;
  updateFavicon(view, tab, url, title);
}

/**
 * The favicon endpoint answers with a globe when it has no icon, so an image error can't
 * trigger the letter fallback. `tab.favIconUrl` says whether the page has an icon at all;
 * it is only ever a flag here, because it can point at the network.
 */
function updateFavicon(view, tab, url, title) {
  const letter = faviconLetter(url, title);
  const key = tab.favIconUrl ? `${url} ${tab.favIconUrl}` : letter;
  if (view.faviconKey === key) return;
  view.faviconKey = key;

  if (!tab.favIconUrl) {
    view.favicon.replaceChildren(letter);
    return;
  }
  const img = element("img");
  img.alt = "";
  img.addEventListener("error", () => img.replaceWith(letter));
  img.src = faviconUrl(url);
  view.favicon.replaceChildren(img);
}
