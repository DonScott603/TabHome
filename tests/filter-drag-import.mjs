/**
 * Filtering, getting around by keyboard, dragging things into order, and importing the
 * browser's own bookmarks. All three browsers share one file throughout.
 */

import { checkQuiet, LABEL, sleep, startSite } from "./lib/browser.mjs";
import { check, fail, finish } from "./lib/check.mjs";
import { sample, spaceNamed } from "./lib/sample-data.mjs";
import { FILE, readShared, schema as S, start } from "./lib/shared-file.mjs";

const KEY = {
  "/": 191,
  Enter: 13,
  Escape: 27,
  ArrowUp: 38,
  ArrowDown: 40,
  ArrowLeft: 37,
  ArrowRight: 39,
  x: 88,
  Tab: 9,
  " ": 32,
};
const base = await startSite();
const all = await Promise.all([start("chrome"), start("edge"), start("brave")]);
const spaceId = (name) => spaceNamed(name).id;

for (const x of all) {
  console.log("==", x.name);
  const b = x.browser;
  // The keeper is never reloaded, which keeps the dropped file's read access alive.
  x.keeper = await x.openTabHome();
  const p = (x.p = await x.openTabHome());

  const key = async (k) => {
    const text = k === "Enter" ? "\r" : k.length === 1 ? k : undefined;
    await p.send("Input.dispatchKeyEvent", {
      type: "keyDown",
      key: k,
      code: k === "x" ? "KeyX" : k,
      windowsVirtualKeyCode: KEY[k] ?? k.toUpperCase().charCodeAt(0),
      text,
    });
    await p.send("Input.dispatchKeyEvent", {
      type: "keyUp",
      key: k,
      windowsVirtualKeyCode: KEY[k],
    });
    await sleep(60);
  };
  const type = async (t) => {
    for (const c of t) await key(c);
    await sleep(120);
  };
  const at = (expr) =>
    p.ev(
      `() => { const e = ${expr}; if (!e) throw new Error("no element: " + ${JSON.stringify(expr)}); e.scrollIntoView({ block: "nearest" }); const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; }`,
    );
  const mouse = (type, x, y, n = 1) =>
    p.send("Input.dispatchMouseEvent", {
      type,
      x,
      y,
      button: n ? "left" : "none",
      buttons: n,
      clickCount: n,
    });
  const click = async (expr) => {
    const r = await at(expr);
    await mouse("mouseMoved", r.x + r.w / 2, r.y + r.h / 2, 0);
    await mouse("mousePressed", r.x + r.w / 2, r.y + r.h / 2);
    await mouse("mouseReleased", r.x + r.w / 2, r.y + r.h / 2);
    await sleep(250);
  };
  let intercepted;
  b.listeners.push((m) => {
    if (m.method === "Input.dragIntercepted" && m.sessionId === p.sessionId)
      intercepted = m.params.data;
  });
  // A real press-and-move, so the browser itself decides a drag has started.
  const drag = async (from, to, fx, fy, { peek } = {}) => {
    const a = await at(from);
    intercepted = null;
    const ax = a.x + Math.min(40, a.w / 2),
      ay = a.y + a.h / 2;
    await mouse("mouseMoved", ax, ay, 0);
    await mouse("mousePressed", ax, ay);
    await mouse("mouseMoved", ax + 6, ay + 6);
    await mouse("mouseMoved", ax + 12, ay + 10);
    await sleep(120);
    if (!intercepted) throw new Error("no drag started from " + from);
    const t = await p.ev(
      `() => { const r = (${to}).getBoundingClientRect(); return { x: r.x + r.width * ${fx}, y: r.y + r.height * ${fy} }; }`,
    );
    if (t.y > (await p.ev(() => innerHeight))) throw new Error("off screen, can't drop on " + to);
    for (const type of ["dragEnter", "dragOver", "dragOver"])
      await p.send("Input.dispatchDragEvent", { type, ...t, data: intercepted });
    await sleep(60);
    const mark = await p.ev(() => {
      const e = document.querySelector("[data-drop]");
      if (!e) return null;
      const r = e.getBoundingClientRect(),
        s = getComputedStyle(e, "::after"),
        side = {
          top: r.top + parseFloat(s.top),
          bottom: r.bottom - parseFloat(s.bottom),
          left: r.left + e.clientLeft + parseFloat(s.left),
          right: r.right - parseFloat(s.right),
        }[e.dataset.drop];
      return [
        e.className,
        e.dataset.drop,
        side === undefined ? null : Math.round(Math.abs(side - r[e.dataset.drop])),
      ];
    });
    if (peek) await p.screenshot(peek);
    await p.send("Input.dispatchDragEvent", { type: "drop", ...t, data: intercepted });
    await mouse("mouseReleased", t.x, t.y);
    await sleep(250);
    return mark;
  };
  const focus = () =>
    p.ev(
      () =>
        document.activeElement
          .closest(".tab-row, .bookmark-row")
          ?.querySelector(".tab-title, .bookmark-title").textContent ??
        document.activeElement.id ??
        document.activeElement.className,
    );
  // These three give the text of an expression that finds something on the page.
  const folderAt = (n) =>
      `[...document.querySelectorAll(".folder")].find((f) => f.querySelector(".folder-name").textContent === ${JSON.stringify(n)})`,
    rowAt = (n, i) => `${folderAt(n)}.querySelectorAll(".bookmark-row")[${i}]`,
    spaceAt = (n) =>
      `[...document.querySelectorAll(".space-name")].find((e) => e.textContent === ${JSON.stringify(n)})`,
    menuItem = (t) =>
      `[...document.querySelectorAll("#popover .menu-item")].find((e) => e.textContent.startsWith(${JSON.stringify(t)}))`;
  const folders = () =>
      p.ev(() => [...document.querySelectorAll(".folder-name")].map((e) => e.textContent)),
    spaces = () =>
      p.ev(() => [...document.querySelectorAll(".space-name")].map((e) => e.textContent)),
    marks = (n) =>
      p.ev(
        `() => [...${folderAt(n)}.querySelectorAll(".bookmark-title")].map((e) => e.textContent)`,
      );
  try {
    await p.send("Input.setInterceptDrags", { enabled: true });
    check(
      "empty and unlinked: invites linking the file",
      await p.ev(() => {
        const e = document.querySelector(".empty-state");
        return (
          /Link the file/.test(e.textContent) &&
          [...e.querySelectorAll("button")].map((q) => q.textContent).join() ===
            "Link file,New space"
        );
      }),
    );

    if (x === all[0]) {
      await p.pick(FILE);
      await x.keeper.pick(FILE);
      await click(`document.querySelector(".empty-state button")`);
      await sleep(500);
      check(
        "that button links it",
        (await p.stored()).bookmarks.length === 288 && /synced/.test((await p.bar()).text),
      );
    } else {
      for (const q of [p, x.keeper]) await q.pick(FILE);
      await p.click("#link-file");
    }
    await p.ev((id) => chrome.storage.local.set({ activeSpaceId: id }), spaceId("Workshop"));
    await sleep(250);
    const tabs = await p.ev(async (base) => {
      const ids = [];
      for (const n of [
        "/plain/alpha",
        "/plain/beta",
        "/plain/gamma",
        "/plain/delta",
        "/plain/Paint-tab",
      ])
        ids.push((await chrome.tabs.create({ url: base + n, active: false })).id);
      await wait(1500);
      return ids;
    }, base);
    const tabTitles = () =>
      p.ev(() => [...document.querySelectorAll(".tab-title")].map((e) => e.textContent));
    const self = await p.ev(async () => (await chrome.tabs.getCurrent()).id);

    console.log("-- filter, keys only");
    await key("/");
    check(
      "/ goes to the filter box",
      (await focus()) === "filter" &&
        (await p.ev(() => document.querySelector("#filter").value)) === "",
    );

    await type("paint");
    const f1 = await p.ev(() => ({
      tabs: [...document.querySelectorAll(".tab-title")].map((e) => e.textContent),
      head: document.querySelector(".window-heading").textContent,
      marks: document.querySelectorAll(".bookmark-row").length,
      folders: document.querySelectorAll(".folder").length,
    }));
    const lib = await p.stored(),
      inWorkshop = lib.groups.filter((g) => g.spaceId === spaceId("Workshop")),
      hit = (g, q) =>
        lib.bookmarks.filter(
          (m) =>
            m.groupId === g.id &&
            `${m.title} ${m.url.replace(/^https?:\/\/(www\.)?/i, "")} ${g.name}`
              .toLowerCase()
              .includes(q),
        );
    const want = inWorkshop.map((g) => hit(g, "paint").length);
    check(
      "typing filters tabs and the active space together",
      f1.tabs.join() === "Page /plain/Paint-tab" &&
        / 1 of \d+ tabs$/.test(f1.head) &&
        f1.marks === want.reduce((a, n) => a + n) &&
        f1.folders === want.filter(Boolean).length,
      f1,
    );

    await key("Escape");
    check(
      "Escape clears it, focus stays",
      (await focus()) === "filter" &&
        (await folders()).length === 9 &&
        (await p.ev(() => document.querySelector("#filter").value)) === "",
    );

    const only = lib.bookmarks.find((m) => {
      const g = lib.groups.find((q) => q.id === m.groupId);
      const w = m.title
        .split(/\W+/)
        .find((q) => q.length > 6)
        ?.toLowerCase();
      return (
        w &&
        g.spaceId === spaceId("Astronomy") &&
        !inWorkshop.some((q) => hit(q, w).length) &&
        (m.w = w)
      );
    });
    await type(only.w);
    check(
      "nothing here: says so and offers all spaces",
      (await p.ev(() => document.querySelector(".empty-state").textContent)) ===
        "No bookmarks in this space match.Search all spaces",
    );

    await key("Tab");
    await key(" "); // the All spaces box
    const f2 = await p.ev(() => ({
      on: document.querySelector("#all-spaces").checked,
      t: [...document.querySelectorAll(".bookmark-title")].map((e) => e.textContent),
      s: [...document.querySelectorAll(".folder-space")].map((e) => e.textContent),
    }));
    const tabWay = f2.on;
    if (!f2.on) {
      await click(`document.querySelector("#all-spaces")`);
      Object.assign(
        f2,
        await p.ev(() => ({
          t: [...document.querySelectorAll(".bookmark-title")].map((e) => e.textContent),
          s: [...document.querySelectorAll(".folder-space")].map((e) => e.textContent),
        })),
      );
    }
    check(
      "all spaces finds it and names the space",
      f2.t.includes(only.title) && f2.s.includes("Astronomy"),
      { word: only.w, tabWay, spaces: f2.s },
    );

    await click(spaceAt("Astronomy"));
    check(
      "choosing a space narrows to it",
      (await p.ev(
        () =>
          !document.querySelector("#all-spaces").checked &&
          document.querySelector(".space-name[aria-current]").textContent === "Astronomy" &&
          document.querySelectorAll(".folder-space:not(:empty)").length === 0,
      )) && (await p.ev(() => titles())).includes(only.title),
    );

    await click(spaceAt("Workshop"));
    await key("Escape");
    await p.ev(
      (id) => chrome.storage.local.set({ collapsedGroupIds: [id] }),
      inWorkshop.find((g) => g.name === "Finishes").id,
    );
    await sleep(200);
    await key("/");
    await type("shellac");
    check(
      "a match inside a collapsed folder shows",
      (await p.ev(() => titles())).some((t) => /Shellac/i.test(t)),
    );

    await key("Escape");
    check(
      "and the folder is collapsed again after",
      await p.ev(`() => ${folderAt("Finishes")}.querySelector(".bookmark-list").hidden`),
    );

    const speed = await p.ev(async () => {
      const f = document.querySelector("#filter"),
        runs = [];
      document.querySelector("#all-spaces").checked = true;
      for (const q of ["a", "", "e", "com", ""]) {
        f.value = q;
        const t = performance.now();
        const seen = new Promise((r) =>
          new MutationObserver((_, o) => {
            o.disconnect();
            r();
          }).observe(document.querySelector("#bookmarks-pane .pane-body"), {
            childList: true,
            subtree: true,
          }),
        );
        f.dispatchEvent(new Event("input"));
        await seen;
        document.body.getBoundingClientRect();
        runs.push(Math.round(performance.now() - t));
        await wait(150);
      }
      document.querySelector("#all-spaces").checked = false;
      f.dispatchEvent(new Event("input"));
      await wait(150);
      return runs;
    });
    check("a keystroke over all 288 bookmarks redraws quickly", Math.max(...speed) < 100, {
      ms: speed,
    });

    console.log("-- arrows, Enter, x");
    await key("/");
    await type("plain");
    await key("ArrowDown");
    const a1 = await focus();
    await key("ArrowDown");
    const a2 = await focus();
    await key("ArrowUp");
    await key("ArrowUp");
    check(
      "Down enters the list, Up leaves it",
      a1 === "Page /plain/alpha" && a2 === "Page /plain/beta" && (await focus()) === "filter",
      [a1, a2],
    );

    await key("Escape");
    await key("ArrowDown");
    await key("ArrowRight");
    const r1 = await focus();
    await key("ArrowDown");
    const r2 = await focus();
    await key("ArrowRight");
    const r3 = await focus();
    await key("ArrowLeft");
    await key("ArrowLeft");
    const r4 = await focus();
    const fn = await folders(),
      [ca, ep] = [await marks(fn[0]), await marks(fn[1])];
    check(
      "arrows cross the panes and columns as they look",
      ca.includes(r1) &&
        ca.indexOf(r2) === ca.indexOf(r1) + 1 &&
        ep.includes(r3) &&
        (await tabTitles()).includes(r4),
      [r1, r2, r3, r4],
    );

    await key("/");
    await type("plain/beta");
    await key("Enter");
    await sleep(400);
    check(
      "Enter in the box switches to the first match",
      await p.ev(async (id) => (await chrome.tabs.get(id)).active, tabs[1]),
    );

    await p.ev((id) => chrome.tabs.update(id, { active: true }), self);
    await sleep(300);
    await key("/");
    await type("plain");
    await key("ArrowDown");
    await key("x");
    await sleep(300);
    const x1 = await focus();
    await key("x");
    await sleep(300);
    const left = await p.ev(
      async (ids) =>
        (await chrome.tabs.query({}))
          .filter((t) => ids.includes(t.id))
          .map((t) => t.url.split("/").pop()),
      tabs,
    );
    check(
      "x closes the tab and moves to the next, twice in a row",
      x1 === "Page /plain/beta" &&
        left.join() === "gamma,delta,Paint-tab" &&
        (await focus()) === "Page /plain/gamma",
      [x1, left],
    );

    await key("Escape");
    await type("hinge");
    await key("x");
    check(
      "x typed in the box is just a letter",
      (await p.ev(() => document.querySelector("#filter").value)) === "hingex" &&
        (await p.ev(async () => (await chrome.tabs.query({})).length)) >= 4,
    );

    await key("Escape");
    await key("/");
    await type("hinge");
    const n0 = await p.ev(async () => (await chrome.tabs.query({})).length);
    await key("Enter");
    await sleep(900);
    const opened = await p.ev(async () =>
      (await chrome.tabs.query({})).map((t) => ({ id: t.id, u: t.url || t.pendingUrl })),
    );
    check(
      "Enter opens a bookmark when no tab matches",
      opened.length === n0 + 1 && opened.some((t) => /hinge/i.test(t.u)),
      opened.at(-1).u,
    );

    await p.ev(
      async (me, id) => {
        await chrome.tabs.remove(id);
        await chrome.tabs.update(me, { active: true });
      },
      self,
      opened.find((t) => /hinge/i.test(t.u))?.id,
    );
    await sleep(300);
    await key("Escape");
    await key("ArrowDown");
    await key("Tab");
    await key("Enter");
    await sleep(250);
    await key("ArrowDown");
    await key("ArrowDown");
    const m1 = await p.ev(() => [
      document.querySelector("#popover").matches(":popover-open"),
      document.activeElement.textContent,
    ]);
    await key("ArrowRight");
    const m2 = await p.ev(() => document.activeElement.className);
    check(
      "arrows work inside the save menu too",
      m1[0] && m1[1] === "Astronomy" && /picker-folder/.test(m2),
      [m1, m2],
    );

    await key("Escape");
    check(
      "Escape closes the menu first",
      !(await p.ev(() => document.querySelector("#popover").matches(":popover-open"))),
    );

    console.log("-- drag and drop");
    const c0 = await marks("Paint Suppliers");
    const line = await drag(
      rowAt("Paint Suppliers", 3) + `.querySelector("a")`,
      rowAt("Paint Suppliers", 1),
      0.5,
      0.2,
      { peek: "dragging-" + x.name },
    );
    check(
      "bookmark dragged up two places",
      (await marks("Paint Suppliers")).join() ===
        [c0[0], c0[3], c0[1], c0[2], ...c0.slice(4)].join() && line.join() === "bookmark-row,top,1",
      line,
    );

    const first = (await marks("Paint Suppliers"))[0];
    await drag(
      rowAt("Paint Suppliers", 0) + `.querySelector("a")`,
      rowAt("Timber Merchants", 1),
      0.5,
      0.8,
    );
    check(
      "into another folder, at the spot shown",
      (await marks("Timber Merchants"))[2] === first &&
        !(await marks("Paint Suppliers")).includes(first),
    );

    const finishes = `${folderAt("Finishes")}.querySelector(".folder-toggle")`;
    const moved = (await marks("Hand Tools"))[0];
    const line2 = await drag(rowAt("Hand Tools", 0) + `.querySelector("a")`, finishes, 0.5, 0.5);
    check(
      "onto a collapsed folder: goes inside, at the end",
      line2[1] === "inside" &&
        (await p.stored()).bookmarks
          .filter((m) => m.groupId === inWorkshop.find((g) => g.name === "Finishes").id)
          .sort((a, c) => a.order - c.order)
          .at(-1).title === moved,
    );

    const fo = await folders();
    const line3 = await drag(
      `${folderAt(fo[2])}.querySelector(".folder-toggle")`,
      folderAt(fo[0]),
      0.1,
      0.5,
    );
    check(
      "folder dragged to the front",
      (await folders()).join() === [fo[2], ...fo.filter((_, i) => i !== 2)].join() &&
        line3[1] === "left" &&
        line3[2] === 17, // midway across the 36 px between two folders
      line3,
    );

    const so = await spaces();
    const line4 = await drag(spaceAt("Other"), spaceAt("Astronomy"), 0.9, 0.5);
    check(
      "space dragged along the bar, active one unchanged",
      (await spaces()).join() ===
        [
          "Everyday",
          "Astronomy",
          "Other",
          ...so.filter((s) => !["Everyday", "Astronomy", "Other"].includes(s)),
        ].join() &&
        line4[1] === "right" &&
        line4[2] === 0 &&
        (await p.ev(() => document.querySelector(".space-name[aria-current]").textContent)) ===
          "Workshop",
      line4,
    );
    check(
      "no drag marks left behind",
      await p.ev(() => !document.querySelector("[data-drop], [data-dragging]")),
    );

    const seen = { f: await folders(), s: await spaces(), c: await marks("Paint Suppliers") };
    await sleep(2200);
    await p.reload();
    check(
      "order survives the sync and a reload",
      JSON.stringify({
        f: await folders(),
        s: await spaces(),
        c: await marks("Paint Suppliers"),
      }) === JSON.stringify(seen) &&
        S.listItems(readShared(), "group", spaceId("Workshop"))
          .map((g) => g.name)
          .join() === seen.f.join() &&
        S.listItems(readShared(), "space").every((s, i) => s.order === i),
    );

    for (const y of all.filter((y) => y.p && y !== x)) {
      await y.p.reload();
      await y.p.ev((id) => chrome.storage.local.set({ activeSpaceId: id }), spaceId("Workshop"));
      await sleep(300);
      check(
        `${y.name} shows the same order`,
        JSON.stringify(
          await y.p.ev(() =>
            [...document.querySelectorAll(".space-name, .folder-name")].map((e) => e.textContent),
          ),
        ) === JSON.stringify([...seen.s, ...seen.f]),
      );
    }

    console.log("-- import");
    const tag = x.name;
    await p.ev(
      async (tag, known) => {
        const mkd = (o) => chrome.bookmarks.create(o);
        const tree = await chrome.bookmarks.getTree();
        const bar = tree[0].children[0].id;
        await mkd({ parentId: bar, title: tag + " one", url: `https://${tag}.example/one` });
        const f = await mkd({ parentId: bar, title: "Work" });
        await mkd({
          parentId: f.id,
          title: tag + " nested",
          url: `https://${tag}.example/app#/view1`,
        });
        await mkd({
          parentId: f.id,
          title: tag + " other view",
          url: `https://${tag}.example/app#/view2`,
        });
        await mkd({ parentId: f.id, title: "twice", url: `https://www.${tag}.example/one/` });
        await mkd({ parentId: f.id, title: "known", url: known });
        await mkd({ parentId: f.id, title: "bookmarklet", url: "javascript:void 0" });
      },
      tag,
      sample.bookmarks[5].url,
    );
    const nat = () => p.ev(async () => JSON.stringify(await chrome.bookmarks.getTree()));
    const natBefore = await nat();
    await click(spaceAt("Personal"));
    const beforeImport = (await p.stored()).bookmarks.length;
    await click(`document.querySelector(".space-name[aria-current] ~ .space-menu")`);
    check(
      "offered in the space's menu under this browser's name",
      !!(await p.ev(`() => !!${menuItem(`Import ${LABEL[x.name]} bookmarks`)}`)),
    );

    await click(menuItem("Import"));
    const ask = await p.ev(() => document.querySelector("#popover .confirm")?.textContent);
    check(
      "asks first, with the number; nothing added yet",
      ask === "Import 3 bookmarks here?" && (await p.stored()).bookmarks.length === beforeImport,
      ask,
    );

    await click(menuItem("Import 3"));
    const folder = `Imported — ${LABEL[x.name]}`,
      im = await marks(folder);
    check(
      "imported flat, duplicates and bookmarklet left out",
      im.length === 3 &&
        [" one", " nested", " other view"].every((t) => im.includes(tag + t)) &&
        (await nat()) === natBefore,
      { im, bar: (await p.bar()).text },
    );

    await click(`document.querySelector(".space-name[aria-current] ~ .space-menu")`);
    await click(menuItem("Import"));
    check(
      "a second import finds nothing new",
      await p.ev(() => {
        const e = document.querySelector("#popover .confirm");
        return e.textContent === "Nothing new to import" && e.disabled;
      }),
    );

    await key("Escape");
    await click(`document.querySelector("#import-bookmarks")`);
    check(
      "the Import button goes straight to the count",
      (await p.ev(() => document.querySelector("#popover .confirm")?.textContent)) ===
        "Nothing new to import",
    );

    await key("Escape");
    await sleep(2000);
    check(
      "the import reached the file",
      readShared().groups.some((g) => g.name === folder && g.spaceId === spaceId("Personal")) &&
        readShared().bookmarks.filter((m) => m.title.startsWith(tag + " ")).length === 3,
    );

    await key("/");
    await p.ev(() => {
      document.querySelector("#filter").value = "";
    });
    await click(`document.querySelector("#new-folder")`);
    await type("a/x");
    check(
      "/ and x typed in a form are just letters",
      (await p.ev(() => document.activeElement.value)) === "a/x",
    );

    await key("Escape");
  } catch (e) {
    fail(e);
  }
}
for (let i = 0; i < 2; i++)
  for (const x of all) {
    await x.p.reload();
    await sleep(300);
  }
const ds = await Promise.all(all.map((x) => x.p.stored()));
check(
  "in the end all three browsers and the file are identical",
  ds.every((d) => S.sameData(d, readShared())) && readShared().bookmarks.length === 297,
  readShared().bookmarks.length,
);

for (const x of all) checkQuiet(x.name, x.pages);
await Promise.all(all.map((x) => x.browser.close()));

finish();
