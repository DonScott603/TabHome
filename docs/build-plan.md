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
│   └── convert-tabme.mjs   # TabMe export → TabHome JSON (exists; do not rewrite)
├── icons/                  # 16 / 48 / 128 px, generated placeholder is fine
└── newtab/
    ├── index.html          # two-pane shell + status bar
    ├── newtab.css
    ├── main.js             # boot: wire panes, storage listener, sync triggers
    ├── tabs-pane.js        # left pane: chrome.tabs UI + events
    ├── bookmarks-pane.js   # right pane: space tabs + folders + bookmarks UI
    ├── reorder.js          # drag and drop inside the bookmarks pane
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
  "permissions": ["tabs", "storage", "favicon", "bookmarks", "contextMenus"],
  "action": { "default_title": "Save to TabHome" },
  "background": { "service_worker": "worker.js", "type": "module" },
  "chrome_url_overrides": { "newtab": "newtab/index.html" },
  "icons": {
    "16": "icons/icon16.png",
    "48": "icons/icon48.png",
    "128": "icons/icon128.png"
  }
}
```

No `host_permissions` and no content scripts. `bookmarks` came with Phase 4; `action`,
`contextMenus` and the service worker with Phase 5.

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

Two-column CSS grid (roughly 40 / 60), full-height, with a slim status bar pinned to
the bottom spanning both columns.

**Left — Tabs.** Tabs grouped by window ("Window 1 · 14 tabs"), each row: favicon,
title, hostname in a muted mono face. Row click activates the tab (`chrome.tabs.update`
+ `chrome.windows.update({focused:true})`); hover reveals close (×) and save (＋, sends
the tab to a folder via a small popover: space → folder). Rows whose normalized URL
appears more than once get a `×2` badge; a header control "Close duplicates" keeps the
oldest of each set, where a set is tabs whose *full* URLs match exactly, `#` part
included (Gmail and similar sites keep the open view there, so a badge alone is not
grounds for closing a tab). The pane re-renders from `chrome.tabs` events (`onCreated`,
`onRemoved`, `onUpdated`, `onMoved`, `onActivated`) with a ~100 ms debounce.

**Right — Bookmarks (the TabMe-style part).**
- A horizontal row of **space tabs** across the top (Bookmarks · EIX · Financial
  Planning · Practice · Automation · Personal · Other, plus a `+`). The active space
  persists per browser in `activeSpaceId`. Inline rename and delete via a small
  context affordance on the tab; reorder by drag in Phase 4.
- The active space's **folders** lay out in a responsive multi-column grid
  (`grid-template-columns: repeat(auto-fill, minmax(280px, 1fr))`), each folder a
  section headed by its name with its `color` as a restrained accent — a 3 px left
  rule and a tinted title, not a filled pastel card; the quiet dark ground stays.
  Folders support collapse, inline rename, delete (with tombstones), "New folder".
- **Bookmarks** inside a folder are favicon + title rows that open in a new tab, with
  hover affordances for edit, move (same space→folder popover), delete. The Practice
  space (9 folders, ~96 bookmarks) is the density benchmark: rows stay 28–32 px,
  long titles ellipsize, nothing wraps to two lines.
- Empty states: no file linked → invite linking; empty space → invite first folder;
  empty folder → "Save a tab here" hint.

**Status bar.** One quiet line, the only place sync is visible: linked filename,
last sync time, and browser identity — e.g. `tabhome-bookmarks.json · synced 18:42 ·
Brave`, or the reconnect / link / flag messages from §4–5. Detect the browser via
`navigator.brave?.isBrave` then UA hints for Edge (`Edg/`), else Chrome.

### Design direction

This page opens dozens of times a day in three browsers — it should feel like a quiet
instrument panel, not a website. Dark, warm graphite ground (not pure black), a single
restrained accent used only for interactive states and the duplicate badge, generous
row density, no cards, no shadows, hairline separators. The folder colors from the
data are the only polychrome element; keep them to thin rules and title tints so the
TabMe organization reads without the TabMe pastel wash. Type: system UI stack for
titles, a monospace stack (`ui-monospace, "Cascadia Code", Consolas`) for hostnames,
counts, and the status bar — the mono elements are the personality. The status bar is
the signature element: it should read like a well-behaved daemon reporting in. Respect
`prefers-reduced-motion`; keyboard focus always visible. Support
`prefers-color-scheme: light` with the same structure on a warm paper ground.

Suggested tokens (tune freely): `--bg #1b1d22`, `--bg-raised #22252c`,
`--text #d6d9de`, `--muted #8a8f99`, `--hairline #2e323a`, `--accent #d9a441`
(amber — reads as "indicator lamp," works in both themes).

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

A visual pass over the new-tab page now that every feature exists and has been used
daily. Scope is the look only: no change to the data model, sync, file access, or
what any control does. The §6 design direction stays the starting point; this phase
revises it with Scott rather than replacing it, and §6 is updated to match whatever
is decided so it stays the single source for the look.

Phase 6 comes before Phase 7 because the store listing needs final screenshots and a
real icon, and both should show the refreshed page.

Work in this order:

1. **Audit.** Screenshot the current page in all three browsers, dark and light, at
   the Practice space's density and at a narrow window (~1000 px). List what reads
   wrong next to the §6 direction: spacing, hierarchy, contrast, alignment, the space
   tab row, folder headers, hover affordances, empty states, the status bar.
2. **Decide the open questions below with Scott.** Mock options as static HTML
   variants or screenshots of a branch, not as prose; pick, then build.
3. **Build** the decisions in `newtab.css` first, touching markup in the two pane
   modules only where the CSS can't reach. Tokens stay CSS custom properties at the
   top of `newtab.css` so both themes share one structure.
4. **Icon.** Replace the generated placeholder icons with a real mark at 16, 32, 48
   and 128 px. The 128 px file is also the store icon: 96 × 96 artwork centred with
   16 px of transparent padding, legible on both light and dark backgrounds.

Open design questions for Scott (decide before building; do not invent answers):
- What, specifically, prompted the refresh: overall feel, particular screens, or
  things that are hard to find or use?
- Keep the dark graphite + amber direction, or explore a different palette? Should
  the light theme get equal attention or stay a faithful inversion?
- Pane split: keep the fixed ~40 / 60, make it draggable (stored per browser like
  `activeSpaceId`), or let the tabs pane collapse?
- Space tabs: stay as a horizontal row, or move to a vertical rail? How should they
  behave when there are more than fit on one line?
- Folder color treatment: thin rule plus tinted title as now, or stronger (header
  band, tinted background)?
- Density: are 28–32 px rows still right, or is a roomier option (or a
  compact/comfortable toggle) wanted?
- Typography: keep the system UI + monospace pairing, or change the face or sizes?
- Any personal touches: greeting, clock, date, background image or texture? (Each
  must work offline; no remote fonts or images, per invariant 6.)
- Icon: any idea of the mark, or should options be proposed?

Accept when: Scott has signed off on the decisions above and §6 reflects them; the
page matches the agreed look in Chrome, Edge and Brave in dark and light; the
Practice space still meets the density benchmark (or the new agreed one) with no
wrapping titles; keyboard focus is visible everywhere and `prefers-reduced-motion` is
respected; text meets WCAG AA contrast in both themes; no fonts, images or other
assets load from the network; the new icons appear in the toolbar, the extensions
page and the tab strip; `node tests/run.mjs` passes, with the layout test's
expectations updated only where the agreed design changed them.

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
  - The `chrome_url_overrides` new-tab override is the product itself.
- Remote code: "No, I am not using remote code." Everything ships in the package.
- Data usage: TabHome sends nothing anywhere: no network requests, no analytics, no
  accounts. Open question below on which boxes that means ticking, since it does
  read tab URLs and titles locally. Tick the three certifications (no selling, no
  unrelated use, no creditworthiness use).
- Privacy policy: add `PRIVACY.md` to the repo and link to it on GitHub (the repo is
  public). It states plainly: what TabHome reads (open tabs, bookmarks, the file the
  user links), where it keeps it (`chrome.storage.local` and the user's chosen file),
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
