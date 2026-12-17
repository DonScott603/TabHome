# TabHome

A personal Chromium extension (Chrome, Edge, Brave) that replaces the new tab page with
a two-pane dashboard: a live tab manager on the left; on the right, bookmarks organized
TabMe-style — spaces as top-level tabs, color-coded folders inside — synced through a
JSON file in a local OneDrive folder. Single user, three browsers, one machine-synced
file. No cloud calls, no accounts, no telemetry — OneDrive's desktop sync client does
all machine-to-machine replication.

The authoritative spec is `docs/build-plan.md`. Read it before implementing anything.
Work one phase at a time; do not start a phase until the previous phase's acceptance
criteria pass. Real seed data exists (a converted TabMe library: 7 spaces, 31 folders,
288 bookmarks) — test against that shape and density, not toy data.

## Architecture invariants (do not violate)

1. **The new tab page is the sync agent.** All file I/O happens in the page context.
   There is no background service worker in the core build (Phase 5 adds an optional one
   that only writes to `chrome.storage`, never to the file).
2. **`chrome.storage.local` is the runtime source of truth.** The UI renders from storage.
   The OneDrive JSON file is the durable store. `sync.js` reconciles the two.
3. **Never blind-write the file.** Every write is read → merge → write. Three browsers
   share this file on the same machine; a stale in-memory copy must never clobber another
   browser's changes. Merge rules are specified in the build plan and are not negotiable.
4. **Deletions use tombstones, and deletes cascade.** Removing anything without a
   tombstone means another browser resurrects it on the next merge; deleting a space or
   folder must tombstone every descendant in the same mutation.
5. **The `FileSystemFileHandle` lives in IndexedDB**, not `chrome.storage` (handles are
   not JSON-serializable). Permission re-grants require user activation — always surface
   a "Reconnect file" button rather than silently failing.
6. **No network requests of any kind.** The extension never talks to anything but the
   local filesystem and browser APIs.

## Conventions

- Vanilla JavaScript, ES modules, no framework, no bundler, no build step, no runtime
  dependencies. The repo loads directly via "Load unpacked."
- Manifest V3. Assume the service worker (when it exists) is ephemeral; never hold state
  in module-level variables there.
- Small focused modules under `newtab/` (see layout in the build plan). Keep DOM code in
  the two pane modules; keep data logic in `schema.js` / `sync.js` / `file-store.js`.
- Favicons come from the built-in favicon endpoint:
  `chrome.runtime.getURL("_favicon/") + "?pageUrl=" + encodeURIComponent(url) + "&size=32"`
  (requires the `"favicon"` permission). Fall back to a letter glyph. Do not fetch
  favicons from the network (see invariant 6). The TabMe export's `favIconUrl` fields
  were Google-hosted and were deliberately dropped in conversion — never reintroduce
  remote favicon URLs.
- Timestamps are ISO-8601 UTC strings. IDs are `crypto.randomUUID()` (migrated records
  keep their TabMe UUIDs).
- Errors surface in the status bar, never as `alert()` and never silently swallowed.
- `tools/convert-tabme.mjs` is a finished one-time migration script; leave it as is
  unless a conversion bug is found.

## Browser matrix gotchas

- **Brave** ships with the File System Access API disabled. It must be enabled once at
  `brave://flags/#file-system-access-api`. Feature-detect `window.showOpenFilePicker`
  and show a pointer to that flag when it's missing — do not treat absence as a bug.
- **Edge** prompts "keep this new tab change?" the first time the extension loads.
  Expected, one-time, nothing to handle in code.
- All three are Chromium; there is exactly one codebase and one manifest. No per-browser
  branches.

## Testing

Run `node tests/run.mjs` after changing the extension (about 13 minutes; add a test's name
to run just that one, e.g. `data`). It drives Chrome, Edge and Brave with throwaway
profiles and made-up bookmarks; see `tests/README.md`. Never put real bookmark data in
the tests.

There is no test framework, and the tests don't replace the manual checklist at the end
of each phase in the build plan: load unpacked and walk it. When a phase is done, say which
checklist items you verified by reasoning vs. which ones need Scott to confirm in a
real browser (file pickers and permission prompts can only be exercised by hand).
