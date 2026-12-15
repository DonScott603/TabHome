/**
 * The rules for bookmarks data, with no browser involved: merging, deleting, ordering,
 * and filing saved pages. Ends with three simulated browsers making random changes.
 */

import assert from "node:assert/strict";

import * as sp from "../newtab/saved-pages.js";
import * as s from "../newtab/schema.js";
import { check, fail, finish } from "./lib/check.mjs";
import { sample } from "./lib/sample-data.mjs";

const T = (d, h = 0) => new Date(Date.UTC(2026, 11, d, h)).toISOString(),
  NOW = T(15);
const deepFreeze = (o) => {
  Object.values(o).forEach((v) => v && typeof v === "object" && deepFreeze(v));
  return Object.freeze(o);
};
const test = (name, fn) => {
  try {
    fn();
    check(name, true);
  } catch (e) {
    check(name, false);
    fail(e);
  }
};
/** A small library whose ids all start with `p`: one space, one folder, three bookmarks. */
const mk = (p, at = T(1)) => {
  let d = s.emptyData();
  d = s.addItem(d, "space", { id: p + "S", name: p }, at);
  d = s.addItem(d, "group", { id: p + "G", name: p, spaceId: p + "S", color: null }, at);
  for (const i of [1, 2, 3])
    d = s.addItem(
      d,
      "bookmark",
      { id: p + i, url: "https://x/" + i, title: p + i, groupId: p + "G" },
      at,
    );
  return deepFreeze(d);
};
const ids = (l) => l.map((x) => x.id).sort();
const strip = (d) => JSON.stringify(d); // raw output, nothing sorted first
/** Merges both ways round, which must give the same result to the last character. */
const sym = (a, b) => {
  const m = s.merge(a, b, NOW);
  assert.equal(strip(m), strip(s.merge(b, a, NOW)), `not symmetric (lengths ${strip(m).length})`);
  return m;
};

test("disjoint sets: everything kept, spaces renumbered", () => {
  const m = sym(mk("a"), mk("b"));
  assert.deepEqual(ids(m.spaces), ["aS", "bS"]);
  assert.equal(m.bookmarks.length, 6);
  assert.deepEqual(
    m.spaces.map((x) => x.order),
    [0, 1],
  );
  assert.equal(m.updatedAt, NOW);
});
test("same id: newer edit wins either way round", () => {
  const a = mk("a"),
    b = s.updateItem(a, "bookmark", "a1", { title: "new" }, T(2));
  assert.equal(sym(a, b).bookmarks.find((x) => x.id === "a1").title, "new");
});
test("same id, same time: first argument wins", () => {
  const a = mk("a");
  const b = s.updateItem(a, "bookmark", "a1", { title: "other" }, T(1));
  assert.equal(s.merge(a, b, NOW).bookmarks[0].title, "a1");
  assert.equal(s.merge(b, a, NOW).bookmarks[0].title, "other");
});
test("delete beats an older copy; does not resurrect", () => {
  const a = mk("a"),
    b = s.removeItem(a, "bookmark", "a2", T(2));
  const m = sym(a, b);
  assert.deepEqual(ids(m.bookmarks), ["a1", "a3"]);
  assert.deepEqual(
    m.bookmarks.map((x) => x.order),
    [0, 1],
  );
  assert.deepEqual(ids(sym(m, a).bookmarks), ["a1", "a3"]);
});
test("delete then later edit elsewhere: edit wins", () => {
  const a = mk("a"),
    del = s.removeItem(a, "bookmark", "a2", T(2)),
    ed = s.updateItem(a, "bookmark", "a2", { title: "kept" }, T(3));
  assert.equal(sym(del, ed).bookmarks.find((x) => x.id === "a2").title, "kept");
});
test("edit then later delete elsewhere: delete wins", () => {
  const a = mk("a"),
    ed = s.updateItem(a, "bookmark", "a2", { title: "x" }, T(2)),
    del = s.removeItem(a, "bookmark", "a2", T(3));
  assert.ok(!sym(del, ed).bookmarks.some((x) => x.id === "a2"));
});
test("delete at the same instant as an edit: delete wins", () => {
  const a = mk("a"),
    ed = s.updateItem(a, "bookmark", "a2", { title: "x" }, T(2)),
    del = s.removeItem(a, "bookmark", "a2", T(2));
  assert.ok(!sym(del, ed).bookmarks.some((x) => x.id === "a2"));
});
test("space delete cascades with typed tombstones", () => {
  const a = mk("a"),
    d = s.removeItem(a, "space", "aS", T(2));
  assert.deepEqual([d.spaces, d.groups, d.bookmarks], [[], [], []]);
  assert.deepEqual(Object.fromEntries(d.tombstones.map((t) => [t.id, t.type])), {
    aS: "space",
    aG: "group",
    a1: "bookmark",
    a2: "bookmark",
    a3: "bookmark",
  });
  const m = sym(a, d);
  assert.deepEqual([m.spaces, m.groups, m.bookmarks], [[], [], []]);
});
test("bookmark edited after its space was deleted: no orphan left", () => {
  const a = mk("a"),
    d = s.removeItem(a, "space", "aS", T(2)),
    ed = s.updateItem(a, "bookmark", "a1", { title: "x" }, T(3));
  assert.equal(sym(d, ed).bookmarks.length, 0);
});
test("tombstones: 30 days kept, older purged, still applied on the way out", () => {
  const a = { ...mk("a", T(-60)) };
  const t = (id, days) => ({
    id,
    type: "bookmark",
    deletedAt: new Date(Date.parse(NOW) - days * 864e5).toISOString(),
  });
  const m = s.merge(
    a,
    { ...s.emptyData(), tombstones: [t("a1", 29), t("a2", 30), t("a3", 31)] },
    NOW,
  );
  assert.deepEqual(ids(m.tombstones), ["a1", "a2"]);
  assert.equal(m.bookmarks.length, 0);
});
test("both browsers append: both kept, same order everywhere", () => {
  const a = mk("a"),
    x = s.addItem(a, "bookmark", { id: "x", url: "u", title: "x", groupId: "aG" }, T(2)),
    y = s.addItem(a, "bookmark", { id: "y", url: "u", title: "y", groupId: "aG" }, T(3));
  assert.deepEqual(
    sym(x, y).bookmarks.map((b) => [b.id, b.order]),
    [
      ["a1", 0],
      ["a2", 1],
      ["a3", 2],
      ["x", 3],
      ["y", 4],
    ],
  );
});
test("move: lands at the end of the new folder and survives a merge", () => {
  let a = s.addItem(mk("a"), "group", { id: "g2", name: "2", spaceId: "aS", color: null }, T(1));
  a = s.addItem(a, "bookmark", { id: "z", url: "u", title: "z", groupId: "g2" }, T(1));
  const b = s.updateItem(a, "bookmark", "a1", { groupId: "g2" }, T(2));
  assert.deepEqual(
    s.listItems(sym(a, b), "bookmark", "g2").map((x) => x.id),
    ["z", "a1"],
  );
});
test("adding to or editing something gone throws", () => {
  const a = mk("a");
  assert.throws(
    () => s.addItem(a, "bookmark", { id: "q", groupId: "nope" }, NOW),
    /folder no longer exists/,
  );
  assert.throws(() => s.updateItem(a, "bookmark", "nope", {}, NOW), /bookmark no longer exists/);
  assert.throws(
    () => s.updateItem(a, "bookmark", "a1", { groupId: "nope" }, NOW),
    /folder no longer exists/,
  );
});
test("a library merged with itself or an empty copy is unchanged", () => {
  const sorted = (d) =>
    JSON.stringify(
      [d.spaces, d.groups, d.bookmarks].map((l) => [...l].sort((x, y) => (x.id < y.id ? -1 : 1))),
    );
  for (const m of [s.merge(sample, sample, NOW), sym(sample, s.emptyData())])
    assert.equal(sorted(m), sorted(sample));
});
test("merging twice changes nothing more", () => {
  const b = s.removeItem(
    s.updateItem(sample, "space", sample.spaces[0].id, { name: "X" }, T(2)),
    "group",
    sample.groups[5].id,
    T(3),
  );
  const m = sym(sample, b);
  assert.equal(strip(sym(m, b)), strip(m));
  assert.equal(strip(sym(m, sample)), strip(m));
});
test("tombstones come out sorted by id whichever copy came first", () => {
  const a = s.removeItem(sample, "space", sample.spaces[3].id, T(2)),
    b = s.removeItem(sample, "space", sample.spaces[1].id, T(3));
  const t = sym(a, b).tombstones.map((x) => x.id);
  assert.ok(t.length > 100);
  assert.deepEqual(t, [...t].sort());
});
test("sameData ignores the top-level updatedAt and field order, nothing else", () => {
  const shuffle = (o) =>
    Array.isArray(o)
      ? o.map(shuffle)
      : o && typeof o === "object"
        ? Object.fromEntries(
            Object.entries(o)
              .reverse()
              .map(([k, v]) => [k, shuffle(v)]),
          )
        : o;
  const a = s.removeItem(sample, "bookmark", sample.bookmarks[0].id, T(2));
  assert.ok(s.sameData(a, shuffle({ ...a, updatedAt: T(9) })));
  assert.notEqual(JSON.stringify(a), JSON.stringify(shuffle(a)));
  for (const b of [
    s.updateItem(a, "space", sample.spaces[0].id, { name: "X" }, T(3)),
    s.removeItem(a, "bookmark", sample.bookmarks[1].id, T(2)),
    { ...a, tombstones: [] },
    { ...a, spaces: [...a.spaces].reverse() },
    s.updateItem(a, "space", sample.spaces[0].id, {}, T(4)),
    { ...a, groups: a.groups.map((g, i) => (i ? g : { ...g, color: null })) },
  ])
    assert.ok(!s.sameData(a, b));
});
test("a second merge of the same two copies is 'the same', so no write follows", () => {
  const a = s.updateItem(
    s.removeItem(sample, "group", sample.groups[2].id, T(2)),
    "bookmark",
    sample.bookmarks.at(-1).id,
    { title: "t" },
    T(3),
  );
  const m = s.merge(sample, a, T(5));
  for (const other of [a, sample, m]) assert.ok(s.sameData(s.merge(m, other, T(6)), m));
});
test("isData accepts our shape only", () => {
  assert.ok(s.isData(sample) && s.isData(s.emptyData()));
  for (const bad of [
    null,
    1,
    "x",
    [],
    {},
    { hello: 1 },
    { ...sample, version: 2 },
    { ...sample, tombstones: undefined },
    { ...sample, groups: {} },
  ])
    assert.ok(!s.isData(bad), JSON.stringify(bad)?.slice(0, 40));
});
const order = (d, type, parent) =>
  s
    .listItems(d, type, parent)
    .map((x) => x.id)
    .join();
const abcd = () =>
  s.addItem(mk("a"), "bookmark", { id: "a4", url: "u", title: "4", groupId: "aG" }, T(1, 5));
test("moveItem: every item to every place, and only the moved item changes", () => {
  const d = deepFreeze(abcd()),
    ids0 = ["a1", "a2", "a3", "a4"];
  for (const id of ids0)
    for (const besideId of ids0)
      for (const after of [false, true]) {
        const m = s.moveItem(d, "bookmark", id, { besideId, after }, T(2));
        const want = ids0.filter((x) => x !== id);
        if (id === besideId) {
          assert.equal(m, d);
          continue;
        }
        want.splice(want.indexOf(besideId) + after, 0, id);
        assert.equal(order(m, "bookmark", "aG"), want.join());
        if (want.join() === ids0.join()) assert.equal(m, d);
        else assert.equal(m.bookmarks.filter((b, i) => b !== d.bookmarks[i]).length, 1);
      }
});
test("moveItem: into another folder at a spot, at the end, and into an empty one", () => {
  let d = s.addItem(mk("a"), "group", { id: "g2", name: "2", spaceId: "aS", color: null }, T(1));
  d = s.moveItem(d, "bookmark", "a2", { parentId: "g2" }, T(2));
  d = s.moveItem(d, "bookmark", "a3", { besideId: "a2", after: false }, T(2));
  d = s.moveItem(d, "bookmark", "a1", { parentId: "g2" }, T(2));
  assert.equal(order(d, "bookmark", "g2"), "a3,a2,a1");
  assert.equal(order(d, "bookmark", "aG"), "");
});
test("moveItem: folders and spaces; missing items and places throw", () => {
  let d = s.combine(mk("a"), mk("b"), NOW);
  const [x, y] = s.listItems(d, "space").map((q) => q.id);
  d = s.moveItem(d, "space", y, { besideId: x, after: false }, T(2));
  assert.equal(order(d, "space"), [y, x].join());
  d = s.moveItem(d, "group", "aG", { besideId: "bG", after: false }, T(2));
  assert.equal(order(d, "group", "bS"), "aG,bG");
  assert.throws(() => s.moveItem(d, "space", "aS", { besideId: "nope" }, NOW), /space no longer/);
  assert.throws(
    () => s.moveItem(d, "bookmark", "a1", { parentId: "nope" }, NOW),
    /folder no longer/,
  );
  assert.throws(
    () => s.moveItem(d, "bookmark", "nope", { parentId: "aG" }, NOW),
    /bookmark no longer/,
  );
});
test("combine: same items and order as merge, positions left alone", () => {
  const a = abcd(),
    b = s.moveItem(a, "bookmark", "a4", { besideId: "a2", after: false }, T(2));
  const c = s.combine(a, b, NOW),
    m = sym(a, b);
  assert.equal(order(c, "bookmark", "aG"), "a1,a4,a2,a3");
  assert.equal(order(m, "bookmark", "aG"), "a1,a4,a2,a3");
  assert.deepEqual(
    m.bookmarks.map((x) => x.order),
    [0, 1, 2, 3],
  );
  assert.equal(c.bookmarks[1].order, 0.5);
  assert.ok(s.sameData(s.merge(a, c, NOW), m));
});

const pg = (n) => ({ url: "https://p/" + n, title: "p" + n });
test("addToInbox: makes one Inbox in the given space, reuses it, skips repeats, changes nothing else", () => {
  const d = deepFreeze(s.combine(mk("a"), mk("b"), NOW));
  let r = sp.addToInbox(d, [pg(1), pg(2), pg(1)], "bS", T(4));
  const box = r.groups.find((g) => g.name === "Inbox");
  assert.equal(box.spaceId, "bS");
  assert.equal(
    s
      .listItems(r, "bookmark", box.id)
      .map((b) => b.title)
      .join(),
    "p1,p2",
  );
  r = sp.addToInbox(r, [pg(3), pg(2)], "aS", T(5));
  assert.equal(r.groups.filter((g) => g.name === "Inbox").length, 1);
  assert.equal(
    s
      .listItems(r, "bookmark", box.id)
      .map((b) => b.title)
      .join(),
    "p1,p2,p3",
  );
  assert.ok(d.bookmarks.every((b) => r.bookmarks.includes(b)));
});
test("addToInbox: unknown space falls back to the first; nothing at all gets a space too", () => {
  assert.equal(sp.addToInbox(mk("a"), [pg(1)], "gone", T(4)).groups.at(-1).spaceId, "aS");
  const r = sp.addToInbox(s.emptyData(), [pg(1)], undefined, T(4));
  assert.deepEqual([r.spaces.length, r.groups.length, r.bookmarks.length], [1, 1, 1]);
});

// sync.js's pull and push, step for step, with failures and stale copies thrown in.
const rnd = (() => {
  let x = 12345;
  return (k) => (x = (x * 1103515245 + 12345) % 2147483648) % k;
})();
test("random drags, adds, edits, deletes in three browsers: all agree; a synced drag lands where dropped", () => {
  let drags = 0;
  for (let run = 0; run < 150; run++) {
    let file = s.merge(mk("a"), abcd(), T(1)),
      clock = Date.parse(T(2)),
      k = 0;
    const tick = () => new Date((clock += 1000)).toISOString();
    const st = [0, 1, 2].map(() => s.emptyData());
    const take = (i, f) => {
      st[i] = s.combine(f, st[i], tick());
    };
    const push = (i, ok = true) => {
      const m = s.merge(file, st[i], tick());
      if (!s.sameData(m, file)) {
        if (!ok) return;
        file = m;
      }
      take(i, m);
    };
    const pull = (i, ok) => {
      take(i, file);
      if (!s.sameData(s.merge(file, st[i], tick()), file)) push(i, ok);
    };
    for (let i = 0; i < 3; i++) pull(i);
    s.listItems(file, "bookmark", "aG");
    for (let step = 0; step < 40; step++) {
      const i = rnd(3),
        synced = rnd(3) > 0;
      if (synced) pull(i);
      const list = s.listItems(st[i], "bookmark", "aG");
      const pick = () => list[rnd(list.length)]?.id;
      const op = rnd(6);
      if (op === 0)
        st[i] = s.addItem(
          st[i],
          "bookmark",
          { id: "n" + run + "_" + k++, url: "u", title: "t", groupId: "aG" },
          tick(),
        );
      else if (list.length < 2) continue;
      else if (op === 1)
        st[i] = s.updateItem(st[i], "bookmark", pick(), { title: "e" + k++ }, tick());
      else if (op === 2 && list.length > 3) st[i] = s.removeItem(st[i], "bookmark", pick(), tick());
      else
        for (let j = 0; j <= rnd(4); j++) {
          st[i] = s.moveItem(
            st[i],
            "bookmark",
            pick(),
            { besideId: pick(), after: rnd(2) > 0 },
            tick(),
          );
          drags++;
        }
      const seen = order(st[i], "bookmark", "aG");
      const how = rnd(4);
      if (how === 0) pull(i, false);
      if (how === 1) {
        pull(i, false);
        pull(i, true);
      }
      if (how === 2) push(i);
      if (how === 3) {
        push(i, false);
        push(i, true);
      }
      if (synced) {
        assert.equal(order(st[i], "bookmark", "aG"), seen, "own view changed by sync");
        if (how)
          assert.equal(order(file, "bookmark", "aG"), seen, "file differs from what was dropped");
      }
    }
    for (let r = 0; r < 2; r++) for (let i = 0; i < 3; i++) pull(i);
    for (const x of st) assert.ok(s.sameData({ ...x }, file), "browsers disagree");
  }
  console.log("      drags simulated:", drags);
});
finish();
