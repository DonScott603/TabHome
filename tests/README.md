# Tests

```
node tests/run.mjs                 # everything, about 13 minutes
node tests/run.mjs data            # the data rules only, a few seconds, no browser
node tests/run.mjs sync tabs       # any of the names below
```

They need Windows, Node 20.11 or later, and Chrome, Edge and Brave installed. There is
nothing to install and no build step.

Each test starts real browsers, out of sight, with throwaway profiles and the extension
loaded from this folder. Your own profiles, bookmarks and OneDrive file are never opened.
The bookmarks in the tests are made up (`lib/sample-data.mjs`), in the shape of a real
library: 7 spaces, 31 folders, 288 bookmarks.

| Test | What it covers |
| --- | --- |
| `data` | Merging, deleting, ordering and filing, including three simulated browsers making random changes |
| `tabs` | The left pane: live list, duplicate badges, closing and switching |
| `recently-closed` | The closed tabs under the open ones: order, reopening, searching, keyboard |
| `bookmarks` | The right pane: adding, renaming, moving and deleting spaces, folders and bookmarks |
| `file-writes` | The browser's own file writing, new files, and a write that fails |
| `sync` | Three browsers sharing one file: stale pages, lost permission, a missing or damaged file, all writing at once |
| `filter-drag-import` | Filter, keyboard, drag and drop, importing the browser's bookmarks |
| `settings` | The settings panel, by keyboard and mouse: the view, and linking, changing and reconnecting the file |
| `layout` | Narrow windows, the compact view, renaming with the mouse, a 3,000-bookmark import |
| `contrast` | Text contrast in both themes, measured in every state of the page (Chrome only) |
| `save-button` | The toolbar button and the right-click menu item, with no TabHome page open |

A line starting `FAIL` is a check that didn't hold, with what was found instead. `ERROR`
means the test stopped there, so the checks after it didn't run. `run.mjs` exits with 1
if there was either. Some checks have time limits ("within 200 ms"), so a busy computer
can fail one; run that test again by itself before looking for a bug.

Screenshots are left in `tests/.tmp/screenshots`, which git ignores. Everything else is
deleted at the end, and any test browser still running is stopped.

## What still needs checking by hand

A test can't operate the file picker, the permission prompt or the right-click menu, so
those are stood in for. After a change to linking, reconnecting or saving, also try it in
a real browser. The same goes for OneDrive itself, which no test touches.

## Adding a check

`check("what should be true", condition, detailsToPrint)` is all there is. A function
given to `page.ev(...)` runs inside the page: it can use its arguments and the page's
globals, but nothing from the test file around it.
