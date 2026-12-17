/** The recently closed tabs at the end of the left pane: listing, reopening, searching. */

import { timeAgo } from "../newtab/util.js";
import { BROWSERS, checkQuiet, launch, sleep, startSite } from "./lib/browser.mjs";
import { check, fail, finish } from "./lib/check.mjs";
import { sample, spaceNamed } from "./lib/sample-data.mjs";

const minutes = [0, 0.9, 1, 59.5, 60, 119, 23 * 60, 24 * 60, 80 * 60];
const labels = minutes.map((n) => timeAgo(Date.now() - n * 60_000)).join(" ");
check("how long ago", labels === "now now 1m 59m 1h 1h 23h 1d 3d", labels);

const base = await startSite();

for (const name of BROWSERS) {
  const b = await launch(name);
  console.log("==", name);
  try {
    const p = await b.open(b.newtab);
    const setup = () =>
      p.ev(() => {
        window.wait = (ms) => new Promise((r) => setTimeout(r, ms));
        window.until = async (done) => {
          for (let i = 0; i < 60 && !(await done()); i++) await wait(50);
          return !!(await done());
        };
        window.box = () => document.querySelector(".recently-closed");
        window.recent = () =>
          [...document.querySelectorAll(".closed-row")]
            .filter((e) => e.checkVisibility())
            .map((e) => e.querySelector(".closed-title").textContent);
        window.openTab = async (url, more) =>
          (await chrome.tabs.create({ url, active: false, ...more })).id;
        window.search = async (text) => {
          const f = document.querySelector("#filter");
          f.focus();
          f.value = text;
          f.dispatchEvent(new Event("input"));
          await wait(300);
        };
        window.here = async () => {
          await chrome.tabs.update((await chrome.tabs.getCurrent()).id, { active: true });
          await wait(300);
        };
      });
    await setup();
    const key = async (k, code) => {
      for (const type of ["keyDown", "keyUp"])
        await p.send("Input.dispatchKeyEvent", {
          type,
          key: k,
          code: k,
          windowsVirtualKeyCode: code,
          ...(type === "keyDown" && k === "Enter" ? { text: "\r" } : {}),
        });
      await sleep(80);
    };
    const click = async (expr) => {
      const [x, y] = await p.ev(
        `() => { const e = ${expr}; e.scrollIntoView({ block: "center" }); const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; }`,
      );
      for (const type of ["mouseMoved", "mousePressed", "mouseReleased"])
        await p.send("Input.dispatchMouseEvent", {
          type,
          x,
          y,
          button: type === "mouseMoved" ? "none" : "left",
          clickCount: type === "mouseMoved" ? 0 : 1,
        });
      await sleep(400);
    };
    const row = (title) =>
      `[...document.querySelectorAll(".closed-row")].find((e) => e.querySelector(".closed-title").textContent === ${JSON.stringify(title)})`;

    check("nothing closed yet: no section", await p.ev(() => box().hidden));

    const listed = await p.ev(async (base) => {
      const ids = [];
      for (const u of ["/icon/one", "/plain/two", "/plain/three"]) ids.push(await openTab(base + u));
      await wait(1500);
      for (const id of ids) {
        await chrome.tabs.remove(id);
        await wait(150);
      }
      await until(() => recent().length === 3);
      await wait(300);
      const rows = [...document.querySelectorAll(".closed-row")];
      return {
        titles: recent(),
        icons: rows.map((r) => r.querySelector(".favicon img")?.src.slice(0, 5) ?? r.querySelector(".favicon").textContent),
        ago: [...new Set(rows.map((r) => r.querySelector(".closed-ago").textContent))],
        last: document.querySelector("#tabs-pane .pane-body").lastElementChild === box(),
      };
    }, base);
    check(
      "closed tabs listed at the end, newest first, with icon and time",
      listed.titles.join() === "Page /plain/three,Page /plain/two,Page /icon/one" &&
        listed.icons.join() === "1,1,blob:" &&
        listed.ago.join() === "now" &&
        listed.last,
      listed,
    );

    // From another window, after moving on to a second page.
    const far = await p.ev(async (base) => {
      const w = await chrome.windows.create({ url: base + "/plain/stays", focused: false });
      const id = await openTab(base + "/plain/first", { windowId: w.id });
      await wait(900);
      await chrome.tabs.update(id, { url: base + "/plain/second" });
      await wait(900);
      await chrome.tabs.remove(id);
      await until(() => recent()[0] === "Page /plain/second");
      return w.id;
    }, base);
    await click(row("Page /plain/second"));
    await sleep(700);
    const back = await p.ev(async () => {
      const [tab] = (await chrome.tabs.query({})).filter((t) => t.title === "Page /plain/second");
      const focused = (await chrome.windows.getLastFocused()).id;
      if (!tab) return {};
      await chrome.tabs.goBack(tab.id);
      await wait(700);
      return { tab, focused, before: (await chrome.tabs.get(tab.id)).url, gone: await until(() => !recent().includes("Page /plain/second")) };
    });
    check(
      "a click reopens the tab where it was, with its history, and takes it off the list",
      back.tab?.active &&
        back.tab.windowId === far &&
        back.focused === far &&
        back.before === base + "/plain/first" &&
        back.gone,
      { window: [back.tab?.windowId, far, back.focused], before: back.before, gone: back.gone },
    );

    await p.ev(async (win) => {
      await chrome.windows.remove(win);
      await chrome.windows.update((await chrome.tabs.getCurrent()).windowId, { focused: true });
      await here();
    }, far);
    const win = await p.ev(async (base) => {
      const w = await chrome.windows.create({
        url: [base + "/plain/w1", base + "/plain/w2"],
        focused: false,
      });
      await wait(1500);
      await chrome.windows.remove(w.id);
      await until(() => recent().includes("Page /plain/w2"));
      return recent();
    }, base);
    check(
      "a closed window is listed as its tabs",
      win[0] === "Page /plain/w1" && win[1] === "Page /plain/w2",
      win,
    );

    const many = await p.ev(async (base) => {
      const ids = [];
      for (let i = 1; i <= 9; i++) ids.push(await openTab(`${base}/plain/many${i}`));
      await wait(1500);
      for (const id of ids) await chrome.tabs.remove(id);
      await until(() => recent()[0] === "Page /plain/many9");
      return recent();
    }, base);
    check(
      "ten at most",
      many.length === 10 && many[0] === "Page /plain/many9" && !many.includes("Page /icon/one"),
      many,
    );

    await click(`document.querySelector(".closed-toggle")`);
    const collapsed = await p.ev(() => recent().length === 0 && !box().hidden);
    await p.send("Page.reload");
    await sleep(1200);
    await setup();
    check(
      "collapses, and stays collapsed after a reload",
      collapsed && (await p.ev(() => recent().length === 0 && !box().hidden)),
    );

    await p.ev(async (data, id) => {
      await chrome.storage.local.set({ data, activeSpaceId: id });
      await wait(300);
    }, sample, spaceNamed("Workshop").id);
    const found = await p.ev(async () => {
      await search("icon/one");
      const older = recent();
      await search("zzzz");
      const none = box().hidden;
      await search("");
      return { older, none, after: recent() };
    });
    check(
      "a search finds older ones too, even collapsed; no match, no section",
      found.older.join() === "Page /icon/one" && found.none && !found.after.length,
      found,
    );

    await click(`document.querySelector(".closed-toggle")`);
    check("opens again", await p.ev(() => until(() => recent().length === 10)));

    // One closed tab and several bookmarks match "hinge": Enter still means the bookmark.
    const n0 = await p.ev(async (base) => {
      const id = await openTab(base + "/plain/hinge");
      await wait(900);
      await chrome.tabs.remove(id);
      await until(() => recent()[0] === "Page /plain/hinge");
      await search("hinge");
      return { shown: recent(), tabs: (await chrome.tabs.query({})).length };
    }, base);
    await key("ArrowDown", 40);
    const down = await p.ev(() => document.activeElement.className);
    await p.ev(() => document.querySelector("#filter").focus());
    await key("Enter", 13);
    await sleep(900);
    const opened = await p.ev(async () => {
      const tabs = await chrome.tabs.query({});
      await here();
      return { n: tabs.length, closedStill: await until(() => recent().includes("Page /plain/hinge")) };
    });
    check(
      "Enter and Down pick a bookmark before a closed tab",
      n0.shown.join() === "Page /plain/hinge" &&
        down === "bookmark-link" &&
        opened.n === n0.tabs + 1 &&
        opened.closedStill,
      { n0, down, opened },
    );

    await p.ev(() => search("plain/hinge"));
    await key("Enter", 13);
    await sleep(900);
    check(
      "Enter reopens a closed tab when nothing else matches",
      await p.ev(async () =>
        (await chrome.tabs.query({})).some((t) => t.title === "Page /plain/hinge"),
      ),
    );

    // The last open tab is right above the list.
    await p.ev(async (base) => {
      await here();
      await search("");
      const self = await chrome.tabs.getCurrent();
      const others = (await chrome.tabs.query({})).filter((t) => t.id !== self.id);
      await chrome.tabs.remove(others.map((t) => t.id));
      await openTab(base + "/plain/last");
      await until(() => document.querySelectorAll(".tab-row").length === 2);
      await wait(600);
      [...document.querySelectorAll(".tab-main")].at(-1).focus();
    }, base);
    await key("ArrowDown", 40);
    const into = await p.ev(() => document.activeElement.className);
    await key("ArrowUp", 38);
    await key("x", 88);
    await sleep(500);
    const after = await p.ev(async () => ({
      tabs: (await chrome.tabs.query({})).length,
      focus: document.activeElement.className,
      top: recent()[0],
    }));
    check(
      "arrows go on into the list; x stays with the open tabs",
      into === "closed-main" &&
        after.tabs === 1 &&
        after.focus === "tab-main" &&
        after.top === "Page /plain/last",
      { into, after },
    );

    await p.screenshot(`recently-closed-${name}`);
    checkQuiet(name, [p]);
  } catch (e) {
    fail(e);
  }
  await b.close();
}

finish();
