/** The left pane: open tabs, as the browser has them, in every kind of change. */

import { BROWSERS, checkQuiet, launch, sleep, startSite } from "./lib/browser.mjs";
import { check, fail, finish } from "./lib/check.mjs";

const base = await startSite();

for (const name of BROWSERS) {
  const b = await launch(name);
  console.log("==", name);
  try {
    const p = await b.open(b.newtab);
    // Page-side helpers: what the pane shows vs. what the browser says.
    await p.ev(() => {
      window.wait = (ms) => new Promise((r) => setTimeout(r, ms));
      window.row = (id) => document.querySelector(`.tab-row[data-tab-id="${id}"]`);
      window.shown = () =>
        [...document.querySelectorAll(".window")].map((w) => ({
          head: [...w.querySelector("h2").children]
            .filter((e) => e.checkVisibility())
            .map((e) => e.textContent)
            .join(" · "),
          ids: [...w.querySelectorAll(".tab-row")].map((r) => +r.dataset.tabId),
        }));
      window.truth = async () => {
        const ws = (await chrome.windows.getAll({ populate: true, windowTypes: ["normal"] })).sort(
          (a, b) => a.id - b.id,
        );
        const here = (await chrome.tabs.getCurrent()).windowId;
        return ws.map((w, i) => ({
          head: `Window ${i + 1} · ${w.id === here ? "this window · " : ""}${w.tabs.length} ${w.tabs.length === 1 ? "tab" : "tabs"}`,
          ids: w.tabs.map((t) => t.id),
        }));
      };
      window.matches = async () => JSON.stringify(shown()) === JSON.stringify(await truth());
      window.latency = async (act, done) => {
        const t = performance.now();
        const x = await act();
        while (!done(x)) {
          if (performance.now() - t > 3000) return -1;
          await new Promise((r) => setTimeout(r, 5));
        }
        return Math.round(performance.now() - t);
      };
      window.badges = () =>
        [...document.querySelectorAll(".tab-row")]
          .filter((r) => !r.querySelector(".badge").hidden)
          .map((r) => [+r.dataset.tabId, r.querySelector(".badge").textContent]);
    });
    const click = async (sel) => {
      const q = await p.ev((s) => {
        const e = document.querySelector(s);
        e.scrollIntoView({ block: "center" });
        const r = e.getBoundingClientRect();
        return [r.x + r.width / 2, r.y + r.height / 2];
      }, sel);
      for (const type of ["mouseMoved", "mousePressed", "mouseReleased"])
        await p.send("Input.dispatchMouseEvent", {
          type,
          x: q[0],
          y: q[1],
          button: type === "mouseMoved" ? "none" : "left",
          clickCount: type === "mouseMoved" ? 0 : 1,
        });
    };

    const self = await p.ev(async () => (await chrome.tabs.getCurrent()).id);
    const ids = await p.ev(async (base) => {
      const here = [],
        there = [];
      for (let i = 0; i < 15; i++)
        here.push(
          (
            await chrome.tabs.create({
              url: `${base}/${i % 3 ? "icon" : "plain"}/a${i}${i === 5 ? "-with-a-very-long-title-that-should-be-cut-off-with-an-ellipsis-and-never-wrap" : ""}`,
              active: false,
            })
          ).id,
        );
      const w = await chrome.windows.create({ url: `${base}/icon/b0`, focused: false });
      there.push(w.tabs[0].id);
      for (let i = 1; i < 15; i++)
        there.push(
          (await chrome.tabs.create({ windowId: w.id, url: `${base}/icon/b${i}`, active: false }))
            .id,
        );
      await wait(2500);
      return { here, there, win: w.id };
    }, base);
    check(
      "list matches the browser, 2 windows",
      await p.ev(() => matches()),
      await p.ev(() => shown().map((w) => w.head)),
    );
    check(
      "no duplicate badges or button yet",
      await p.ev(() => badges().length === 0 && document.querySelector("#close-duplicates").hidden),
      await p.ev(() => badges()),
    );

    const look = await p.ev(
      ([icon, plain, long]) => {
        const r = (id) => {
          const e = row(id),
            i = e.querySelector("img");
          return {
            img: i ? [new URL(i.src).protocol, i.naturalWidth > 0] : null,
            glyph: i ? null : e.querySelector(".favicon").textContent,
            host: e.querySelector(".tab-host").textContent,
            h: e.getBoundingClientRect().height,
          };
        };
        const t = row(long).querySelector(".tab-title");
        return {
          icon: r(icon),
          plain: r(plain),
          truncated: t.scrollWidth > t.clientWidth,
          heights: [
            ...new Set(
              [...document.querySelectorAll(".tab-row")].map(
                (e) => e.getBoundingClientRect().height,
              ),
            ),
          ],
        };
      },
      [ids.here[1], ids.here[0], ids.here[5]],
    );
    check(
      "favicon shown when page has one",
      look.icon.img?.[1] && look.icon.img[0] === "chrome-extension:",
      look.icon,
    );
    check("letter glyph when page has none", look.plain.glyph === "1", look.plain);
    check(
      "rows 32 px high, long title cut off",
      look.truncated && look.heights.join() === "32",
      look.heights,
    );

    const q = await b.open(b.newtab, { record: false });
    await q.send("Page.enable"); // a second page, timed from navigation to a full list
    await q.send("Page.addScriptToEvaluateOnNewDocument", {
      source: `new MutationObserver((_, o) => { if (document.querySelector(".tab-row")) { window.__rows = performance.now(); window.__n = document.querySelectorAll(".tab-row").length; o.disconnect(); } }).observe(document, { childList: true, subtree: true });`,
    });
    const times = [];
    for (let i = 0; i < 20; i++) {
      await q.send("Page.reload");
      await sleep(700);
      times.push(await q.ev(() => [Math.round(window.__rows), window.__n]));
    }
    await b.send("Target.closeTarget", { targetId: q.targetId });
    await sleep(400);
    check(
      "full list within 100 ms of opening",
      times.every(([t, n]) => t < 100 && n === 33),
      times,
    );

    const lat = await p.ev(
      async ([base, win, victim]) => ({
        open: await latency(
          () => chrome.tabs.create({ windowId: win, url: `${base}/icon/new`, active: false }),
          (t) => row(t.id),
        ),
        close: await latency(
          () => chrome.tabs.remove(victim),
          () => !row(victim),
        ),
      }),
      [base, ids.win, ids.there[14]],
    );
    check(
      "open/close elsewhere shows within 200 ms",
      lat.open > 0 && lat.open <= 200 && lat.close > 0 && lat.close <= 200,
      lat,
    );
    check(
      "tab moved to another window",
      await p.ev(
        async ([id, win]) => {
          await chrome.tabs.move(id, { windowId: win, index: 0 });
          await wait(300);
          return matches();
        },
        [ids.here[14], ids.win],
      ),
    );
    check(
      "tab reordered in its window",
      await p.ev(async (id) => {
        await chrome.tabs.move(id, { index: 1 });
        await wait(300);
        return matches();
      }, ids.here[10]),
    );

    check(
      "rows and focus survive a re-render",
      await p.ev(
        async ([id, other]) => {
          const before = row(id),
            img = before.querySelector("img");
          before.querySelector(".tab-main").focus();
          await chrome.tabs.remove(other);
          await wait(300);
          return (
            row(id) === before &&
            before.querySelector("img") === img &&
            document.activeElement === before.querySelector(".tab-main") &&
            !row(other)
          );
        },
        [ids.here[4], ids.here[13]],
      ),
    );

    // Duplicates: fragment and trailing slash variants of b1, plus a second TabHome page older/newer.
    const dup = await p.ev(
      async ([base, win]) => {
        const a = (await chrome.tabs.create({ url: `${base}/icon/b1#part`, active: false })).id,
          c = (await chrome.tabs.create({ windowId: win, url: `${base}/icon/b1/`, active: false }))
            .id,
          h = (await chrome.tabs.create({ active: false })).id;
        await wait(2000);
        return {
          a,
          c,
          h,
          badges: badges(),
          button: !document.querySelector("#close-duplicates").hidden,
          close: getComputedStyle(row(a).querySelector(".tab-actions")).opacity,
        };
      },
      [base, ids.win],
    );
    const badge = Object.fromEntries(dup.badges);
    check(
      "badges on duplicates",
      badge[ids.there[1]] === "×3" &&
        badge[dup.a] === "×3" &&
        badge[dup.c] === "×3" &&
        badge[self] === "×2" &&
        badge[dup.h] === "×2" &&
        dup.badges.length === 5 &&
        dup.button,
      dup.badges,
    );
    check("close button hidden until hover", dup.close === "0");

    await p.ev(() => document.querySelector(".pane-body").scrollTo(0, 0));
    await p.screenshot(`tabs-${name}`);
    const ends = () =>
      p.ev((c) => {
        const actions = row(c).querySelector(".tab-actions");
        return {
          host: row(c).querySelector(".tab-host").checkVisibility(),
          buttons: getComputedStyle(actions).opacity === "1",
          clickable: getComputedStyle(actions).pointerEvents !== "none",
        };
      }, dup.c);
    const before = await ends();
    const [x, y] = await p.ev((c) => {
      row(c).scrollIntoView({ block: "center" });
      const r = row(c).getBoundingClientRect();
      return [r.x + 40, r.y + r.height / 2];
    }, dup.c);
    await p.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    const over = await ends();
    check(
      "hovering a row swaps its host for the buttons",
      before.host &&
        !before.buttons &&
        !before.clickable &&
        !over.host &&
        over.buttons &&
        over.clickable,
      { before, over },
    );
    await click(`.tab-row[data-tab-id="${dup.c}"] .tab-close`);
    await sleep(400);
    check(
      "click × closes that tab; badge drops to ×2",
      (await p.ev((c) => !row(c), dup.c)) &&
        (await p.ev(() => badges())).filter(([, t]) => t === "×2").length === 4,
    );
    check("# variant is badged", await p.ev((a) => !row(a).querySelector(".badge").hidden, dup.a));

    await p.ev(async (h) => {
      await chrome.tabs.remove(h);
      await wait(400);
    }, dup.h);
    check(
      "button hidden when badges are the only matches",
      await p.ev(() => badges().length === 2 && document.querySelector("#close-duplicates").hidden),
      await p.ev(() => badges()),
    );

    const exact = await p.ev(async (base) => {
      const u = `${base}/icon/b1`;
      const ids = [];
      for (const x of [u, u + "#part"])
        ids.push((await chrome.tabs.create({ url: x, active: false })).id);
      ids.push((await chrome.tabs.create({ active: false })).id);
      await wait(1500);
      return ids;
    }, base);
    check(
      "button back once exact copies exist",
      await p.ev(
        () =>
          badges().filter(([, t]) => t === "×4").length === 4 &&
          !document.querySelector("#close-duplicates").hidden,
      ),
      await p.ev(() => badges()),
    );
    const count = await p.ev(() => document.querySelector("#close-duplicates .pill").textContent);
    check("button says how many it would close", count === String(exact.length), count);

    await click("#close-duplicates");
    await sleep(500);
    const after = await p.ev(async () => ({
      ids: (await chrome.tabs.query({})).map((t) => t.id),
      badges: badges(),
      hidden: document.querySelector("#close-duplicates").hidden,
      ok: await matches(),
    }));
    check(
      "close duplicates: exact copies closed, oldest of each kept, # variant untouched",
      after.ids.includes(ids.there[1]) &&
        after.ids.includes(dup.a) &&
        after.ids.includes(self) &&
        exact.every((id) => !after.ids.includes(id)) &&
        after.badges.length === 2 &&
        after.badges.every(([, t]) => t === "×2") &&
        after.hidden &&
        after.ok,
      after.badges,
    );

    const older = await p.ev(
      async () => (await chrome.tabs.query({})).find((t) => t.url === "about:blank")?.id,
    );
    if (older) {
      // make a tab older than this page into a TabHome page: this page must still survive
      await p.ev(async (id) => {
        await chrome.tabs.update(id, { url: (await chrome.tabs.getCurrent()).url });
        await wait(1200);
      }, older);
      const b2 = Object.fromEntries(await p.ev(() => badges()));
      await click("#close-duplicates");
      await sleep(500);
      check(
        "the page you click on survives an older copy",
        b2[older] === "×2" && (await p.ev((o) => !row(o), older)),
      );
    }
    await click(`.tab-row[data-tab-id="${ids.there[3]}"] .tab-title`);
    await sleep(600);
    const act = await p.ev(
      async ([id, win]) => ({
        active: (await chrome.tabs.get(id)).active,
        focused: (await chrome.windows.getLastFocused()).id === win,
        marked: row(id).querySelector(".tab-main").getAttribute("aria-current"),
      }),
      [ids.there[3], ids.win],
    );
    check(
      "row click activates tab and focuses its window",
      act.active && act.focused && act.marked === "true",
      act,
    );

    const err = await p.ev(async (id) => {
      const r = row(id);
      r.dataset.tabId = "999999";
      r.querySelector(".tab-main").click();
      await wait(300);
      r.dataset.tabId = id;
      return document.querySelector("#status").textContent;
    }, ids.there[4]);
    check("failed action shows in status bar", /^Couldn't switch to that tab: /.test(err), err);
    check(
      "closing a whole window removes its section",
      await p.ev(async (win) => {
        const w = await chrome.windows.get(win, { populate: true });
        await chrome.tabs.remove(w.tabs.slice(1).map((t) => t.id));
        await wait(300);
        await chrome.windows.remove(win);
        await wait(500);
        return (await matches()) && shown().length === 1;
      }, ids.win),
    );

    checkQuiet(name, [p]);
  } catch (e) {
    fail(e);
  }
  await b.close();
}

finish();
