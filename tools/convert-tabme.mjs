#!/usr/bin/env node
/**
 * convert-tabme.mjs — one-time migration from a TabMe backup export to the
 * TabHome data file (schema in docs/build-plan.md §3).
 *
 * Usage:  node tools/convert-tabme.mjs <tabme_backup.json> <out.json>
 *
 * Mapping notes:
 * - TabMe remoteId (UUID) becomes the TabHome id, so re-running on a fresh
 *   export produces the same ids and merges cleanly instead of duplicating.
 * - TabMe "position" strings are fractional indexes; lexicographic sort of
 *   the raw string recovers the order, which we flatten to integer `order`.
 * - favIconUrl is dropped (TabHome derives favicons from the browser's
 *   built-in _favicon endpoint — no network). tags are dropped (unused).
 * - HTML entities in titles (&#x27; &amp; …) are decoded.
 */

import { readFileSync, writeFileSync } from "node:fs";

const [, , inPath, outPath] = process.argv;
if (!inPath || !outPath) {
  console.error("Usage: node tools/convert-tabme.mjs <tabme_backup.json> <out.json>");
  process.exit(1);
}

const decode = (s) =>
  String(s ?? "")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .trim();

const byPosition = (a, b) =>
  a.position < b.position ? -1 : a.position > b.position ? 1 : 0;

const src = JSON.parse(readFileSync(inPath, "utf8"));
if (!Array.isArray(src.spaces)) {
  console.error("Input does not look like a TabMe export (no spaces array).");
  process.exit(1);
}

const now = new Date().toISOString();
const out = { version: 1, updatedAt: now, spaces: [], groups: [], bookmarks: [], tombstones: [] };

[...src.spaces].sort(byPosition).forEach((space, si) => {
  out.spaces.push({
    id: space.remoteId,
    name: decode(space.title),
    order: si,
    createdAt: space.createdAt ?? now,
    updatedAt: space.updatedAt ?? now,
  });
  [...space.folders].sort(byPosition).forEach((folder, fi) => {
    out.groups.push({
      id: folder.remoteId,
      name: decode(folder.title),
      spaceId: space.remoteId,
      color: folder.color || null,
      order: fi,
      createdAt: folder.createdAt ?? now,
      updatedAt: folder.updatedAt ?? now,
    });
    [...folder.items]
      .filter((i) => i.type === "bookmark" && i.url)
      .sort(byPosition)
      .forEach((item, bi) => {
        out.bookmarks.push({
          id: item.remoteId,
          url: item.url,
          title: decode(item.title) || item.url,
          groupId: folder.remoteId,
          order: bi,
          createdAt: item.createdAt ?? now,
          updatedAt: item.updatedAt ?? now,
        });
      });
  });
});

const ids = new Set();
for (const coll of [out.spaces, out.groups, out.bookmarks])
  for (const o of coll) {
    if (ids.has(o.id)) {
      console.error(`Duplicate id ${o.id} — aborting rather than writing a broken file.`);
      process.exit(1);
    }
    ids.add(o.id);
  }

writeFileSync(outPath, JSON.stringify(out, null, 2) + "\n");
console.log(
  `Wrote ${outPath}: ${out.spaces.length} spaces, ${out.groups.length} groups, ${out.bookmarks.length} bookmarks.`
);
