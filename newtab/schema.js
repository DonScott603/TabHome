/**
 * @file schema.js: the data model and everything that computes on it.
 *
 * Contract
 * - Pure functions only: no DOM, no `chrome.*`, no I/O. Inputs are never mutated. Must
 *   stay importable from Node so `tools/` scripts can reuse it.
 * - Defines the version 1 shape shared by the file and `chrome.storage.local.data`:
 *   `{ version, updatedAt, spaces, groups, bookmarks, tombstones }`.
 * - `normalizeUrl(url)`: comparison key for duplicate detection only. Its result is
 *   never stored or opened.
 * - `merge(a, b)`: union by id, newer `updatedAt` wins (tie keeps `a`); tombstones
 *   remove items not edited since the deletion; orphans are dropped; tombstones older
 *   than 30 days are purged; `order` is renumbered within each parent. Every list comes
 *   out in a fixed order, so the result doesn't depend on which copy came first.
 * - `combine(a, b)`: the same without the renumbering. Storage is kept with this one: an
 *   item that was dragged sits at a position between two others (say 1.5) until the file
 *   has it. Renumbering sooner would change the items around it without making them
 *   newer, and the next merge would put the file's old numbers back.
 * - `sameData(a, b)`: whether two copies differ in anything but the top-level
 *   `updatedAt`, which every merge renews.
 * - Deletes cascade: removing a space or group tombstones it and every descendant.
 * - IDs are UUIDs; timestamps are ISO-8601 UTC strings. Callers pass both in.
 * - Edits (`addItem`, `updateItem`, `moveItem`, `removeItem`) take the whole data object and return a
 *   new one. They throw if the item or its parent is gone, so nothing is orphaned.
 *
 * Spec: docs/build-plan.md §3.
 */

/**
 * Comparison key for duplicate detection. Two URLs with the same key are duplicates.
 * Never store or open the result. Input that isn't a valid URL is returned unchanged.
 *
 * @param {string} url
 * @returns {string}
 */
export function normalizeUrl(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return url;
  }
  u.hash = "";
  u.hostname = u.hostname.toLowerCase().replace(/^www\./, "");
  if (u.pathname.length > 1) u.pathname = u.pathname.replace(/\/$/, "");
  return u.href;
}

/** How the three item types nest. `parentKey` names the field holding the parent's id. */
const LEVELS = {
  space: { list: "spaces", child: "group" },
  group: { list: "groups", parent: "space", parentKey: "spaceId", child: "bookmark" },
  bookmark: { list: "bookmarks", parent: "group", parentKey: "groupId" },
};

const LISTS = Object.values(LEVELS).map((level) => level.list);

const TOMBSTONE_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;

/** @typedef {"space" | "group" | "bookmark"} ItemType */

export function emptyData() {
  return {
    version: 1,
    updatedAt: new Date(0).toISOString(),
    spaces: [],
    groups: [],
    bookmarks: [],
    tombstones: [],
  };
}

/** Whether a value parsed from a file has the version 1 shape. Items aren't checked. */
export function isData(value) {
  return value?.version === 1 && [...LISTS, "tombstones"].every((list) => Array.isArray(value[list]));
}

/**
 * Whether two copies hold the same things. The top-level `updatedAt` doesn't count, and
 * neither does the order of fields within an item: `chrome.storage` doesn't keep it.
 */
export function sameData(a, b) {
  return fingerprint(a) === fingerprint(b);
}

/**
 * Items of one type in display order: all spaces, or the children of one parent.
 *
 * @param {object} data
 * @param {ItemType} type
 * @param {string} [parentId]
 */
export function listItems(data, type, parentId) {
  const { list, parentKey } = LEVELS[type];
  return data[list].filter((item) => !parentKey || item[parentKey] === parentId).sort(byOrder);
}

/**
 * Adds an item after its siblings.
 *
 * @param {object} data
 * @param {ItemType} type
 * @param {object} fields everything but `order` and the timestamps
 * @param {string} now
 */
export function addItem(data, type, fields, now) {
  const { list, parentKey } = LEVELS[type];
  const order = nextOrder(data, type, fields[parentKey]);
  const item = { ...fields, order, createdAt: now, updatedAt: now };
  return { ...data, [list]: [...data[list], item] };
}

/**
 * Changes fields of an item. Changing its parent moves it to the end of the new one,
 * unless `changes` gives an `order`.
 *
 * @param {object} data
 * @param {ItemType} type
 * @param {string} id
 * @param {object} changes
 * @param {string} now
 */
export function updateItem(data, type, id, changes, now) {
  const { list, parentKey } = LEVELS[type];
  const item = data[list].find((x) => x.id === id);
  if (!item) throw new Error(`that ${label(type)} no longer exists`);
  const next = { ...item, ...changes, updatedAt: now };
  if (parentKey && next[parentKey] !== item[parentKey]) {
    const end = nextOrder(data, type, next[parentKey]);
    next.order = changes.order ?? end;
  }
  return { ...data, [list]: data[list].map((x) => (x === item ? next : x)) };
}

/**
 * Moves an item next to another of its type, or to the end of a parent. Only the moved
 * item changes, so a move can't undo what another browser did to its neighbours.
 *
 * @param {object} data
 * @param {ItemType} type
 * @param {string} id
 * @param {{ besideId: string, after: boolean } | { parentId: string }} place
 * @param {string} now
 */
export function moveItem(data, type, id, place, now) {
  const { list, parentKey } = LEVELS[type];
  const beside = data[list].find((x) => x.id === place.besideId);
  if (place.besideId && !beside) throw new Error(`that ${label(type)} no longer exists`);
  const parentId = beside ? beside[parentKey] : place.parentId;

  const siblings = listItems(data, type, parentId);
  const others = siblings.filter((x) => x.id !== id);
  const index = beside ? others.indexOf(beside) + (place.after ? 1 : 0) : others.length;
  if (place.besideId === id || siblings[index]?.id === id) return data; // already there

  const order = orderBetween(others[index - 1], others[index]);
  return updateItem(data, type, id, parentKey ? { order, [parentKey]: parentId } : { order }, now);
}

/**
 * Removes an item and everything inside it, leaving a tombstone for each.
 *
 * @param {object} data
 * @param {ItemType} type
 * @param {string} id
 * @param {string} now
 */
export function removeItem(data, type, id, now) {
  const tombstones = withDescendants(data, type, id).map((x) => ({ ...x, deletedAt: now }));
  const gone = new Set(tombstones.map((t) => t.id));
  const keep = (items) => items.filter((item) => !gone.has(item.id));
  return {
    ...data,
    spaces: keep(data.spaces),
    groups: keep(data.groups),
    bookmarks: keep(data.bookmarks),
    tombstones: unionById(data.tombstones, tombstones, "deletedAt"),
  };
}

/**
 * Reconciles two copies of the data, ready for the file: `combine`, then close the gaps
 * in `order`.
 *
 * @param {object} a wins ties
 * @param {object} b
 * @param {string} now
 */
export function merge(a, b, now) {
  const data = combine(a, b, now);
  return {
    ...data,
    spaces: closeGaps(data.spaces),
    groups: closeGaps(data.groups, "spaceId"),
    bookmarks: closeGaps(data.bookmarks, "groupId"),
  };
}

/**
 * Reconciles two copies of the data, leaving every `order` as it was. For each id the
 * newer copy wins; a deletion beats any edit that isn't newer than it.
 *
 * @param {object} a wins ties
 * @param {object} b
 * @param {string} now
 */
export function combine(a, b, now) {
  const tombstones = unionById(a.tombstones, b.tombstones, "deletedAt").sort(compareIds);
  const deletedAt = new Map(tombstones.map((t) => [t.id, time(t.deletedAt)]));
  const mergeList = (list) =>
    unionById(a[list], b[list], "updatedAt").filter(
      (item) => !(deletedAt.get(item.id) >= time(item.updatedAt)),
    );

  // Walking down from the parents drops orphans, and gives the lists one fixed order no
  // matter which copy came first.
  const childrenOf = (parents, items, parentKey) =>
    parents.flatMap((p) => items.filter((item) => item[parentKey] === p.id).sort(byOrder));
  const spaces = mergeList("spaces").sort(byOrder);
  const groups = childrenOf(spaces, mergeList("groups"), "spaceId");
  const bookmarks = childrenOf(groups, mergeList("bookmarks"), "groupId");

  return {
    version: 1,
    updatedAt: now,
    spaces,
    groups,
    bookmarks,
    tombstones: tombstones.filter((t) => time(now) - time(t.deletedAt) <= TOMBSTONE_LIFETIME_MS),
  };
}

/* Internals */

const time = (iso) => Date.parse(iso);

const label = (type) => (type === "group" ? "folder" : type);

/** Two browsers can both append at the same `order`, so ties need a stable answer. */
function byOrder(a, b) {
  return a.order - b.order || time(a.createdAt) - time(b.createdAt) || compareIds(a, b);
}

function compareIds(a, b) {
  return a.id < b.id ? -1 : 1;
}

function fingerprint(data) {
  return JSON.stringify({ ...data, updatedAt: null }, (_key, value) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, value[key]]))
      : value,
  );
}

function nextOrder(data, type, parentId) {
  const { parent } = LEVELS[type];
  if (parent && !data[LEVELS[parent].list].some((x) => x.id === parentId)) {
    throw new Error(`that ${label(parent)} no longer exists`);
  }
  return Math.max(-1, ...listItems(data, type, parentId).map((x) => x.order)) + 1;
}

/** A position between two siblings, either of which may be missing. */
function orderBetween(previous, next) {
  if (!previous && !next) return 0;
  if (!previous) return next.order - 1;
  if (!next) return previous.order + 1;
  return (previous.order + next.order) / 2;
}

function withDescendants(data, type, id) {
  const { child } = LEVELS[type];
  const inside = child ? listItems(data, child, id) : [];
  return [{ id, type }, ...inside.flatMap((item) => withDescendants(data, child, item.id))];
}

/** Union by id keeping the copy with the later `stamp`; `a` wins ties. */
function unionById(a, b, stamp) {
  const byId = new Map(a.map((item) => [item.id, item]));
  for (const item of b) {
    const existing = byId.get(item.id);
    if (!existing || time(item[stamp]) > time(existing[stamp])) byId.set(item.id, item);
  }
  return [...byId.values()];
}

/** Numbers items already in display order 0, 1, 2… within each parent. */
function closeGaps(items, parentKey) {
  const counts = new Map();
  return items.map((item) => {
    const order = counts.get(item[parentKey]) ?? 0;
    counts.set(item[parentKey], order + 1);
    return item.order === order ? item : { ...item, order };
  });
}
