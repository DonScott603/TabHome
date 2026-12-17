/**
 * Text contrast, measured on the page as drawn: every piece of text against what is
 * really behind it, in both themes and in each state the page can be in. WCAG AA asks for
 * 4.5 : 1. Only Chrome, because the styles are the same in all three browsers.
 */

import { checkQuiet, launch, sleep, startSite } from "./lib/browser.mjs";
import { check, fail, finish } from "./lib/check.mjs";
import { sample, spaceNamed } from "./lib/sample-data.mjs";

const TEXT = 4.5;
const SHAPE = 3; // focus rings and the status dot

/** Runs in the page. Adds `contrast()`, which measures what is showing right now. */
function helpers() {
  window.wait = (ms) => new Promise((r) => setTimeout(r, ms));

  const canvas = new OffscreenCanvas(1, 1).getContext("2d", { willReadFrequently: true });
  const rgba = (color) => {
    canvas.clearRect(0, 0, 1, 1);
    canvas.fillStyle = color;
    canvas.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = canvas.getImageData(0, 0, 1, 1).data;
    return [r, g, b, a / 255];
  };
  const over = ([r, g, b, a], [R, G, B]) => [r * a + R * (1 - a), g * a + G * (1 - a), b * a + B * (1 - a), 1];
  const luminance = (color) => {
    const [r, g, b] = color.slice(0, 3).map((n) => {
      const v = n / 255;
      return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  window.ratio = (a, b) => {
    const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
    return (x + 0.05) / (y + 0.05);
  };

  /** The color behind an element at a point: whatever is under it, down to something solid. */
  window.behind = (el, x, y) => {
    const stack = document.elementsFromPoint(x, y);
    const from = stack.indexOf(el);
    if (from < 0) return null;
    const layers = [];
    for (const under of stack.slice(from)) {
      const layer = rgba(getComputedStyle(under).backgroundColor);
      if (layer[3]) layers.push(layer);
      if (layer[3] === 1) break;
    }
    return layers.reduceRight((below, layer) => over(layer, below), [255, 255, 255, 1]);
  };

  const name = (el) => el.tagName.toLowerCase() + (el.id ? `#${el.id}` : "") + [...el.classList].map((c) => `.${c}`).join("");

  /** `{ count, low }`: how many texts were measured, and the ones under `least`. */
  window.contrast = (least) => {
    const found = new Map();
    let count = 0;
    const measure = (el, color, box, label = "") => {
      const [x, y] = [box.x + Math.min(box.width / 2, 12), box.y + box.height / 2];
      const ground = behind(el, x, y);
      if (!ground) return; // scrolled out of view
      count++;
      const value = ratio(over(rgba(color), ground), ground);
      const key = `${name(el.closest(".tab-row, .closed-row, .folder-header, .bookmark-row") ?? el.parentElement)} ${name(el)}${label}`;
      if (value < least && !(found.get(key)?.value < value)) {
        found.set(key, { value: +value.toFixed(2), ground: ground.slice(0, 3).map(Math.round).join() });
      }
    };
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      const el = node.parentElement;
      if (!node.data.trim() || el.closest("script, style, .visually-hidden")) continue;
      if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      measure(el, getComputedStyle(el).color, range.getBoundingClientRect());
    }
    for (const input of document.querySelectorAll("input:is([type=text], [type=url], [type=search], :not([type]))")) {
      if (!input.checkVisibility()) continue;
      const empty = !input.value;
      if (empty && !input.placeholder) continue;
      measure(input, getComputedStyle(input, empty ? "::placeholder" : null).color, input.getBoundingClientRect());
    }
    return { count, low: [...found].map(([where, { value, ground }]) => `${value} ${where} on ${ground}`) };
  };
}

const base = await startSite();
const b = await launch("chrome");
const p = await b.open(b.newtab);
try {
  await p.ev(helpers);
  const media = (theme) =>
    p.send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-color-scheme", value: theme }],
    });
  const hover = async (expr) => {
    const [x, y] = await p.ev(
      `() => { const e = ${expr}; e.scrollIntoView({ block: "nearest" }); const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; }`,
    );
    await p.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    await sleep(60);
  };
  const away = () => p.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 1, y: 1 });
  const $ = (s) => `document.querySelector(${JSON.stringify(s)})`;
  const folder = (n) =>
    `[...document.querySelectorAll(".folder")].find((f) => f.querySelector(".folder-name").textContent === ${JSON.stringify(n)})`;
  const search = (text) =>
    p.ev(
      async (text) => {
        const f = document.querySelector("#filter");
        f.value = text;
        f.dispatchEvent(new Event("input"));
        await wait(250);
      },
      text,
    );
  const menu = (opener, pick) =>
    p.ev(
      `async () => { ${opener}.click(); await wait(120); ${pick ? `[...document.querySelectorAll("#popover .menu-item")].find((e) => e.textContent.startsWith(${JSON.stringify(pick)})).click(); await wait(200);` : ""} }`,
    );
  const closeMenu = () => p.ev(() => document.querySelector("#popover").hidePopover());

  // Every color of the sample at once, plus the kinds of folder it doesn't have.
  await p.ev(
    async (data, workshop, base) => {
      const now = new Date().toISOString();
      const add = (id, name, color, spaceId, order) =>
        data.groups.push({ id, name, color, spaceId, order, createdAt: now, updatedAt: now });
      const colors = [...new Set(data.groups.map((g) => g.color))];
      data.spaces.push({ id: "all", name: "Every color", order: 90, createdAt: now, updatedAt: now });
      data.spaces.push({ id: "none", name: "Empty", order: 91, createdAt: now, updatedAt: now });
      colors.forEach((color, i) => add(`c${i}`, `Color ${color}`, color, "all", i));
      add("n1", "Inbox", null, "all", 90);
      add("n2", "No color", null, "all", 91);
      add("n3", "Dark color", "#1f3a5f", "all", 92);
      data.bookmarks.push({ id: "bm", groupId: "n2", url: "https://x.example/", title: "One", order: 0, createdAt: now, updatedAt: now });
      await chrome.storage.local.set({ data, activeSpaceId: workshop });
      const ids = [];
      for (const u of ["/plain/shut", "/icon/shut2"]) ids.push((await chrome.tabs.create({ url: base + u, active: false })).id);
      for (const u of ["/icon/two", "/icon/two", "/plain/one"]) await chrome.tabs.create({ url: base + u, active: false });
      await chrome.tabs.create({ active: false }); // makes the active tab a duplicate
      await wait(1300);
      for (const id of ids) await chrome.tabs.remove(id);
      await wait(500);
    },
    sample,
    spaceNamed("Workshop").id,
    base,
  );
  const space = (id) =>
    p.ev(async (id) => {
      await chrome.storage.local.set({ activeSpaceId: id });
      await wait(250);
    }, id);

  for (const theme of ["light", "dark"]) {
    await media(theme);
    console.log("--", theme);
    const seen = async (state) => {
      const { count, low } = await p.ev((least) => contrast(least), TEXT);
      check(`${state}: text at least ${TEXT} : 1`, count > 0 && !low.length, low.length ? low : count);
    };

    await away();
    await seen("at rest");
    await hover($(".tab-row:not(:has([aria-current])) .tab-title"));
    await seen("tab row hovered");
    await hover($(".tab-row:has([aria-current]) .tab-title"));
    await seen("active tab hovered");
    await hover($(".tab-row:has([aria-current]) .tab-close"));
    await seen("its close button hovered");
    await hover($("#close-duplicates"));
    await seen("Close duplicates hovered");
    await hover($(".closed-row .closed-title"));
    await seen("closed tab hovered");
    await hover($(".bookmark-row .bookmark-title"));
    await seen("bookmark hovered");
    await hover($(".bookmark-row .icon-button"));
    await seen("its menu button hovered");
    await hover($("#new-folder"));
    await seen("floating bar hovered");
    await hover($(".space-name:not([aria-current])"));
    await seen("space hovered");

    await space("all");
    await hover(`${folder("Color #F55666")}.querySelector(".folder-menu")`);
    await seen("every folder color, menu hovered");
    await hover(`${folder("Dark color")}.querySelector(".folder-menu")`);
    await seen("dark folder, menu hovered");
    await hover($(".new-folder-card"));
    await seen("New folder card hovered");
    await away();

    await menu(`${folder("No color")}.querySelector(".folder-menu")`, "Delete");
    await hover($("#popover .menu-item"));
    await seen("folder menu, asking to confirm");
    await closeMenu();
    await menu(`${folder("No color")}.querySelector(".bookmark-row .icon-button")`, "Edit");
    await seen("edit form");
    await closeMenu();
    await menu(`${folder("No color")}.querySelector(".bookmark-row .icon-button")`, "Move");
    await seen("folder picker");
    await closeMenu();
    await menu(`${folder("Color #F55666")}.querySelector(".folder-menu")`, "Rename");
    await seen("renaming");
    await p.ev(() => document.activeElement.blur());

    await space("none");
    await hover($(".empty-state button"));
    await seen("empty space");
    await search("zzzz");
    await seen("no matches");
    await search("a");
    await seen("search");
    await search("");

    await p.ev(() => document.querySelector("#open-settings").click());
    await seen("settings");
    await hover($("#settings .change-file"));
    await seen("settings, button hovered");
    await p.screenshot(`settings-${theme}`);
    await p.ev(() => document.querySelector("#settings").hidePopover());

    const shapes = await p.ev(async () => {
      const style = (name) => getComputedStyle(document.documentElement).getPropertyValue(name);
      const probe = document.createElement("i");
      document.body.append(probe);
      const solid = (value) => {
        probe.style.color = value;
        return getComputedStyle(probe).color.match(/[\d.]+/g).map(Number);
      };
      const on = (color, grounds) =>
        grounds.map((g) => [`${color} on ${g}`, ratio(solid(style(color)), solid(style(g)))]);
      const all = [
        ...on("--accent", ["--bg", "--bg-side", "--bg-raised", "--bg-hover", "--bg-selected"]),
        ...["--ok", "--attention", "--error"].flatMap((dot) => on(dot, ["--bg-side"])),
        ...on("--muted", ["--bg", "--bg-raised"]), // edges of text fields, swatches, the Inbox
      ];
      probe.remove();
      return Object.fromEntries(all.map(([name, value]) => [name, +value.toFixed(2)]));
    });
    check(
      `focus ring, status dot and field edges at least ${SHAPE} : 1`,
      Object.values(shapes).every((value) => value >= SHAPE),
      shapes,
    );
    await space(spaceNamed("Workshop").id);
  }
  checkQuiet("chrome", [p]);
} catch (e) {
  fail(e);
}
await b.close();

finish();
