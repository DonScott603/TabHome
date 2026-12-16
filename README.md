# TabHome — Claude Code starter kit (v2)

A personal new-tab dashboard for Chrome, Edge, and Brave: live tab manager on the
left; bookmarks on the right, organized TabMe-style (spaces as top-level tabs,
color-coded folders inside), persisted to a JSON file in a OneDrive folder so all
three browsers share one library with no cloud code and no accounts.

This repo contains the planning documents plus one finished tool:

- `CLAUDE.md` — invariants and conventions Claude Code reads automatically every session
- `docs/build-plan.md` — the full spec: data model (spaces → folders → bookmarks),
  merge algorithm with cascading tombstones, sync design, UI, and seven phases with
  acceptance criteria
- `tools/convert-tabme.mjs` — converts a TabMe backup export into the TabHome data
  file (already run once; re-run only if you take a fresh TabMe export)
- `tests/` — checks that drive Chrome, Edge and Brave by themselves, with made-up
  bookmarks: `node tests/run.mjs` (see `tests/README.md`)

## Seed data

Your TabMe library has already been converted: `tabhome-bookmarks.json` (7 spaces,
31 folders, 288 bookmarks, original UUIDs and timestamps preserved). Put it at
something like `OneDrive\Apps\TabHome\tabhome-bookmarks.json` — that is the file
every browser links in Phase 3. Keep it in OneDrive, not in this repo. To regenerate
from a newer export:

```
node tools/convert-tabme.mjs tabme_backup.json tabhome-bookmarks.json
```

## Kickoff

```
cd tabhome
git init && git add -A && git commit -m "Phase 0 prep: build plan, CLAUDE.md, TabMe converter"
claude
```

Suggested first prompt:

> Read docs/build-plan.md in full, then implement Phase 0 and Phase 1. Stop after
> Phase 1 and give me the manual verification checklist to run before we continue.

Then per phase: verify in a real browser, commit, and continue with
"Phase N is verified, implement Phase N+1." If a session gets cut off mid-phase,
`claude --continue` plus a quick `git status` / `git diff` re-orients it.

## Loading unpacked

Same steps in all three browsers — the codebase is identical:

1. Go to `chrome://extensions` (or `edge://extensions`, `brave://extensions`)
2. Enable **Developer mode**
3. **Load unpacked** → select this folder
4. Open a new tab

One-time per-browser setup:

- **Edge** will ask whether to keep the new tab change — choose keep.
- **Brave** needs `brave://flags/#file-system-access-api` set to Enabled (then
  relaunch) before Phase 3's file linking will work. Do it up front.
- After Phase 3, point the file picker at the seed file in your OneDrive folder.
  OneDrive's sync client handles replication to any other machine; each browser
  links the same local path.

After code changes, hit **Reload** on the extension card and open a fresh tab.
