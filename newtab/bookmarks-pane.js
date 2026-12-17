/**
 * @file bookmarks-pane.js: right pane, spaces > folders > bookmarks.
 *
 * Contract
 * - Owns all DOM inside `#bookmarks-pane` and touches nothing outside it, apart from the
 *   space > folder popover used to move a bookmark.
 * - Renders only from `chrome.storage.local` (`data`, `activeSpaceId`), never from the
 *   file. Re-renders when storage changes.
 * - Every edit is a storage mutation built with schema.js. A delete writes tombstones
 *   for the item and all of its descendants in that same mutation.
 * - `activeSpaceId` is per-browser UI state and never reaches the file.
 * - With a filter set, shows only the bookmarks that match, in the active space or in all
 *   of them, and shows them even where the folder is collapsed.
 * - Dragging is worked out by reorder.js; the resulting move is a mutation like any other.
 * - UI text says "folder"; the data model calls the same thing a "group".
 *
 * Spec: docs/build-plan.md §6 (Right pane).
 */

import { addImported, readBrowserBookmarks, selectNew } from "./browser-import.js";
import { initReorder } from "./reorder.js";
import { INBOX } from "./saved-pages.js";
import { addItem, emptyData, listItems, moveItem, removeItem, updateItem } from "./schema.js";
import { linkExistingFile, loadData, mutate, syncStatus } from "./sync.js";
import {
  browserName,
  button,
  cachedFavicon,
  dropStale,
  element,
  faviconLetter,
  getOrCreate,
  inkOn,
  matches,
  plural,
  setChildren,
  setText,
} from "./util.js";

/** Offered for new folders. Taken from TabMe's palette so old and new folders match. */
const FOLDER_COLORS = [
  "#FFB347", "#FADC43", "#A0F3A2", "#b2dfdb", "#95CFFF", "#D3A8FF", "#F7A8E3", "#FF8695",
];

/**
 * Starts the pane and renders it once.
 *
 * @param {HTMLElement} root the `#bookmarks-pane` element
 * @param {{ attempt: Function, notify: Function, searchAllSpaces: (on: boolean) => void }} page
 *   helpers from main.js
 * @returns {{ render: () => Promise<void>, setFilter: (filter: object) => Promise<void> }}
 *   call `render` whenever storage changes
 */
export function initBookmarksPane(root, { attempt, notify, searchAllSpaces }) {
  const spaceBar = root.querySelector(".space-bar");
  const newSpaceButton = root.querySelector("#new-space");
  const floatingBar = root.querySelector(".floating-bar");
  const newFolderButton = root.querySelector("#new-folder");
  const importButton = root.querySelector("#import-bookmarks");
  const body = root.querySelector(".pane-body");
  const grid = element("div", "folder-grid");
  const newFolderCard = button("new-folder-card", "+ New folder");
  const noFile = emptyState("No bookmarks here yet. Link the file your other browsers use, or start fresh with a new space.", {
    "Link file": () => attempt("Couldn't link that file", linkExistingFile),
    "New space": openSpaceForm,
  });
  const noSpaces = emptyState("No spaces yet. A space holds folders of bookmarks.", { "New space": openSpaceForm });
  const noFolders = emptyState("No folders in this space yet.", { "New folder": openFolderForm });
  const noMatchesHere = emptyState("No bookmarks in this space match.", {
    "Search all spaces": () => searchAllSpaces(true),
  });
  const noMatches = emptyState("No bookmarks match.", {});

  const spaceViews = new Map();
  const folderViews = new Map();
  const bookmarkViews = new Map();

  let data = emptyData(); // as last rendered
  let activeSpace; // likewise; undefined when there are no spaces
  let collapsed = new Set();
  let filter = { words: [], allSpaces: false };

  const render = () => attempt("Couldn't show bookmarks", async () => {
    const stored = await chrome.storage.local.get(["activeSpaceId", "collapsedGroupIds"]);
    data = await loadData();
    collapsed = new Set(stored.collapsedGroupIds);

    const spaces = listItems(data, "space");
    const previousSpace = activeSpace;
    activeSpace = spaces.find((space) => space.id === stored.activeSpaceId) ?? spaces[0];
    const filtering = filter.words.length > 0;
    const everywhere = filtering && filter.allSpaces;
    const shownSpaces = everywhere ? spaces : activeSpace ? [activeSpace] : [];
    const folders = shownSpaces.flatMap((space) =>
      listItems(data, "group", space.id).map((folder) => ({
        folder,
        spaceName: everywhere ? space.name : "",
        bookmarks: listItems(data, "bookmark", folder.id).filter((b) => matches(filter.words, b, folder.name)),
      })),
    );
    const shown = filtering ? folders.filter(({ bookmarks }) => bookmarks.length) : folders;

    dropStale(spaceViews, spaces);
    setChildren(spaceBar, spaces.map((space) => {
      const view = getOrCreate(spaceViews, space.id, createSpaceView);
      view.update(space);
      return view.el;
    }));

    dropStale(folderViews, data.groups);
    dropStale(bookmarkViews, data.bookmarks);
    const cards = shown.map(({ folder, spaceName, bookmarks }) => {
      const view = getOrCreate(folderViews, folder.id, createFolderView);
      view.update(folder, bookmarks, { filtering, spaceName });
      return view.el;
    });
    setChildren(grid, filtering ? cards : [...cards, newFolderCard]);

    let content = grid;
    if (!activeSpace) content = (await syncStatus()).state === "unlinked" ? noFile : noSpaces;
    else if (!folders.length) content = noFolders;
    else if (!shown.length) content = everywhere ? noMatches : noMatchesHere;
    setChildren(body, [content]);
    floatingBar.hidden = !activeSpace;
    if (activeSpace?.id !== previousSpace?.id) {
      body.scrollTop = 0;
      if (activeSpace) spaceViews.get(activeSpace.id).el.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  });

  const change = (failure, edit) => attempt(failure, () => mutate(edit));

  /* Spaces */

  function createSpaceView(id) {
    const el = element("div", "space-tab");
    el.dataset.id = id;
    const name = button("space-name");
    name.draggable = true;
    const menu = button("icon-button space-menu", "⋯", "Space options");
    el.append(name, menu);
    let space;

    name.addEventListener("click", () => {
      searchAllSpaces(false);
      attempt("Couldn't switch spaces", () => chrome.storage.local.set({ activeSpaceId: id }));
    });
    menu.addEventListener("click", () => {
      openPopover(menu, () => [
        renameItem(name, space.name, (value) =>
          change("Couldn't rename that space", (d, now) => updateItem(d, "space", id, { name: value }, now))),
        importItem(space),
        deleteItem("space", id),
      ]);
    });

    return {
      el,
      update(next) {
        space = next;
        setText(name, space.name);
        name.ariaCurrent = space.id === activeSpace.id ? "true" : null;
      },
    };
  }

  function openSpaceForm(anchor) {
    openForm(anchor, "Create space", [textField("name", "Space name")], ({ name }) =>
      attempt("Couldn't create that space", async () => {
        const id = crypto.randomUUID();
        await mutate((d, now) => addItem(d, "space", { id, name }, now));
        await chrome.storage.local.set({ activeSpaceId: id });
      }));
  }

  /* Folders */

  function createFolderView(id) {
    const el = element("section", "folder");
    el.dataset.id = id;
    const header = element("header", "folder-header");
    const heading = element("h2");
    const toggle = button("folder-toggle");
    const chevron = element("span", "folder-chevron");
    chevron.ariaHidden = "true";
    const name = element("span", "folder-name");
    const count = element("span", "folder-count");
    const spaceLabel = element("span", "folder-space");
    const menu = button("icon-button folder-menu", "⋯", "Folder options");
    const list = element("ul", "bookmark-list");
    const hint = element("p", "empty folder-hint", "Save a tab here with its + button.");
    toggle.append(name, count, spaceLabel, chevron);
    heading.append(toggle);
    header.append(heading, menu);
    el.append(header, list, hint);
    let folder;

    toggle.addEventListener("click", () => {
      const next = new Set(collapsed);
      if (!next.delete(id)) next.add(id);
      const existing = data.groups.map((g) => g.id).filter((g) => next.has(g));
      attempt("Couldn't collapse that folder", () =>
        chrome.storage.local.set({ collapsedGroupIds: existing }));
    });
    menu.addEventListener("click", () => {
      const colors = colorField(folder.color);
      colors.addEventListener("change", (event) => {
        const color = event.target.value || null;
        change("Couldn't recolor that folder", (d, now) => updateItem(d, "group", id, { color }, now));
      });
      openPopover(menu, () => [
        renameItem(toggle, folder.name, (value) =>
          change("Couldn't rename that folder", (d, now) => updateItem(d, "group", id, { name: value }, now))),
        colors,
        deleteItem("group", id),
      ]);
    });

    return {
      el,
      update(next, bookmarks, { filtering, spaceName }) {
        folder = next;
        const open = filtering || !collapsed.has(id);
        toggle.disabled = filtering; // matches are always shown, and not every folder is there to reorder
        toggle.draggable = !filtering;
        setText(spaceLabel, spaceName);
        el.classList.toggle("inbox", folder.name === INBOX && !folder.color);
        el.style.setProperty("--folder-color", folder.color ?? "");
        el.style.setProperty("--folder-ink", folder.color ? inkOn(folder.color) : "");
        setText(chevron, open ? "▾" : "▸");
        setText(name, folder.name);
        setText(count, String(bookmarks.length));
        name.title = folder.name;
        toggle.ariaExpanded = String(open);
        list.hidden = !open;
        hint.hidden = !open || bookmarks.length > 0;
        setChildren(list, bookmarks.map((bookmark) => {
          const view = getOrCreate(bookmarkViews, bookmark.id, createBookmarkView);
          view.update(bookmark);
          return view.el;
        }));
      },
    };
  }

  function openFolderForm(anchor) {
    const spaceId = activeSpace.id;
    const fields = [textField("name", "Folder name"), colorField(null)];
    openForm(anchor, "Create folder", fields, ({ name, color }) => {
      const folder = { id: crypto.randomUUID(), name, spaceId, color: color || null };
      change("Couldn't create that folder", (d, now) => addItem(d, "group", folder, now));
    });
  }

  /* Bookmarks */

  function createBookmarkView(id) {
    const el = element("li", "bookmark-row");
    el.dataset.id = id;
    const link = element("a", "bookmark-link");
    link.target = "_blank";
    link.rel = "noopener";
    const favicon = element("span", "favicon");
    favicon.ariaHidden = "true";
    const title = element("span", "bookmark-title");
    link.append(favicon, title);
    const actions = element("div", "bookmark-actions");
    const menu = button("icon-button", "⋯", "Edit or move");
    const remove = button("icon-button", "×", "Delete");
    actions.append(menu, remove);
    el.append(link, actions);
    let bookmark;

    // A page link can't lead to chrome:// or file:// addresses, but the tabs API can.
    link.addEventListener("click", (event) => {
      if (/^https?:/i.test(bookmark.url)) return;
      event.preventDefault();
      attempt("Couldn't open that bookmark", () => chrome.tabs.create({ url: bookmark.url }));
    });
    menu.addEventListener("click", () => openPopover(menu, () => [
      menuItem("Edit", openEditForm),
      menuItem("Move to another folder", openMovePicker),
    ]));

    function openEditForm() {
      const fields = [textField("title", "Title", bookmark.title), textField("url", "URL", bookmark.url, "url")];
      openForm(menu, "Save", fields, (changes) =>
        change("Couldn't edit that bookmark", (d, now) => updateItem(d, "bookmark", id, changes, now)));
    }

    function openMovePicker() {
      const moveTo = ({ id: groupId }) =>
        change("Couldn't move that bookmark", (d, now) => updateItem(d, "bookmark", id, { groupId }, now));
      attempt("Couldn't list folders", () => openFolderPicker(menu, moveTo, bookmark.groupId));
    }

    remove.addEventListener("click", () => {
      change("Couldn't delete that bookmark", (d, now) => removeItem(d, "bookmark", id, now));
    });

    return {
      el,
      update(next) {
        const urlChanged = next.url !== bookmark?.url;
        bookmark = next;
        setText(title, bookmark.title);
        link.title = `${bookmark.title}\n${bookmark.url}`;
        if (urlChanged) {
          link.href = bookmark.url;
          showFavicon(favicon, bookmark);
        }
      },
    };
  }

  /** Shows a letter, then swaps in the real icon if this browser has one cached. */
  async function showFavicon(slot, { url, title }) {
    slot.dataset.url = url;
    slot.replaceChildren(faviconLetter(url, title));
    const src = await cachedFavicon(url).catch(() => null); // no icon: the letter stays
    if (!src || slot.dataset.url !== url) return;
    const img = element("img");
    img.alt = "";
    img.src = src;
    slot.replaceChildren(img);
  }

  /* Menu items */

  function menuItem(label, onClick) {
    const item = button("menu-item", label);
    item.addEventListener("click", onClick);
    return item;
  }

  function renameItem(label, current, save) {
    return menuItem("Rename", () => {
      popover.hidePopover();
      editInline(label, current, save);
    });
  }

  /** The first click counts what there is to import; the second one imports it. */
  function importItem(space) {
    const item = button("menu-item", `Import ${browserName()} bookmarks`);
    let found;
    item.addEventListener("click", () => attempt("Couldn't import bookmarks", async () => {
      if (!found) {
        found = await readBrowserBookmarks();
        const count = selectNew(data, found).length;
        item.classList.add("confirm");
        setText(item, count ? `Import ${plural(count, "bookmark")} here?` : "Nothing new to import");
        item.disabled = !count;
        return;
      }
      popover.hidePopover();
      const folderName = `Imported — ${browserName()}`;
      const count = selectNew(data, found).length;
      await mutate((d, now) => addImported(d, found, space.id, folderName, now));
      const skipped = found.length - count;
      notify(`Imported ${plural(count, "bookmark")} to ${space.name} / ${folderName}${
        skipped ? ` (left out ${skipped} already saved or not a page)` : ""}`);
    }));
    return item;
  }

  /** Deletes on the first click if nothing is inside; otherwise asks for a second one. */
  function deleteItem(type, id) {
    const item = button("menu-item", "Delete");
    const folders = type === "space" ? listItems(data, "group", id) : data.groups.filter((g) => g.id === id);
    const bookmarks = folders.reduce((n, f) => n + listItems(data, "bookmark", f.id).length, 0);
    const contents = [
      type === "space" && folders.length && plural(folders.length, "folder"),
      bookmarks && plural(bookmarks, "bookmark"),
    ].filter(Boolean);
    let confirmed = contents.length === 0;

    item.addEventListener("click", () => {
      if (!confirmed) {
        confirmed = true;
        item.classList.add("confirm");
        setText(item, `Delete with ${contents.join(" and ")}?`);
        return;
      }
      popover.hidePopover();
      change("Couldn't delete that", (d, now) => removeItem(d, type, id, now));
    });
    return item;
  }

  newSpaceButton.addEventListener("click", () => openSpaceForm(newSpaceButton));
  for (const opener of [newFolderButton, newFolderCard]) {
    opener.addEventListener("click", () => openFolderForm(opener));
  }
  importButton.addEventListener("click", () => {
    const item = importItem(activeSpace);
    openPopover(importButton, () => [item]);
    item.click(); // straight to how many there are; the next click imports them
  });

  // The bar has no scrollbar, and a plain mouse wheel only scrolls up and down.
  spaceBar.addEventListener("wheel", (event) => {
    if (!event.deltaX && !event.ctrlKey) spaceBar.scrollLeft += event.deltaY;
  }, { passive: true });

  initReorder(root, (type, id, place) =>
    change("Couldn't move that", (d, now) => moveItem(d, type, id, place, now)));

  render();
  return {
    render,
    setFilter(next) {
      filter = next;
      return render();
    },
  };
}

/* Popover: one shared element, anchored to whichever button opened it */

const popover = document.querySelector("#popover");
let openedBy = null;
let dismissedBy = null;

// Clicking the button of an open popover dismisses it first and then reaches the button,
// which must not open it straight back up.
popover.addEventListener("beforetoggle", (event) => {
  if (event.newState !== "closed") return;
  dismissedBy = openedBy;
  setTimeout(() => {
    dismissedBy = null;
  });
});

function openPopover(anchor, buildContent) {
  if (dismissedBy === anchor) return;
  popover.hidePopover();
  popover.replaceChildren(...buildContent());
  openedBy = anchor;
  popover.showPopover({ source: anchor });
}

/**
 * Asks for a folder: spaces on the left, the chosen space's folders on the right.
 *
 * @param {HTMLElement} anchor the button that asked
 * @param {(folder: object, space: object) => void} onPick
 * @param {string} [currentFolderId] shown but not selectable
 */
export async function openFolderPicker(anchor, onPick, currentFolderId) {
  if (dismissedBy === anchor) return;
  const { activeSpaceId } = await chrome.storage.local.get("activeSpaceId");
  const data = await loadData();
  const spaces = listItems(data, "space");
  if (!spaces.length) {
    openPopover(anchor, () => [element("p", "empty", "No folders yet. Create a space and a folder first.")]);
    return;
  }

  const spaceList = element("div", "picker-column");
  const folderList = element("div", "picker-column");
  const showSpace = (space) => {
    for (const item of spaceList.children) item.ariaCurrent = item.dataset.id === space.id ? "true" : null;
    const folders = listItems(data, "group", space.id).map((folder) => {
      const item = button("menu-item picker-folder", folder.name);
      item.style.setProperty("--folder-color", folder.color ?? "");
      item.disabled = folder.id === currentFolderId;
      item.addEventListener("click", () => {
        popover.hidePopover();
        onPick(folder, space);
      });
      return item;
    });
    folderList.replaceChildren(...(folders.length ? folders : [element("p", "empty", "No folders here.")]));
  };
  spaceList.append(...spaces.map((space) => {
    const item = button("menu-item", space.name);
    item.dataset.id = space.id;
    item.addEventListener("click", () => showSpace(space));
    return item;
  }));
  showSpace(spaces.find((space) => space.id === activeSpaceId) ?? spaces[0]);

  const picker = element("div", "picker");
  picker.append(spaceList, folderList);
  openPopover(anchor, () => [picker]);
}

/** Opens a small form; `onSubmit` gets its trimmed values by field name. */
function openForm(anchor, submitLabel, fields, onSubmit) {
  const form = element("form", "popover-form");
  const submit = element("button", "submit-button", submitLabel);
  form.append(...fields, submit);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const values = [...new FormData(form)].map(([name, value]) => [name, value.trim()]);
    popover.hidePopover();
    onSubmit(Object.fromEntries(values));
  });
  openPopover(anchor, () => [form]);
  form.querySelector("input").select();
}

function textField(name, labelText, value = "", type = "text") {
  const label = element("label", "field");
  const input = element("input", "text-input");
  input.name = name;
  input.type = type;
  input.value = value;
  input.required = true;
  if (type === "text") input.pattern = ".*\\S.*"; // not just spaces
  input.autocomplete = "off";
  label.append(labelText, input);
  return label;
}

/** Preset swatches plus "no color". A folder's own color is offered even if not a preset. */
function colorField(current) {
  const set = element("fieldset", "swatches");
  const presets = !current || FOLDER_COLORS.includes(current) ? FOLDER_COLORS : [current, ...FOLDER_COLORS];
  set.ariaLabel = "Color";
  set.append(...["", ...presets].map((color) => {
    const input = element("input", "swatch");
    input.type = "radio";
    input.name = "color";
    input.value = color;
    input.checked = color === (current ?? "");
    input.ariaLabel = color || "No color";
    input.title = color || "No color";
    input.style.setProperty("--folder-color", color);
    return input;
  }));
  return set;
}

/** Swaps `label` for a text field until Enter or leaving it (saves) or Escape (cancels). */
function editInline(label, value, save) {
  const input = element("input", "text-input inline-input");
  input.value = value;
  input.ariaLabel = "Name";
  label.hidden = true;
  label.after(input);
  input.select();

  let finished = false;
  const finish = (keep) => {
    if (finished) return; // removing the field also fires blur
    finished = true;
    input.remove();
    label.hidden = false;
    const next = input.value.trim();
    if (keep && next && next !== value) save(next);
  };
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") finish(true);
    if (event.key === "Escape") finish(false);
  });
  input.addEventListener("blur", () => finish(true));
}

/** A message with buttons under it. `actions` maps each label to what it does. */
function emptyState(message, actions) {
  const el = element("div", "empty-state");
  el.append(element("p", "empty", message));
  for (const [label, onAction] of Object.entries(actions)) {
    const action = button("text-button", label);
    action.addEventListener("click", () => onAction(action));
    el.append(action);
  }
  return el;
}
