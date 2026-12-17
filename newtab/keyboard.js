/**
 * @file keyboard.js: using the page without a mouse.
 *
 * Contract
 * - `/` goes to the filter box, ready for a new search. Enter there opens the first match:
 *   an open tab, or else a bookmark, or else a recently closed tab. Down moves to it.
 *   Escape clears the filter.
 * - Arrow keys move between rows the way they look on screen, across both panes. In an
 *   open menu they move between its items instead. Enter then works by itself, because
 *   every row is a real button or link.
 * - `x` closes the tab whose row has the focus, and moves on to the next one.
 * - Keys typed into any other field are left alone.
 * - Holds no data and draws nothing; it only moves focus and clicks what is there.
 *
 * Spec: docs/build-plan.md §6 (Keyboard).
 */

const ROW_KINDS = [".tab-row", ".bookmark-row", ".closed-row"]; // in the order Enter tries them
const ROWS = ROW_KINDS.join();
const MENU_ITEMS = ".menu-item:not(:disabled)";
const ARROWS = ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"];

/**
 * @param {HTMLInputElement} filterBox
 * @param {{ clearFilter: () => void, filterShown: () => Promise<void> }} filter
 *   `filterShown` resolves once the panes show what is typed in the box
 */
export function initKeyboard(filterBox, { clearFilter, filterShown }) {
  document.addEventListener("keydown", async (event) => {
    const { key, target } = event;
    if (event.ctrlKey || event.altKey || event.metaKey || event.isComposing) return;
    const inFilter = target === filterBox;
    if (!inFilter && target.matches("input:not([type=checkbox]), textarea")) return;
    const menu = document.querySelector(":popover-open");

    if (ARROWS.includes(key)) {
      if (inFilter && key !== "ArrowDown") return; // moving the cursor
      const next = inFilter ? firstRow() : findNext(key, menu) ?? (key === "ArrowUp" && !menu && filterBox);
      if (!next) return;
      event.preventDefault();
      focusRow(next);
    } else if (menu) {
      return; // the rest is for the page behind it
    } else if (key === "/" && !(inFilter && isPartlyTyped(filterBox))) {
      event.preventDefault();
      filterBox.focus();
      filterBox.select();
    } else if (key === "Escape" && filterBox.value) {
      event.preventDefault();
      clearFilter();
      filterBox.focus();
    } else if (key === "Enter" && inFilter && filterBox.value.trim()) {
      await filterShown(); // it may still be catching up with the last letter
      const first = firstRow();
      if (first) mainControl(first).click();
      filterBox.select(); // so the next search replaces this one
    } else if (key === "x") {
      const row = target.closest(".tab-row");
      if (!row) return;
      const tabRows = visible(".tab-row");
      const next = neighbour(tabRows, row, "ArrowDown") ?? neighbour(tabRows, row, "ArrowUp");
      if (next) focusRow(next);
      row.querySelector(".tab-close").click();
    }
  });
}

/** Whether a key would add to what is in the field, rather than start or replace it. */
function isPartlyTyped(field) {
  return field.selectionStart > 0 || field.selectionEnd < field.value.length;
}

/** The row or menu item an arrow key leads to; the first one if none has the focus yet. */
function findNext(key, menu) {
  const rows = visible(menu ? MENU_ITEMS : ROWS, menu ?? document);
  const focused = document.activeElement;
  const started = menu ? menu.contains(focused) : focused !== document.body && !focused.closest(".search-box");
  if (!started) return menu ? rows[0] : firstRow();
  return neighbour(rows, focused.closest(ROWS) ?? focused, key);
}

function firstRow() {
  return ROW_KINDS.map((kind) => visible(kind)[0]).find(Boolean);
}

/**
 * Nearest row in a direction. Up and Down stay in the same column; Left and Right go to
 * the next column, at the height closest to this one.
 */
function neighbour(rows, from, key) {
  const here = from.getBoundingClientRect();
  const vertical = key === "ArrowUp" || key === "ArrowDown";
  const sign = key === "ArrowDown" || key === "ArrowRight" ? 1 : -1;
  let best;
  for (const row of rows) {
    const there = row.getBoundingClientRect();
    const sameColumn = there.left < here.right && here.left < there.right;
    const ahead = sign * (vertical ? there.top - here.top : there.left - here.left);
    if (sameColumn !== vertical || ahead <= 0) continue;
    const aside = vertical ? 0 : Math.abs(there.top - here.top);
    if (!best || ahead < best.ahead || (ahead === best.ahead && aside < best.aside)) {
      best = { row, ahead, aside };
    }
  }
  return best?.row;
}

function visible(selector, root = document) {
  return [...root.querySelectorAll(selector)].filter((el) => el.checkVisibility());
}

function mainControl(row) {
  return row.querySelector(".tab-main, .bookmark-link, .closed-main") ?? row;
}

function focusRow(row) {
  mainControl(row).focus({ preventScroll: true });
  row.scrollIntoView({ block: "nearest" });
}
