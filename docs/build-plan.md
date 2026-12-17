# TabHome — Build Plan

Personal new-tab dashboard for Chrome, Edge, and Brave. Left pane: live tab manager for
the current browser. Right pane: bookmarks organized TabMe-style — spaces as top-level
tabs, color-coded folders inside — persisted to a JSON file in a local OneDrive-synced
folder so all three browsers (and any future machine) share one library without any
cloud code.

Companion to `CLAUDE.md`, which holds the invariants. This document holds the detail:
data model, merge algorithm, module layout, phases, and acceptance criteria. Implement
phases in order. Each phase ends with a working, loadable extension.

A real dataset exists from day one: `tools/convert-tabme.mjs` converts a TabMe backup
export into this schema, and Scott's converted file (7 spaces, 31 folders, 288
bookmarks) is the seed for Phase 3. Build and test against that shape and volume, not
toy data — the Practice space alone has 9 folders and ~96 bookmarks, so layout and
render performance must hold at that density.

---

## 1. Repository layout

```
tabhome/
├── manifest.json
├── worker.js               # toolbar button + right-click item (Phase 5)
├── CLAUDE.md
├── docs/
│   └── build-plan.md
├── tools/
│   ├── convert-tabme.mjs   # TabMe export → TabHome JSON (exists; do not rewrite)
│   └── icon.svg, icon-16.svg   # the drawings icons/ was made from
├── icons/                  # 16 / 32 / 48 / 128 px
└── newtab/
    ├── index.html          # two-pane shell + status bar
    ├── newtab.css
    ├── main.js             # boot: wire panes, storage listener, sync triggers
    ├── tabs-pane.js        # left pane: chrome.tabs UI + events
    ├── recently-closed.js  # recently closed tabs, at the end of the left pane
    ├── bookmarks-pane.js   # right pane: space tabs + folders + bookmarks UI
    ├── reorder.js          # drag and drop inside the bookmarks pane
    ├── settings.js         # settings panel: view, linked file
    ├── keyboard.js         # filter box keys, arrows, Enter, x
    ├── browser-import.js   # one-time import of the browser's own bookmarks
    ├── saved-pages.js      # waiting list for pages saved from outside TabHome
    ├── schema.js           # data model, normalization, merge (pure functions)
    ├── sync.js             # orchestration: load/focus/mutation → read-merge-write
    ├── file-store.js       # File System Access: pick, persist handle, read, write
    ├── idb.js              # ~30-line IndexedDB helper for the file handle
    └── util.js             # debounce, formatting, favicon URL, uuid
```

The seed data file (`tabhome-bookmarks.json`) lives in OneDrive, not in this repo —
do not commit it.

`schema.js` must stay pure (no DOM, no chrome.*, no I/O) so its logic is trivially
testable by inspection and reusable by `tools/` scripts.

## 2. Manifest

```json
{
  "manifest_version": 3,
  "name": "TabHome",
  "version": "0.1.0",
  "description": "Two-pane new tab: live tab manager + OneDrive-synced bookmarks.",
  "permissions": ["tabs", "storage", "favicon", "bookmarks", "contextMenus", "sessions"],
  "action": { "default_title": "Save to TabHome" },
  "background": { "service_worker": "worker.js", "type": "module" },
  "chrome_url_overrides": { "newtab": "newtab/index.html" },
  "icons": {
    "16": "icons/icon16.png",
    "32": "icons/icon32.png",
    "48": "icons/icon48.png",
    "128": "icons/icon128.png"
  }
}
```

No `host_permissions` and no content scripts. `bookmarks` came with Phase 4; `action`,
`contextMenus` and the service worker with Phase 5; `sessions` with Phase 6.

## 3. Data model

Three levels, mirroring the TabMe organization: **spaces** (top-level tabs) contain
**groups** (color-coded folders) contain **bookmarks**. The same shape lives in the
OneDrive file and in `chrome.storage.local` under the key `data`. Version every file
so future migrations are possible.

```json
{
  "version": 1,
  "updatedAt": "2026-12-15T18:00:00.000Z",
  "spaces": [
    { "id": "uuid", "name": "Practice", "order": 0, "createdAt": "…", "updatedAt": "…" }
  ],
  "groups": [
    {
      "id": "uuid",
      "name": "Compliance Attorneys",
      "spaceId": "uuid",
      "color": "#FFB347",
      "order": 0,
      "createdAt": "…",
      "updatedAt": "…"
    }
  ],
  "bookmarks": [
    {
      "id": "uuid",
      "url": "https://example.com/page",
      "title": "Example page",
      "groupId": "uuid",
      "order": 0,
      "createdAt": "…",
      "updatedAt": "…"
    }
  ],
  "tombstones": [
    { "id": "uuid", "type": "bookmark", "deletedAt": "…" }
  ]
}
```

`color` is a hex string or null (the TabMe export's folder colors carry over; new
folders may pick from a small preset swatch). Tombstone `type` is `"space"`,
`"group"`, or `"bookmark"`. Deleting a space or group tombstones it **and** every
descendant, each with its own tombstone, in the same mutation — orphan records must
never be left for the merge to resurrect.

Additional `chrome.storage.local` keys (runtime only, never written to the file):
`fileLinked` (bool), `lastSyncAt`, `lastWriteAt`, `lastError` (string or null),
`activeSpaceId` (per-browser UI state — deliberately not synced, so Edge can sit on
Practice while Brave sits on Personal), `collapsedGroupIds` (array; per-browser UI state
like `activeSpaceId`), `savedPages` (array of `{ url, title }` waiting to be filed;
see Phase 5).

### URL normalization (`schema.normalizeUrl`)

Used for duplicate detection only — never rewrite a stored or opened URL.
Lowercase the scheme and host, drop a `www.` prefix, strip the fragment, strip a
trailing slash when the path is longer than `/`, keep the query string. Two tabs or
two bookmarks whose normalized URLs match are "duplicates."

### Merge (`schema.merge(a, b) → merged`)

Pure, symmetric, deterministic, applied uniformly to `spaces`, `groups`, and
`bookmarks`:

1. Union each collection by `id`. When an id exists in both inputs, keep the copy
   with the newer `updatedAt` (tie → keep `a`'s).
2. Union `tombstones` by `id` (newer `deletedAt` wins).
3. Apply tombstones: remove any item whose id appears in a tombstone with
   `deletedAt >= that item's updatedAt`. An item edited *after* its deletion
   elsewhere survives — an edit is a resurrection, which is the least surprising
   behavior. After applying, drop any group whose space no longer exists and any
   bookmark whose group no longer exists (belt-and-suspenders against orphans).
4. Purge tombstones older than 30 days.
5. Set `updatedAt` to now; renumber `order` within each parent to close gaps.

Every delete in the UI must create the corresponding tombstones in the same mutation.

### Reordering

A drag changes only the dragged item: it gets an `order` halfway between its new
neighbours (say 1.5) and a new `updatedAt`. Renumbering the neighbours too would either
be undone by the merge (their `updatedAt` is unchanged, so the file's copy wins the tie)
or, if they were restamped, override edits and deletions made in another browser.

Step 5's renumbering therefore happens only on the way into the file. Storage is kept
with `schema.combine`, which is `merge` without it, until the file holds the move.

## 4. Sync orchestration (`sync.js`)

The file on disk is only touched through two operations:

- **`pull()`** — read file → `merge(fileData, storageData)` → write result to
  `chrome.storage.local`. If the merge differs from what the file held, follow with a
  `push()` so the file catches up.
- **`push()`** — read file *again* → `merge(fileData, storageData)` → write merged JSON
  to the file (single `createWritable()` → `write` → `close`) → update
  `lastWriteAt`. The re-read immediately before writing is the whole defense against
  one browser clobbering another; never skip it. Storage then takes over what was
  written, so that positions in storage and in the file mean the same thing.

Triggers: `pull()` on page load and on `window` `focus` (debounced ~2 s so alt-tabbing
between browsers picks up the other browser's saves; also on `visibilitychange` and
`chrome.windows.onFocusChanged`, because `focus` doesn't fire when the cursor is in the
address bar, where a new tab puts it); `push()` debounced ~1.5 s after
any local mutation. Serialize operations with a simple promise chain / mutex so a
focus-pull and a mutation-push cannot interleave. All failures land in `lastError`
and render in the status bar; the UI keeps working from storage regardless — the file
being briefly unavailable (OneDrive placeholder hydration, permission lapse) must
never block the page.

If no file is linked, everything works storage-only and the status bar shows
"Not linked to a file — bookmarks live in this browser only. [Link file]".

## 5. File access (`file-store.js` + `idb.js`)

- Link flow: a button (user activation) calls `showOpenFilePicker` (the seed file
  already exists in OneDrive) or `showSaveFilePicker` (fresh start, suggested name
  `tabhome-bookmarks.json`). Store the returned handle in IndexedDB (db `tabhome`,
  store `handles`, key `bookmarksFile`).
- On boot: load the handle, `queryPermission({ mode: "readwrite" })`. If not
  `"granted"`, do **not** call `requestPermission` from boot code (it needs user
  activation) — render a **Reconnect file** button in the status bar that calls it.
  Chrome ≥ 122's persistent-permission prompt means this usually becomes a one-time
  event per browser, not a per-session nag.
- Feature-detect `window.showOpenFilePicker`. When absent (Brave with the flag unset),
  the status bar explains: "File access is disabled in this browser — enable
  brave://flags/#file-system-access-api and restart."
- Reads/writes of the JSON file wrap in try/catch. An empty file parses to the empty
  schema. A corrupt file, or one that isn't TabHome data, is reported and left exactly
  as it is: nothing is merged from it or written to it, and its raw text goes in
  `lastError` for inspection. The status bar then offers to link another file or create
  a new one.

## 6. UI

A sidebar of open tabs on the left, bookmarks on the right, and a slim status bar under
both. CSS grid: the sidebar is 320 px wide (240 px in windows under 760 px), bookmarks
take the rest. Each side scrolls on its own; the page never does.

**Sidebar — search.** A rounded search box on top filters both sides as you type: tabs,
recently closed tabs, and the bookmarks of every space. Folders with a match then carry the
name of their space. Choosing a space clears the search and shows that space.

**Sidebar — open tabs.** Under "Open tabs", tabs are grouped by window: "Window 1" in
bold, a "this window" label on the one the page is in, and the number of tabs ("3 of 14
tabs" while filtering). Each row has the favicon, title and hostname, the last small and
muted; it is what tells tabs with the same title apart. On hover, or with the keyboard in
the row, save (＋, opens the space → folder popover) and close (×) take the hostname's
place. A click activates the tab (`chrome.tabs.update` +
`chrome.windows.update({focused:true})`). The active tab of each window has a blue tint
and a 3 px blue left edge.

Rows whose normalized URL appears more than once get a `×2` pill. "Close duplicates" in
the header shows how many tabs it would close and keeps the oldest of each set, where a
set is tabs whose *full* URLs match exactly, `#` part included (Gmail and similar sites
keep the open view there, so a pill alone is not grounds for closing a tab). The pane
re-renders from `chrome.tabs` events with a ~100 ms debounce.

**Sidebar — recently closed.** At the end of the same list, collapsible: the last 10
closed tabs, newest first, each with favicon, title and how long ago ("now", "2m", "1h",
"3d"). A click reopens the tab where it was, with its history (`chrome.sessions.restore`).
A closed window is listed as its tabs. A search looks through everything the browser still
remembers, shows matches even when the list is collapsed, and hides the section when there
are none. Nothing about closed tabs is stored, apart from whether the list is collapsed
(`recentlyClosedCollapsed`, per browser).

**Bookmarks.**
- **Space bar.** The spaces across the top, the active one in blue with a 2 px underline.
  Names that don't fit scroll sideways, also with a plain mouse wheel, and fade out on the
  right. `+` and the settings gear stay at the right end. The active space persists per
  browser in `activeSpaceId`. Its ⋯ menu has rename, import and delete; spaces reorder by
  dragging.
- **Folders** are cards in a responsive grid (`repeat(auto-fill, minmax(280px, 1fr))`).
  Each has a header bar filled with the folder's own color, the same in both themes, with
  title and count. The title is dark (`#1f2328`), or white where that stands out more;
  `inkOn` in `util.js` works it out. A folder with no color gets a neutral gray bar, and
  the Inbox, unless it was given a color, a dashed outline. The collapse arrow and the ⋯
  menu (rename, color, delete) show on hover; a collapsed folder always shows its arrow, or
  it would look like an empty one. Folders reorder by dragging the header.
- **Bookmark rows** are favicon + title and open in a new tab. On hover: ⋯ (edit, move to
  another folder) and × (delete, at once). Long titles end in an ellipsis; nothing wraps.
  The Practice space (9 folders, ~96 bookmarks) is the density benchmark.
- **New folder** is a dashed card at the end of the grid and a button in a small floating
  bar at the bottom center, next to **Import**. The bar hides during a drag, and rows
  scrolled into view stay clear of it.
- **Empty states** are centered, with a button for the next step: no file linked → link it
  or start a space; no spaces; no folders in this space. A search that finds nothing says
  so. An empty folder says "Save a tab here with its + button."

**Status bar.** One quiet line, where sync is visible at all times: linked filename, last sync
time and browser, e.g. `tabhome-bookmarks.json · synced 18:42 · Brave`, or the reconnect /
link / flag messages from §4–5 with their buttons. A dot goes with the text: green for
synced, amber for something to do (not linked, disconnected, file access off), red for an
error. A message that covers the sync text for a few seconds brings its own dot: red if
something failed, otherwise none. The whole text is also the tooltip. The browser is
detected with `navigator.brave`, then `Edg/` in the user agent, else Chrome.

**Settings.** A gear at the right end of the space bar opens a small panel under it. Changes
apply at once; there is no Save button. A second click, a click elsewhere or Escape closes
it. Everything in it is per browser and kept in `chrome.storage.local`, never in the
bookmarks file.
- **View:** Roomy (the default) or Compact. Kept as `compact`, sets a class on `<body>`, and
  is read before the panes are drawn so the page doesn't jump.
- **Linked file:** the status bar's text about the file, with **Change file** (Link file when
  there is none) and **Reconnect file**, which asks for permission again if needed and syncs.
  Both are there at any time, not only when something is wrong. Changing the file merges this
  browser's bookmarks into the one picked, by the rules of §4, and leaves the old file as it
  is. The browser gives a page the file's name but not its folder, so only the name shows.
  With file access off, the text says which flag to turn on and there are no buttons.

A new setting is one more `<fieldset class="setting">` in `index.html` and its code in
`settings.js`.

**Keyboard.** `/` goes to the search box. Enter opens the first match: an open tab, or else
a bookmark, or else a recently closed tab; Down moves to it; Escape clears the search.
Arrow keys move between rows the way they look on screen, across both sides and into the
recently closed list. `x` closes the focused tab and stays among the open ones. Opening the
settings puts the focus on the chosen view; Tab moves through the rest, and Escape goes back
to the gear.

### Design direction

This page opens dozens of times a day in three browsers: light, airy and quick to scan.
White ground, a very light gray sidebar, hairlines instead of boxes, and shadows only on
what floats (popovers and the floating bar). One blue does all the interactive work. The
folder colors are the only other color, and they are used boldly, as solid header bars,
because they are how folders are found. The dark theme follows the computer's setting and
has the same structure; its folder bars keep their color, so the cards read as the same
objects at night.

Type is the system UI font throughout (Segoe UI on Windows). No fonts, images or anything
else come from the network. There are no animations, so nothing has to be switched off for
`prefers-reduced-motion`; keep it that way or respect the setting. Keyboard focus is
always visible. All text meets WCAG AA (4.5 : 1) in both themes and in every hover and menu
state, which `tests/contrast.mjs` measures.

The values are the variables at the top of `newtab.css`; nothing below them should need a
color of its own.

| | Light | Dark | Used for |
|---|---|---|---|
| `--bg` | `#ffffff` | `#1c1e23` | main area |
| `--bg-side` | `#f6f7f9` | `#16181c` | sidebar, status bar |
| `--bg-raised` | `#ffffff` | `#24272e` | popovers, floating bar, search box |
| `--bg-hover` | `#e8ecf2` | `#2d313a` | hovered rows and buttons |
| `--bg-selected` | `#e3ebfd` | `#26355a` | active tab, pills |
| `--text` | `#1f2328` | `#e4e6ea` | |
| `--muted` | `#62676f` | `#a0a5ae` | hostnames, counts, hints |
| `--hairline` | `#e5e7eb` | `#343943` | separators, borders |
| `--accent` | `#2f6fed` | `#7aa5ff` | lines, focus rings |
| `--accent-text` | `#2563d9` | `#7aa5ff` | blue text and icons; `#2f6fed` is too faint for text on gray |
| `--folder-neutral` | `#eceef2` | `#30343c` | header of a folder with no color |
| `--ok`, `--attention`, `--error` | `#1f8a56`, `#b97a00`, `#d13b3b` | `#4cc38a`, `#e5a83b`, `#f07070` | status dot |

| | Roomy | Compact |
|---|---|---|
| Tab and bookmark rows (`--row`) | 32 px | 28 px |
| Row text (`--font-size`) | 14 px | 13 px |
| Space names, folder titles (`--title-size`) | 16 px | 14 px |
| Folder header bar (`--folder-bar`) | 36 px | 30 px |
| Space between folders (`--gap`) | 36 px | 28 px |

The toolbar button's badge uses the same blue for saved and red for failed. The icon is a
blue house with a list of tabs inside, on a pale blue tile; the drawings are
`tools/icon.svg` and, for 16 px, `tools/icon-16.svg`.

---

## 7. Phases

### Phase 0 — Scaffold and load

Manifest, folder layout, placeholder icons, static two-pane shell with status bar,
empty modules with JSDoc headers stating each module's contract.

Accept when: extension loads unpacked in Chrome, Edge, and Brave with zero console
errors; opening a new tab shows the shell in all three; Edge's "keep this change?"
prompt acknowledged; Brave FS-flag enabled (needed by Phase 3, set it now).

### Phase 1 — Tab manager

`tabs-pane.js` complete per §6: grouped listing, activate, close, live event
re-render, favicons with letter-glyph fallback, duplicate badges, close-duplicates.

Accept when: list matches reality across ≥2 windows and ~30 tabs; clicking a row in
window B focuses that window and tab; closing/opening tabs elsewhere updates the pane
within ~200 ms; duplicate badge appears/disappears correctly; close-duplicates keeps
exactly one of each set; no favicon-related network requests in DevTools.

### Phase 2 — Bookmarks core (storage-only)

`schema.js` (model, normalizeUrl, merge, tombstones — pure), storage adapter,
`bookmarks-pane.js` per §6 (space tabs, folder grid, colors), save-from-tab-row
popover, `chrome.storage.onChanged` re-render. For realistic testing before the file
layer exists, add a temporary dev affordance (a console helper is fine) that loads
the converted seed JSON straight into `chrome.storage.local`.

Accept when: seed data loaded via the dev helper renders all 7 spaces with correct
folder order, colors, and bookmark order matching TabMe; the Practice space renders
densely without jank; create space, create folder, save three tabs into it, rename,
delete a folder (its tombstones plus its bookmarks' tombstones visible in stored
JSON via DevTools); reload page and state persists; `schema.merge` handling verified
against at least: disjoint sets, same-id conflict (newer wins), delete-vs-later-edit
(edit wins), space deletion cascading to groups and bookmarks, tombstone purge.

### Phase 3 — OneDrive file sync

`file-store.js`, `idb.js`, `sync.js` per §4–5, status bar goes live. Before linking,
place the converted seed file in the OneDrive folder (e.g.
`OneDrive\Apps\TabHome\tabhome-bookmarks.json`).

Carried over from Phase 2:
- `schema.merge` sorts `tombstones` by id, so the result does not depend on which copy
  came first.
- The "did the merge change anything?" check in `pull()` ignores the top-level
  `updatedAt`, which every merge sets to now; otherwise each pull would trigger a push.
- Remove the `tabhomeDev.loadSeed` helper from `main.js` once the real file is linked.

Accept when: linking the seed file in Chrome shows all 288 bookmarks; open Edge and
link the same file → identical library; add a bookmark in Edge, alt-tab to an open
Chrome new-tab page → it appears after the focus pull; delete in Brave → it disappears
in the other two and does not resurrect; while Chrome's page has been open (stale) and
Edge has saved, a save from Chrome preserves Edge's addition (read-merge-write proof);
kill permission (revoke via site settings) → Reconnect button appears and works; file
absent/corrupt → page still functions, status bar reports it.

### Phase 4 — Polish

Unified filter box (filters tabs and the active space as you type, `/` to focus, a
toggle or prefix to search all spaces), drag-to-reorder bookmarks, folders, and space
tabs, keyboard navigation (arrows + Enter to activate, `x` to close a tab), optional
one-time import from the browser's native bookmarks (adds `"bookmarks"` permission;
imports into an "Imported — <browser>" folder in a space of the user's choosing; runs
only on explicit click), light theme pass, empty states per §6.

Accept when: every Phase 1–3 criterion still passes (regression walk), filter and
keyboard flows work without mouse, import round-trips into the synced file.

### Phase 5 — Optional: save from anywhere

`action` toolbar button + context-menu item ("Save to TabHome") backed by a minimal
service worker that only writes the new bookmark into `chrome.storage.local` (never
touches the file — the next open new-tab page pushes it). Ephemeral-worker rules
apply: no module-level state, everything read from storage per event.

The worker doesn't write into `data` either. Its copy can be days old, and a bookmark
added to a folder that another browser has since deleted would be dropped by the merge.
It appends to `savedPages`; the next new-tab page pulls the file first, then files the
pages in the folder called "Inbox" (first one found in any space, else a new one in the
active space). On a link, the right-click item saves the link.

Accept when: with no new-tab page open, toolbar-saving a page then opening a new tab
shows the bookmark and it reaches the file.

### Phase 6 — Page design refresh

Done 2026-12-17. §6 describes the result, and wins where this section differs: some
values below were adjusted while building. What follows is the plan it was built from.

Move the page from the dense, dark "instrument panel" look to a light, airy one:
a sidebar of open tabs on the left, bookmark folders as cards with bold colored
header bars on the right, larger type, more space. Scott picked this direction on
2026-12-16 from a screenshot of a Tabme-style layout. Take the general direction
(light, roomy, colored card headers, sidebar) and draw TabHome's own version: no
copied branding, icons, layout details or wording from Tabme or any other product.
A clickable mockup of the proposal exists as a private artifact
(claude.ai/artifact/TSCZ4fzs2oGpWnh3mgeTay); it has switches for the open choices
below.

Scope is the look, plus one new feature (Recently closed, step 6). No change to the
data model, sync, file access or merge rules, and no change to what any existing
control does. When this phase is done, rewrite §6 (UI and Design direction) to
describe the new look so it stays the single source for it.

Phase 6 comes before Phase 7 because the store listing needs final screenshots and a
real icon, and both should show the refreshed page.

**What changes**

| Area | Today | After |
|---|---|---|
| Ground | warm graphite (dark) / beige paper (light) | white main area, very light gray sidebar (`#f6f7f9`), hairlines `#e5e7eb` |
| Accent | amber | one blue (`#2f6fed` light, `#7aa5ff` dark) for the active space, selection, focus ring, badges |
| Type | 13 px system UI + monospace for hosts, counts, status | system UI only (Segoe UI on Windows), 14 px rows, 16 px space names and folder titles, 17 px "Open tabs" heading; no monospace |
| Layout | filter bar on top, fixed ~40 / 60 panes | no top bar; left sidebar fixed at 320 px (240 px under 760 px wide); bookmarks fill the rest |
| Search | full-width bar above both panes | rounded search box at the top of the sidebar, same behavior: `/` focuses it, filters both sides |
| Tab rows | 30 px, host right-aligned in mono | 32 px, rounded hover background, host in small muted sans (see choices), × close and ＋ save shown on hover in place of the host |
| Active tab | light highlight | blue tint plus a 3 px blue left edge |
| Window groups | "Window 1 · 11 tabs" in mono | "Window 1" bold, a small "this window" pill on the current window, "11 tabs" muted |
| Duplicates | "×2" text, "Close duplicates" text link | "×2" as a small blue pill; "Close duplicates" in the sidebar header with a count pill of how many would close |
| Space tabs | small text row | 16 px, active one blue with a 2 px underline; scrolls sideways when they don't fit, with a fade at the right edge; `+` and the "All spaces" checkbox at the right end |
| Folders | thin colored left rule, tinted title | card with a 36 px header bar filled with the folder's own color, dark text, count, rounded 8 px corners; collapse and ⋯ menu appear on header hover |
| Folders with no color | rule in muted gray | header bar in neutral light gray |
| Bookmark rows | 28 px | 32 px, rounded hover background; ⋯ (edit / move) and × (delete) on hover |
| Inbox | plain section | card with a dashed outline header and the existing hint |
| New folder | text button in the header | dashed "＋ New folder" card at the end of the grid, plus a small floating bar at the bottom center with New folder and Import |
| Status bar | mono, beige | same content and buttons, 12 px sans, light gray, small green / amber / red dot for synced / needs attention / error |

Folder header text stays `#1f2328` on every folder color: every color in the real
library is a light pastel, and even the darkest, `#F55666`, gives 4.8 : 1 with that
ink, which passes WCAG AA. A folder color added later that falls below 4.5 : 1 gets
white text instead (compute it; no per-folder setting). In dark theme the bars keep their color, so the cards read
as the same objects at night; only the page around them goes dark.

**What must keep working exactly as now**

- Duplicate badges (normalized URL) and Close duplicates (only exact full-URL
  matches, `#` part included, keeps the oldest).
- The status bar and every message and button in it: Reconnect file, Link file, New
  file, the Brave flag pointer.
- The filter: `/`, Enter opens the first match, Down moves into the list, Escape
  clears; "All spaces" widens it.
- Keyboard: arrow keys across both panes, `x` closes the focused tab, focus always
  visible.
- Inbox, Save to TabHome (toolbar and right-click), the save popover, import,
  drag to reorder spaces, folders and bookmarks, inline rename, delete with
  tombstones, collapse.
- Favicons from `_favicon/` with the letter fallback; no fonts, images or anything
  else from the network (invariant 6).
- The Practice space (9 folders, ~96 bookmarks) still shows every title on one line.
  At roomier rows it will need more scrolling; that is accepted, and the Compact
  setting (below) brings back today's density.

**New: Recently closed**

A collapsible "Recently closed" list at the bottom of the sidebar: the last 10
closed tabs, newest first, each with its favicon, title and how long ago ("2m",
"1h"). Click reopens it in place. It hides while the filter has text unless a
closed tab matches.

Build it with `chrome.sessions.getRecentlyClosed` and `chrome.sessions.restore`, and
re-render on `chrome.sessions.onChanged`. This needs the `sessions` permission in
`manifest.json`. The cost: together with `tabs`, Chrome's install warning becomes
broader (it mentions browsing history on all your signed-in devices). That doesn't
matter for unpacked copies, but it does for the Phase 7 store listing, and adding a
permission after publishing disables the extension for existing users until they
accept, so decide before Phase 7. The `sessions` justification for the store:
"Shows and reopens recently closed tabs in the sidebar." Restoring this way brings
back the tab's back/forward history, which a do-it-yourself list could not.

Not in this phase: notes (Tabme has them; TabHome's data model has no note type, so
that would be its own phase with a schema change), sharing, and a second search box.

**Work in this order** (one commit each, page checked by hand after each)

1. **Tokens.** Replace the color, font and spacing variables at the top of
   `newtab.css` with the new set (light first, then the dark block). Add
   `--row` and `--gap` so Compact can change them in one place. Drop the monospace
   stack. Nothing else changes yet; the page should already look lighter.
2. **Layout.** Move the search box into the sidebar header in `index.html`, switch
   the body grid to `320px minmax(0, 1fr)` with the status bar spanning both, and
   restyle the sidebar header (Open tabs + Close duplicates with count pill).
3. **Tab rows.** Window group headers, row height, hover and active states, hover
   buttons replacing the host, the ×2 pill. Markup changes only in `tabs-pane.js`.
4. **Space bar and folder cards.** Space tab sizes and overflow scrolling; colored
   header bars, neutral and Inbox variants, hover-only header controls; bookmark
   row hover and buttons; the New folder card and the floating bar. Markup changes
   only in `bookmarks-pane.js`.
5. **Status bar and states.** Restyle the footer and its dot; check every empty and
   error state (no file linked, permission lost, Brave without the flag, empty
   space, empty folder, filter with no matches).
6. **Recently closed.** Add `sessions` to the manifest and a small module
   (`recently-closed.js`, data in, DOM out, like the other pane code) used by the
   tabs pane; include its rows in the keyboard row set.
7. **Compact setting.** A Roomy / Compact text button at the right end of the
   status bar (there is no settings menu, and this doesn't justify one), stored per
   browser in `chrome.storage.local` like `activeSpaceId`, that sets a
   class on `<body>` (rows 28 px, 13 px type, tighter gaps). Skip this step if
   Scott chose Roomy only.
8. **Dark theme.** Tune the dark block so it follows the same structure (see
   choices). Check contrast in both themes.
9. **Icon.** Replace the placeholder icons with a real mark at 16, 32, 48 and 128 px
   that fits the new look (light ground, blue accent). The 128 px file is also the
   store icon: 96 × 96 artwork centred with 16 px of transparent padding, legible on
   both light and dark backgrounds.
10. **Tests and §6.** Update `tests/` expectations only where the agreed design
    changed them (class names, row heights, the moved search box), add a test for
    Recently closed, run `node tests/run.mjs`, then rewrite §6.

**Choices** (Scott, 2026-12-17)

- Folder header style: solid color bar, over a soft gradient or the old thin line.
- Web addresses in the tab list: shown small and muted, over only on hover or hidden.
- Density: Roomy by default with a Compact setting.
- Dark theme: kept, following the computer's setting, with the new structure.
- Recently closed: added, with the `sessions` permission.
- Blue for text: `#2563d9`, because `#2f6fed` is too faint for small text on gray.
- Icon: a house with a list of tabs inside, picked from three drawn options.
- After step 10: the "All spaces" checkbox is gone and search always covers every space. A
  settings panel takes its place and holds the Roomy / Compact choice (moved out of the
  status bar) and the linked file.

Accept when: Scott has signed off on the choices above and §6 reflects them; the
page matches the agreed look in Chrome, Edge and Brave in light and dark; the
Practice space shows every title on one line in both densities; keyboard focus is
visible everywhere and `prefers-reduced-motion` is respected; text meets WCAG AA
contrast in both themes, including folder titles on every folder color in the real
library; Recently closed lists and reopens tabs (if chosen); no fonts, images or
other assets load from the network; the new icons appear in the toolbar, the
extensions page and the tab strip; `node tests/run.mjs` passes.

### Phase 7 — Publish to the Chrome Web Store

Put TabHome on the Chrome Web Store so it installs without Developer mode. Brave
installs extensions straight from the Chrome Web Store, so one listing covers Chrome
and Brave. Edge can also install from it (after allowing extensions from other
stores); a separate, free Microsoft Edge Add-ons listing is an open question below.
The codebase and manifest stay the same for every store: still no per-browser
branches.

Check each requirement against Google's current docs at the time of doing it; the
dashboard and policies change. References:
developer.chrome.com/docs/webstore (register, cws-dashboard-privacy, images,
program-policies).

**Developer account.** Register at the Chrome Web Store Developer Dashboard with a
Google account Scott controls, accept the developer agreement, and pay the one-time
US$5 registration fee. The developer contact email can't be changed later, so pick it
deliberately; it is shown to users. Turn on 2-Step Verification for the account and
complete any trader / non-trader declaration the dashboard asks for.

**Manifest and package.**
- Version: start at `1.0.0`; every upload needs a higher `version` than the last.
- `description` is the store summary: 132 characters at most, and it should say what
  the page does in plain words, without mentioning OneDrive as a requirement.
- Permissions: keep only what the code uses today and be ready to justify each one
  (below). Consider moving `bookmarks` to `optional_permissions` and requesting it
  only when the user clicks Import (it is used once, and it adds an install
  warning); this changes `browser-import.js` and is worth doing before the first
  upload, because adding a permission later disables the extension for existing
  users until they accept it.
- Package: a script under `tools/` that zips only the runtime files (`manifest.json`,
  `worker.js`, `newtab/`, `icons/`) with `manifest.json` at the root of the zip.
  `tests/`, `tools/`, `docs/`, `CLAUDE.md`, `README.md` and any bookmark data stay
  out. No build step is introduced; the zip is the repo's files as they are. The
  zip is a release artifact and is not committed.

**Privacy practices tab.**
- Single purpose (draft): "TabHome replaces the new tab page with a dashboard for
  managing open tabs and organizing bookmarks." The toolbar button and right-click
  item only save pages into that same bookmark library, so they fall under it.
- Permission justifications (drafts):
  - `tabs`: lists, activates and closes the user's open tabs in the left pane and
    reads the current tab's URL and title when saving it.
  - `storage`: keeps the bookmark library and per-browser settings in
    `chrome.storage.local`.
  - `favicon`: shows site icons from the browser's own favicon cache, so no icon is
    fetched from the network.
  - `bookmarks`: one-time import of the browser's existing bookmarks, only when the
    user clicks Import.
  - `contextMenus`: adds the "Save to TabHome" right-click item.
  - `sessions`: shows and reopens recently closed tabs in the sidebar.
  - The `chrome_url_overrides` new-tab override is the product itself.
- Remote code: "No, I am not using remote code." Everything ships in the package.
- Data usage: TabHome sends nothing anywhere: no network requests, no analytics, no
  accounts. Open question below on which boxes that means ticking, since it does
  read tab URLs and titles locally. Tick the three certifications (no selling, no
  unrelated use, no creditworthiness use).
- Privacy policy: add `PRIVACY.md` to the repo and link to it on GitHub (the repo is
  public). It states plainly: what TabHome reads (open and recently closed tabs,
  bookmarks, the file the user links), where it keeps it (`chrome.storage.local` and the user's chosen file),
  that nothing leaves the device, that there are no analytics or third parties, and
  who to contact. The policy, the data-usage answers and the listing text must agree.

**Store listing.**
- Description: what it does, the two panes, spaces and folders, the optional synced
  file and how it works (any folder; OneDrive or similar syncs it between machines),
  the no-network promise, and a short setup note for Brave
  (`brave://flags/#file-system-access-api` is needed only for file sync; without it
  everything works browser-only).
- Category (Productivity or Tools), language, and a support link (the repo's Issues
  page, or an email).
- Images: the 128 px icon from Phase 6; 1–5 screenshots at 1280 × 800 (or 640 × 400)
  of the refreshed page in both themes, made with made-up bookmarks only, never
  Scott's real library; a 440 × 280 small promo tile (optional, but listings
  without one rank lower); a 1400 × 560 marquee only if being featured matters.
- Visibility: Public, Unlisted (installable only by link), or Private. See open
  questions.

**Review and updates.**
- Submit for review. Expect anything from a day to a few weeks; extensions that
  override the new tab page and ask for `tabs` can draw closer review. If rejected,
  the email names the policy: fix that, bump the version and resubmit, without
  arguing broader changes into the same upload.
- Choose whether a passed review publishes immediately or waits for a manual
  "Publish" click (deferred publishing), so a release can be timed.
- Updates: bump `version`, run `node tests/run.mjs`, build the zip, upload, and
  submit. Installed copies auto-update after approval, typically within hours. Note
  each release's version and date in the repo (a `CHANGELOG.md` or git tags).
- After install from the store, Chrome assigns a different extension id from the
  unpacked copy. The two can sit side by side, but each has its own storage and
  file link: Scott's own browsers should switch to the store copy deliberately,
  re-link the OneDrive file in each, and then remove the unpacked copy.

Open questions for Scott (decide before submitting):
- Visibility: Public, or Unlisted while it's just Scott and a few people?
- Also list on Microsoft Edge Add-ons (free, separate review), or have Edge users
  install from the Chrome Web Store?
- Which Google account and which public contact email?
- Data usage boxes: does reading tab URLs and titles locally count as "web history"
  / "website content" under the User Data FAQ when nothing is transmitted? Read the
  FAQ at submission time and pick the honest answer; when in doubt, disclose.
- Not approved, raised only as ideas for making setup easier for people who aren't
  Scott: a first-run setup screen, and a sync option that doesn't need a file
  (browser-only, e.g. `chrome.storage.sync`, which would change the
  file-as-durable-store design in invariants 2–3 and has small quotas). Either would be its own phase with
  its own spec, decided before or after the first listing.

Accept when: the developer account is registered and verified; `PRIVACY.md` is in
the repo and linked; the zip built by the packaging script loads cleanly as an
unpacked extension and contains nothing outside the runtime files; the listing,
privacy tab and permission justifications are complete and consistent; the item
passes review and is published at the chosen visibility; installing from the store
in Chrome and Brave (and in Edge, by whichever route was chosen) gives a working
page, with file linking working in each after the one-time Brave flag; DevTools
shows no network requests from the store build; a test update (version bump)
reaches an installed copy.

---

## 8. Manual test checklist (run after every phase)

1. `chrome://extensions` → Reload in all three browsers; zero errors, zero warnings.
2. New tab opens in < 100 ms perceived; no layout shift as favicons resolve.
3. DevTools Network panel on the new-tab page: no requests leave the extension.
4. Status bar reflects reality (linked file, last sync, browser name).
5. The three-browser merge dance from Phase 3's criteria.
6. The Practice space still renders cleanly at full density.
