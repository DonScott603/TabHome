/** Narrow windows, the compact view, renaming with the mouse, and a very large import. */

import { checkQuiet, launch, sleep } from "./lib/browser.mjs";
import { check, finish } from "./lib/check.mjs";
import { sample } from "./lib/sample-data.mjs";

const b = await launch("chrome"),
  p = await b.open(b.newtab);
await p.ev(
  (data) =>
    chrome.storage.local.set({
      data,
      activeSpaceId: data.spaces.find((s) => s.name === "Workshop").id,
    }),
  sample,
);
await sleep(400);
const mouse = (type, x, y, n) =>
  p.send("Input.dispatchMouseEvent", {
    type,
    x,
    y,
    button: n ? "left" : "none",
    buttons: n,
    clickCount: n,
  });
await p.ev(() => {
  document.querySelector(".folder-menu").click();
  [...document.querySelectorAll("#popover .menu-item")]
    .find((e) => e.textContent === "Rename")
    .click();
});
await sleep(200);
const r = await p.ev(() => {
  const i = document.querySelector(".inline-input");
  i.setSelectionRange(0, 0);
  const q = i.getBoundingClientRect();
  return { x: q.x, y: q.y + q.height / 2, w: q.width };
});
await mouse("mouseMoved", r.x + 12, r.y, 0);
await mouse("mousePressed", r.x + 12, r.y, 1);
await mouse("mouseMoved", r.x + 60, r.y, 1);
await mouse("mouseMoved", r.x + 90, r.y, 1);
await mouse("mouseReleased", r.x + 90, r.y, 1);
check(
  "text can be selected with the mouse while renaming; no drag starts",
  await p.ev(() => {
    const i = document.activeElement;
    return (
      i.classList.contains("inline-input") &&
      i.selectionEnd - i.selectionStart > 2 &&
      !document.querySelector("[data-dragging]")
    );
  }),
);

await p.ev(() => document.activeElement.blur());

const sizes = (page) =>
  page.ev(() => {
    const heights = (s) => [
      ...new Set([...document.querySelectorAll(s)].map((e) => e.getBoundingClientRect().height)),
    ];
    const titles = [...document.querySelectorAll(".bookmark-title")];
    const pane = document.querySelector("#bookmarks-pane .pane-body");
    return {
      rows: heights(".bookmark-row, .tab-row").join(),
      n: titles.length,
      type: getComputedStyle(titles[0]).fontSize,
      lines: Math.max(...titles.map((t) => Math.round(t.clientHeight / parseFloat(getComputedStyle(t).lineHeight)))),
      sideways: pane.scrollWidth > pane.clientWidth,
      view: document.querySelector("#settings input:checked").value,
    };
  });
const ROOMY = { rows: "32", n: 96, type: "14px", lines: 1, sideways: false, view: "roomy" };
const COMPACT = { rows: "28", n: 96, type: "13px", lines: 1, sideways: false, view: "compact" };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const other = await b.open(b.newtab, { record: false });
const roomy = await sizes(p);
await p.ev(() => document.querySelector("#settings [value=compact]").click());
await sleep(300);
const compact = await sizes(p);
check("Compact view: 96 rows of 28 px and 13 px type, one line each", same(roomy, ROOMY) && same(compact, COMPACT), {
  roomy,
  compact,
});
check("another open page follows", same(await sizes(other), COMPACT));

await other.send("Page.enable");
await other.send("Page.addScriptToEvaluateOnNewDocument", {
  source: `new MutationObserver((_, o) => { const r = document.querySelector(".tab-row"); if (r) { window.__first = r.getBoundingClientRect().height; o.disconnect(); } }).observe(document, { childList: true, subtree: true });`,
});
const firsts = [];
for (let i = 0; i < 5; i++) {
  await other.send("Page.reload");
  await sleep(600);
  firsts.push(await other.ev(() => window.__first));
}
check("a new page opens compact, with no jump", firsts.every((h) => h === 28), firsts);
await p.screenshot("layout-compact");
await b.send("Target.closeTarget", { targetId: other.targetId });

await p.ev(() => document.querySelector("#settings [value=roomy]").click());
await sleep(300);
check("and back to roomy", same(await sizes(p), ROOMY));

for (const w of [720, 500]) {
  await p.send("Emulation.setDeviceMetricsOverride", {
    width: w,
    height: 800,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await sleep(250);
  const s = await p.ev(() => ({
    page: document.documentElement.scrollWidth <= innerWidth,
    filter: Math.round(document.querySelector("#filter").getBoundingClientRect().width),
    pane: (() => {
      const e = document.querySelector("#bookmarks-pane .pane-body");
      return e.scrollWidth <= e.clientWidth;
    })(),
  }));
  check(`${w} px wide: nothing scrolls sideways`, s.page && s.pane && s.filter > 150, s);

  await p.screenshot(`layout-${w}px`);

  const panel = await p.ev(() => {
    document.querySelector("#open-settings").click();
    const r = document.querySelector("#settings").getBoundingClientRect();
    document.querySelector("#settings").hidePopover();
    return [r.left, innerWidth - r.right, r.top, innerHeight - r.bottom].map(Math.round);
  });
  check(`${w} px wide: the settings panel fits`, panel.every((gap) => gap >= 0), panel);
}
await p.send("Emulation.clearDeviceMetricsOverride");
const big = await p.ev(async () => {
  const s = await import(chrome.runtime.getURL("newtab/browser-import.js")),
    sync = await import(chrome.runtime.getURL("newtab/sync.js"));
  const found = Array.from({ length: 3000 }, (_, i) => ({
    url: "https://big.example/" + i,
    title: "big " + i,
  }));
  const { data } = await chrome.storage.local.get("data");
  const id = data.spaces[0].id;
  const t = performance.now();
  await sync.mutate((d, now) => s.addImported(d, found, id, "Imported — Chrome", now));
  return {
    ms: Math.round(performance.now() - t),
    n: (await chrome.storage.local.get("data")).data.bookmarks.length,
  };
});
check("3,000 bookmarks import in one go", big.n === 3288 && big.ms < 3000, big);
checkQuiet("chrome", [p]);
await b.close();

finish();
