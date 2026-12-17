/**
 * @file recently-closed.js: the recently closed tabs, at the end of the sidebar.
 *
 * Contract
 * - Owns the section it hands to tabs-pane.js, which decides where that goes.
 * - Reads `chrome.sessions`, and only for tabs closed in this browser. Closed tabs are
 *   never stored, and never reach the file.
 * - Lists the last 10, newest first. A closed window counts as the tabs it held, and each
 *   of them can be reopened by itself.
 * - Reopening is the browser's own restore, which brings back the tab's history too.
 * - With a filter set, looks through everything the browser still remembers and shows what
 *   matches, even if the list is collapsed. The section is hidden when it has nothing.
 * - Whether the list is collapsed is kept per browser, as `recentlyClosedCollapsed` in
 *   `chrome.storage.local`.
 *
 * Spec: docs/build-plan.md §6 (Recently closed).
 */

import {
  button,
  coalesce,
  dropStale,
  element,
  getOrCreate,
  matches,
  setChildren,
  setText,
  showFavicon,
  timeAgo,
} from "./util.js";

const SHOWN = 10;
const RENDER_DELAY_MS = 100;
const TIMES_REFRESH_MS = 60 * 1000;

/**
 * @param {{ attempt: Function }} status reporting helper from main.js
 * @returns {{ el: HTMLElement, setFilter: (words: string[]) => Promise<void> }}
 */
export function initRecentlyClosed({ attempt }) {
  const el = element("section", "recently-closed");
  el.hidden = true;
  const heading = element("h2");
  const toggle = button("closed-toggle");
  const chevron = element("span", "closed-chevron");
  chevron.ariaHidden = "true";
  toggle.append(chevron, "Recently closed");
  heading.append(toggle);
  const list = element("ul", "tab-list");
  el.append(heading, list);

  const views = new Map(); // session id -> view
  let words = []; // what the filter asks for; empty means show everything

  const render = () => attempt("Couldn't list recently closed tabs", async () => {
    const [sessions, { recentlyClosedCollapsed: collapsed }] = await Promise.all([
      chrome.sessions.getRecentlyClosed(),
      chrome.storage.local.get("recentlyClosedCollapsed"),
    ]);
    const tabs = sessions.flatMap(closedTabs).filter((tab) => matches(words, tab)).slice(0, SHOWN);
    const filtering = words.length > 0;
    const open = filtering || !collapsed;

    dropStale(views, tabs);
    setChildren(list, tabs.map((tab) => {
      const view = getOrCreate(views, tab.id, createView);
      view.update(tab);
      return view.el;
    }));
    list.hidden = !open;
    toggle.disabled = filtering; // matches are always shown
    toggle.ariaExpanded = String(open);
    setText(chevron, open ? "▾" : "▸");
    el.hidden = tabs.length === 0;
  });

  toggle.addEventListener("click", () => attempt("Couldn't collapse that list", async () => {
    await chrome.storage.local.set({ recentlyClosedCollapsed: toggle.ariaExpanded === "true" });
    await render();
  }));
  list.addEventListener("click", (event) => {
    const row = event.target.closest(".closed-row");
    if (row) attempt("Couldn't reopen that tab", () => chrome.sessions.restore(row.dataset.sessionId));
  });

  attempt("Couldn't list recently closed tabs", async () => {
    chrome.sessions.onChanged.addListener(coalesce(render, RENDER_DELAY_MS));
    setInterval(render, TIMES_REFRESH_MS);
    await render();
  });

  return {
    el,
    setFilter(next) {
      words = next;
      return render();
    },
  };
}

/** The tabs in one entry of the browser's list, which is either a tab or a whole window. */
function closedTabs({ lastModified, tab, window }) {
  return (tab ? [tab] : window.tabs).map(({ sessionId, title, url = "" }) => ({
    id: sessionId,
    title: title || url,
    url,
    closedAt: lastModified * 1000,
  }));
}

function createView(sessionId) {
  const el = element("li", "closed-row");
  el.dataset.sessionId = sessionId;
  const main = button("closed-main");
  const favicon = element("span", "favicon");
  favicon.ariaHidden = "true";
  const title = element("span", "closed-title");
  const ago = element("span", "closed-ago");
  main.append(favicon, title, ago);
  el.append(main);

  return {
    el,
    update(tab) {
      setText(title, tab.title);
      setText(ago, timeAgo(tab.closedAt));
      main.title = `${tab.title}\n${tab.url}`;
      main.ariaLabel = `Reopen ${tab.title}`;
      if (favicon.dataset.url !== tab.url) showFavicon(favicon, tab);
    },
  };
}
