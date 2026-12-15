/**
 * @file reorder.js: drag and drop for bookmarks, folders and spaces.
 *
 * Contract
 * - Turns a drag inside the bookmarks pane into one `onMove(type, id, place)` call, with
 *   `place` as `schema.moveItem` takes it. Changes no data itself.
 * - A bookmark can be dropped next to any bookmark on show, or into an empty or collapsed
 *   folder. Folders and spaces are dropped next to another of their kind.
 * - Anywhere in the pane is a valid spot: the nearest item is used, and an accent line
 *   shows where the dragged one will land.
 * - Expects the pane's markup: `data-id` on `.space-tab`, `.folder` and `.bookmark-row`.
 *
 * Spec: docs/build-plan.md §7 (Phase 4).
 */

/** What to grab, what moves with it, and where it may be dropped. */
const KINDS = {
  bookmark: { handle: ".bookmark-link", item: ".bookmark-row", area: ".pane-body" },
  group: { handle: ".folder-toggle", item: ".folder", area: ".pane-body" },
  space: { handle: ".space-name", item: ".space-tab", area: ".space-bar" },
};

/**
 * @param {HTMLElement} root the `#bookmarks-pane` element
 * @param {(type: string, id: string, place: object) => void} onMove
 */
export function initReorder(root, onMove) {
  let dragged = null; // { type, el }
  let spot = null; // { el, edge, place }

  function showSpot(next) {
    spot?.el.removeAttribute("data-drop");
    spot = next;
    spot?.el.setAttribute("data-drop", spot.edge);
  }

  function findSpot(event) {
    const area = dragged && event.target.closest(KINDS[dragged.type].area);
    const found = area && spotAt(dragged.type, area, event.clientX, event.clientY);
    return found && found.el !== dragged.el ? found : null;
  }

  root.addEventListener("dragstart", (event) => {
    const type = Object.keys(KINDS).find((kind) => event.target.closest?.(KINDS[kind].handle));
    if (!type) return;
    dragged = { type, el: event.target.closest(KINDS[type].item) };
    event.dataTransfer.effectAllowed = "all"; // a link can still go to the tab strip
    dragged.el.setAttribute("data-dragging", "");
  });
  root.addEventListener("dragover", (event) => {
    showSpot(findSpot(event));
    if (!spot) return;
    event.preventDefault(); // allows the drop
    event.dataTransfer.dropEffect = "move";
  });
  root.addEventListener("dragleave", (event) => {
    if (!root.contains(event.relatedTarget)) showSpot(null);
  });
  root.addEventListener("drop", (event) => {
    const found = findSpot(event);
    if (!found) return;
    event.preventDefault();
    onMove(dragged.type, dragged.el.dataset.id, found.place);
    finish();
  });
  root.addEventListener("dragend", finish);

  function finish() {
    dragged?.el.removeAttribute("data-dragging");
    dragged = null;
    showSpot(null);
  }
}

function spotAt(type, area, x, y) {
  if (type === "space") return beside(nearest(area, ".space-tab", x, y), x, y, "across");
  const folder = nearest(area, ".folder", x, y);
  if (!folder) return null;
  if (type === "group") {
    const oneColumn = folder.offsetWidth * 2 > area.clientWidth;
    return beside(folder, x, y, oneColumn ? "down" : "across");
  }
  const row = nearest(folder, ".bookmark-row", x, y);
  return row ? beside(row, x, y, "down") : { el: folder, edge: "inside", place: { parentId: folder.dataset.id } };
}

/** Before or after an item, depending on which half of it the pointer is in. */
function beside(el, x, y, direction) {
  const box = el.getBoundingClientRect();
  const after = direction === "across" ? x > box.x + box.width / 2 : y > box.y + box.height / 2;
  const edge = direction === "across" ? (after ? "right" : "left") : after ? "bottom" : "top";
  return { el, edge, place: { besideId: el.dataset.id, after } };
}

function nearest(root, selector, x, y) {
  let best = null;
  let bestDistance = Infinity;
  for (const el of root.querySelectorAll(selector)) {
    if (!el.checkVisibility()) continue;
    const box = el.getBoundingClientRect();
    const dx = Math.max(box.left - x, 0, x - box.right);
    const dy = Math.max(box.top - y, 0, y - box.bottom);
    const distance = Math.hypot(dx, dy);
    if (distance < bestDistance) [best, bestDistance] = [el, distance];
  }
  return best;
}
