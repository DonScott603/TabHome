/**
 * @file tabs-pane.js: left pane, the live tab manager for the current browser.
 *
 * Contract
 * - Owns all DOM inside `#tabs-pane` and touches nothing outside it, apart from the
 *   save-to-folder popover its rows open.
 * - Reads live state from `chrome.tabs` / `chrome.windows`. Tabs are never stored.
 * - Lists tabs grouped by window; supports activate, close, save to a folder,
 *   duplicate badges, and "Close duplicates" (keeps the oldest of each set, except that
 *   the page the button was clicked on always survives).
 * - Failed actions go to the `onError` callback; main.js shows them in the status bar.
 * - Re-renders on `chrome.tabs` events, coalesced to one render per 100 ms or so.
 * - Duplicate detection compares `schema.normalizeUrl` output; opened and saved URLs
 *   are always the originals.
 * - Saving a tab is a storage mutation. This module never touches the file.
 *
 * Spec: docs/build-plan.md §6 (Left pane).
 */

import { normalizeUrl } from "./schema.js";
import { coalesce, displayHost, faviconUrl } from "./util.js";

const RENDER_DELAY_MS = 100;

/**
 * Starts the pane: renders once, then keeps itself current from browser events.
 *
 * @param {HTMLElement} root the `#tabs-pane` element
 * @param {(message: string) => void} onError
 */
export function initTabsPane(root, onError) {
  const body = root.querySelector(".pane-body");
  const closeDuplicatesButton = root.querySelector("#close-duplicates");

  // Elements are reused between renders, so a re-render never swaps a row out from under
  // a click, drops keyboard focus, or makes favicons flicker.
  const windowViews = new Map(); // window id -> view
  const tabViews = new Map(); // tab id -> view

  async function render() {
    const windows = await chrome.windows.getAll({ populate: true, windowTypes: ["normal"] });
    windows.sort((a, b) => a.id - b.id);
    const tabs = windows.flatMap((w) => w.tabs);

    dropStale(windowViews, windows);
    dropStale(tabViews, tabs);

    const copies = new Map(); // tab id -> size of its duplicate set
    const duplicates = findDuplicates(tabs);
    for (const set of duplicates) for (const tab of set) copies.set(tab.id, set.length);

    const sections = windows.map((w, i) => {
      const view = getOrCreate(windowViews, w.id, createWindowView);
      const count = `${w.tabs.length} ${w.tabs.length === 1 ? "tab" : "tabs"}`;
      setText(view.heading, `Window ${i + 1} · ${count}`);
      const rows = w.tabs.map((tab) => {
        const tabView = getOrCreate(tabViews, tab.id, createTabView);
        updateTabView(tabView, tab, copies.get(tab.id) ?? 1);
        return tabView.el;
      });
      setChildren(view.list, rows);
      return view.el;
    });
    setChildren(body, sections);
    closeDuplicatesButton.hidden = duplicates.length === 0;
  }

  /** Runs an async action, reporting a failure instead of throwing. */
  async function attempt(failure, action) {
    try {
      await action();
    } catch (error) {
      onError(`${failure}: ${error.message}`);
    }
  }

  const refresh = () => attempt("Couldn't list tabs", render);
  const scheduleRefresh = coalesce(refresh, RENDER_DELAY_MS);

  body.addEventListener("click", (event) => {
    const row = event.target.closest(".tab-row");
    if (!row) return;
    const tabId = Number(row.dataset.tabId);
    if (event.target.closest(".tab-close")) {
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
  const extras = findDuplicates(tabs).flatMap((set) => {
    const keep = set.find((tab) => tab.id === self?.id) ?? oldest(set);
    return set.filter((tab) => tab !== keep).map((tab) => tab.id);
  });
  await chrome.tabs.remove(extras);
}

/** Tabs carry no creation time, but the browser hands out ids in increasing order. */
function oldest(tabs) {
  return tabs.reduce((a, b) => (a.id < b.id ? a : b));
}

/** Sets of two or more tabs showing the same page. */
function findDuplicates(tabs) {
  const byPage = Map.groupBy(
    tabs.filter((tab) => tabUrl(tab)),
    (tab) => normalizeUrl(tabUrl(tab)),
  );
  return [...byPage.values()].filter((set) => set.length > 1);
}

/** A tab that hasn't finished its first navigation has only a pending URL. */
function tabUrl(tab) {
  return tab.url || tab.pendingUrl || "";
}

/* Views */

function createWindowView() {
  const el = element("section", "window");
  const heading = element("h2", "window-heading");
  const list = element("ul", "tab-list");
  el.append(heading, list);
  return { el, heading, list };
}

function createTabView(tabId) {
  const el = element("li", "tab-row");
  el.dataset.tabId = tabId;

  const main = element("button", "tab-main");
  main.type = "button";
  const favicon = element("span", "favicon");
  favicon.ariaHidden = "true";
  const title = element("span", "tab-title");
  const badge = element("span", "badge");
  const host = element("span", "tab-host");
  main.append(favicon, title, badge, host);

  const close = element("button", "tab-close");
  close.type = "button";
  close.textContent = "×";

  el.append(main, close);
  return { el, main, favicon, title, badge, host, close, faviconKey: null };
}

function updateTabView(view, tab, copies) {
  const url = tabUrl(tab);
  const title = tab.title || url;

  setText(view.title, title);
  setText(view.host, displayHost(url));
  setText(view.badge, copies > 1 ? `×${copies}` : "");
  view.badge.hidden = copies < 2;
  view.main.title = `${title}\n${url}`;
  view.main.ariaCurrent = tab.active ? "true" : null;
  view.close.ariaLabel = `Close ${title}`;
  updateFavicon(view, tab, url, title);
}

/**
 * The favicon endpoint answers with a globe when it has no icon, so an image error can't
 * trigger the letter fallback. `tab.favIconUrl` says whether the page has an icon at all;
 * it is only ever a flag here, because it can point at the network.
 */
function updateFavicon(view, tab, url, title) {
  const letter = (displayHost(url).replace(/^www\./, "") || title || "?")[0].toUpperCase();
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

/* DOM helpers */

function element(tag, className = "") {
  const el = document.createElement(tag);
  el.className = className;
  return el;
}

function setText(el, text) {
  if (el.textContent !== text) el.textContent = text;
}

function getOrCreate(views, id, create) {
  if (!views.has(id)) views.set(id, create(id));
  return views.get(id);
}

function dropStale(views, items) {
  const live = new Set(items.map((item) => item.id));
  for (const id of views.keys()) if (!live.has(id)) views.delete(id);
}

/** Makes `children` the parent's children, moving only the ones out of place. */
function setChildren(parent, children) {
  const wanted = new Set(children);
  for (const child of [...parent.children]) if (!wanted.has(child)) child.remove();
  children.forEach((child, i) => {
    if (parent.children[i] !== child) parent.insertBefore(child, parent.children[i] ?? null);
  });
}
