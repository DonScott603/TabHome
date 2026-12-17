/** The right pane, by mouse and keyboard: making, editing, moving and deleting things. */

import { BROWSERS, checkQuiet, launch, sleep, startSite } from "./lib/browser.mjs";
import { check, fail, finish } from "./lib/check.mjs";
import { sample } from "./lib/sample-data.mjs";

const byOrder = (a, b) => a.order - b.order;
const expected = [...sample.spaces].sort(byOrder).map((s) => ({
  name: s.name,
  folders: sample.groups
    .filter((g) => g.spaceId === s.id)
    .sort(byOrder)
    .map((g) => ({
      name: g.name,
      color: g.color,
      marks: sample.bookmarks
        .filter((b) => b.groupId === g.id)
        .sort(byOrder)
        .map((b) => [b.title, b.url]),
    })),
}));
const base = await startSite();

for (const name of BROWSERS) {
  const b = await launch(name);
  console.log("==", name);
  try {
    const p = await b.open(b.newtab);
    const setup = () =>
      p.ev(() => {
        window.wait = (ms) => new Promise((r) => setTimeout(r, ms));
        window.stored = async () => (await chrome.storage.local.get("data")).data;
        window.hex = (c) => {
          const cv = new OffscreenCanvas(1, 1).getContext("2d");
          cv.fillStyle = c;
          cv.fillRect(0, 0, 1, 1);
          return (
            "#" +
            [...cv.getImageData(0, 0, 1, 1).data]
              .slice(0, 3)
              .map((n) => n.toString(16).padStart(2, "0"))
              .join("")
          );
        };
        window.folder = (n) =>
          [...document.querySelectorAll(".folder")].find(
            (f) => f.querySelector(".folder-name").textContent === n,
          );
        window.spaces = () =>
          [...document.querySelectorAll(".space-name")].map((e) => e.textContent);
        window.marks = (n) =>
          [...folder(n).querySelectorAll(".bookmark-title")].map((e) => e.textContent);
        window.open_ = () => document.querySelector("#popover").matches(":popover-open");
        window.status_ = () => document.querySelector("#status").textContent;
      });
    await p.send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-color-scheme", value: "dark" }],
    });
    await setup();
    // find = page-side expression returning an element
    const click = async (find) => {
      const [x, y] = await p.ev(
        `() => { const e = ${find}; if (!e) throw new Error("nothing to click: " + ${JSON.stringify(find)}); e.scrollIntoView({ block: "nearest" }); const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; }`,
      );
      for (const [type, n] of [
        ["mouseMoved", 0],
        ["mousePressed", 1],
        ["mouseReleased", 1],
      ])
        await p.send("Input.dispatchMouseEvent", {
          type,
          x,
          y,
          button: n ? "left" : "none",
          clickCount: n,
        });
      await sleep(250);
    };
    const type = (text) => p.send("Input.insertText", { text });
    const key = async (k, code) => {
      for (const t of ["keyDown", "keyUp"])
        await p.send("Input.dispatchKeyEvent", {
          type: t,
          key: k,
          code: k,
          windowsVirtualKeyCode: code,
          ...(k === "Enter" && t === "keyDown" ? { text: "\r" } : {}),
        });
      await sleep(250);
    };
    const enter = () => key("Enter", 13),
      esc = () => key("Escape", 27);
    const $ = (s) => `document.querySelector(${JSON.stringify(s)})`,
      item = (t) =>
        `[...document.querySelectorAll("#popover .menu-item")].find((e) => e.textContent.startsWith(${JSON.stringify(t)}))`;

    // From nothing: the empty state leads to a first space and folder.
    check(
      "empty start invites a first space",
      await p.ev(
        () =>
          document
            .querySelector(".empty-state")
            .textContent.match(/^No (spaces|bookmarks here) yet/) !== null &&
          !document.querySelector("#new-folder").checkVisibility(),
      ),
    );

    await click($("#new-space"));
    check(
      "+ opens the form, focused",
      await p.ev(() => open_() && document.activeElement.name === "name"),
    );

    await click($("#new-space"));
    check("clicking + again closes it", !(await p.ev(() => open_())));

    await click(
      '[...document.querySelectorAll(".empty-state button")].find((e) => e.textContent === "New space")',
    );
    await type("   ");
    await enter();
    check("blank name refused", await p.ev(async () => !(await stored())));

    await p.ev(() => {
      document.activeElement.value = "";
    });
    await type("Alpha");
    await enter();
    const first = await p.ev(async () => {
      const seen = () => [spaces().join(), document.querySelector(".empty-state")?.textContent];
      const right = ([names, text]) => names === "Alpha" && !!text?.startsWith("No folders");
      for (let i = 0; i < 40 && !right(seen()); i++) await wait(50); // a first write can stall
      return { ok: right(seen()), seen: seen() };
    });
    check("space created and shown", first.ok, first.seen);

    // The sample library: every space, folder, color and bookmark in the right order.
    await p.ev((data) => chrome.storage.local.set({ data }), sample);
    await sleep(400);
    const got = await p.ev(async () => {
      const out = [];
      for (const t of [...document.querySelectorAll(".space-name")]) {
        t.click();
        await wait(250);
        out.push({
          name: t.textContent,
          folders: [...document.querySelectorAll(".folder")].map((f) => ({
            name: f.querySelector(".folder-name").textContent,
            bar: hex(getComputedStyle(f.querySelector(".folder-header")).backgroundColor),
            marks: [...f.querySelectorAll(".bookmark-link")].map((a) => [
              a.querySelector(".bookmark-title").textContent,
              a.getAttribute("href"),
            ]),
          })),
        });
      }
      return out;
    });
    check(
      "7 spaces, folders and 288 bookmarks match the stored data exactly",
      JSON.stringify(got) ===
        JSON.stringify(
          expected.map((s) => ({
            name: s.name,
            folders: s.folders.map((f) => ({
              name: f.name,
              bar: f.color.toLowerCase(),
              marks: f.marks,
            })),
          })),
        ),
      {
        spaces: got.length,
        folders: got.flatMap((s) => s.folders).length,
        bookmarks: got.flatMap((s) => s.folders).flatMap((f) => f.marks).length,
      },
    );

    // The sample has the real library's kind of colors, all pale. The others are for a color
    // that only a hand-edited file could hold.
    const inks = await p.ev(async (colors) => {
      const { inkOn } = await import(chrome.runtime.getURL("newtab/util.js"));
      const light = (c) => {
        const [r, g, b] = [1, 3, 5].map((i) => {
          const v = parseInt(c.slice(i, i + 2), 16) / 255;
          return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05;
      };
      const ratio = (a, b) => Math.max(light(a) / light(b), light(b) / light(a));
      const bar = document.querySelector(".folder-header");
      return {
        low: colors.filter((c) => ratio(c, inkOn(c)) < 4.5),
        dark: [inkOn("#1f3a5f"), inkOn("#000000")],
        other: inkOn("#abc"),
        shown: hex(getComputedStyle(bar.querySelector(".folder-name")).color),
      };
    }, [...new Set(sample.groups.map((g) => g.color))]);
    check(
      "folder titles readable on every color; white on dark ones",
      !inks.low.length &&
        inks.dark.join() === "#ffffff,#ffffff" &&
        inks.other === "#1f2328" &&
        inks.shown === "#1f2328",
      inks,
    );

    const dense = await p.ev(async () => {
      const go = (n) =>
        [...document.querySelectorAll(".space-name")].find((e) => e.textContent === n).click();
      const runs = [];
      let longest = 0;
      const po = new PerformanceObserver((l) =>
        l.getEntries().forEach((e) => (longest = Math.max(longest, e.duration))),
      );
      po.observe({ type: "longtask" });
      for (let i = 0; i < 5; i++) {
        go("Astronomy");
        await wait(200);
        const t = performance.now();
        go("Workshop");
        while (document.querySelectorAll(".folder").length !== 9)
          await new Promise(requestAnimationFrame);
        document.body.getBoundingClientRect();
        runs.push(Math.round(performance.now() - t));
        await wait(150);
      }
      const rows = [...document.querySelectorAll(".bookmark-row")];
      return {
        runs,
        longest,
        rows: rows.length,
        heights: [...new Set(rows.map((r) => r.getBoundingClientRect().height))],
        wrapped: [...document.querySelectorAll(".bookmark-title")].filter(
          (t) => t.getClientRects().length > 1 || t.clientHeight > 22,
        ).length,
        sideways:
          document.querySelector("#bookmarks-pane .pane-body").scrollWidth >
          document.querySelector("#bookmarks-pane .pane-body").clientWidth,
      };
    });
    check(
      "Workshop: 96 rows of 32 px, nothing wraps, quick to draw",
      dense.rows === 96 &&
        dense.heights.join() === "32" &&
        !dense.wrapped &&
        !dense.sideways &&
        Math.max(...dense.runs) < 100,
      dense,
    );

    // The acceptance walk: create space, folder, save three tabs, rename, delete.
    await click($("#new-space"));
    await type("Beta");
    await enter();
    await click($("#new-folder"));
    await type("Reading");
    await click(`document.querySelectorAll("#popover .swatch")[5]`);
    await click(`document.querySelector("#popover .submit-button")`);
    check(
      "space and colored folder created",
      await p.ev(
        () =>
          spaces().at(-1) === "Beta" &&
          hex(getComputedStyle(folder("Reading").querySelector(".folder-header")).backgroundColor) ===
            "#95cfff" &&
          !folder("Reading").querySelector(".folder-hint").hidden,
      ),
    );

    const tabs = await p.ev(async (base) => {
      const ids = [];
      for (const x of ["/icon/one#frag", "/plain/two/", "/icon/three?q=1"])
        ids.push((await chrome.tabs.create({ url: base + x, active: false })).id);
      await wait(1500);
      return ids;
    }, base);
    for (const id of tabs) {
      await click(`document.querySelector('.tab-row[data-tab-id="${id}"] .tab-save')`);
      await click(item("Reading"));
    }
    check(
      "three tabs saved, addresses untouched",
      JSON.stringify(
        await p.ev(() =>
          [...folder("Reading").querySelectorAll("a")].map((a) => a.getAttribute("href")),
        ),
      ) ===
        JSON.stringify([`${base}/icon/one#frag`, `${base}/plain/two/`, `${base}/icon/three?q=1`]),
      await p.ev(() => status_()),
    );

    await sleep(400);
    check(
      "saved icons: real one when known, letter otherwise",
      JSON.stringify(
        await p.ev(() =>
          [...folder("Reading").querySelectorAll(".favicon")].map((f) => {
            const i = f.querySelector("img");
            return i ? i.src.slice(0, 5) + (i.naturalWidth > 0) : f.textContent;
          }),
        ),
      ) === '["blob:true","1","blob:true"]',
    );

    await click(`folder("Reading").querySelector(".folder-menu")`);
    await click(item("Rename"));
    await p.ev(async () => {
      await chrome.storage.local.set({ collapsedGroupIds: ["poke"] });
      await wait(200);
    });
    check(
      "rename field survives a background re-render",
      await p.ev(() => document.activeElement.classList.contains("inline-input")),
    );

    await type("Nope");
    await esc();
    check("Escape cancels a rename", await p.ev(() => !!folder("Reading")));

    await click(`folder("Reading").querySelector(".folder-menu")`);
    await click(item("Rename"));
    await type("Read later");
    await enter();
    check("folder renamed", await p.ev(() => !!folder("Read later") && !folder("Reading")));

    await click($(".space-name[aria-current] ~ .space-menu"));
    await click(item("Rename"));
    await type("Gamma");
    await enter();
    check("space renamed", await p.ev(() => spaces().at(-1) === "Gamma"));

    const MENU = 0,
      DELETE = 1;
    const row = (f, i, act) =>
      `folder(${JSON.stringify(f)}).querySelectorAll(".bookmark-row")[${i}].querySelectorAll(".icon-button")[${act}]`;
    await click(row("Read later", 0, MENU));
    await click(item("Edit"));
    await type("Edited title");
    await enter();
    check("bookmark edited", (await p.ev(() => marks("Read later")))[0] === "Edited title");

    await click(row("Read later", 0, MENU));
    await click(item("Edit"));
    await click(`document.querySelector('#popover [name=url]')`);
    await p.ev(() => document.activeElement.select());
    await type("not a url");
    await enter();
    check("bad address refused", await p.ev(() => open_()));

    await esc();
    await click($(".new-folder-card"));
    await type("Other folder");
    await enter();
    check(
      "the New folder card makes one and stays last",
      await p.ev(
        () =>
          !!folder("Other folder") &&
          document.querySelector(".folder-grid").lastElementChild.className === "new-folder-card",
      ),
    );

    await click(row("Read later", 0, MENU));
    await click(item("Move"));
    check(
      "move list greys out the current folder",
      await p.ev(
        () =>
          [...document.querySelectorAll("#popover .picker-folder:disabled")]
            .map((e) => e.textContent)
            .join() === "Read later",
      ),
    );

    await click(item("Other folder"));
    check(
      "bookmark moved",
      await p.ev(
        () => marks("Other folder").join() === "Edited title" && marks("Read later").length === 2,
      ),
    );

    await click(`folder("Other folder").querySelector(".folder-toggle")`);
    check(
      "folder collapses",
      await p.ev(() => folder("Other folder").querySelector(".bookmark-list").hidden),
    );

    await click(row("Read later", 0, DELETE));
    check(
      "bookmark deleted with a tombstone",
      await p.ev(
        async () => marks("Read later").length === 1 && (await stored()).tombstones.length === 1,
      ),
    );

    const before = await p.ev(async () => chrome.storage.local.get(null));
    await p.send("Page.reload");
    await sleep(1200);
    await setup();
    check(
      "everything survives a reload",
      (await p.ev(
        () =>
          spaces().at(-1) === "Gamma" &&
          document.querySelector(".space-name[aria-current]").textContent === "Gamma" &&
          folder("Other folder").querySelector(".bookmark-list").hidden &&
          marks("Read later").length === 1,
      )) &&
        JSON.stringify(before) ===
          JSON.stringify(await p.ev(async () => chrome.storage.local.get(null))),
    );

    await click(`folder("Read later").querySelector(".folder-menu")`);
    await click(item("Delete"));
    const ask = await p.ev(() => document.querySelector("#popover .confirm")?.textContent);
    check(
      "deleting a full folder asks first",
      ask === "Delete with 1 bookmark?" && (await p.ev(() => !!folder("Read later"))),
      ask,
    );

    await click(item("Delete with"));
    check(
      "folder gone; it and its bookmark have tombstones",
      await p.ev(async () => {
        const d = await stored();
        return (
          !folder("Read later") &&
          d.tombstones
            .map((t) => t.type)
            .sort()
            .join() === "bookmark,bookmark,group" &&
          d.groups.every((g) => g.name !== "Read later")
        );
      }),
    );

    await p.ev(() =>
      [...document.querySelectorAll(".space-name")]
        .find((e) => e.textContent === "Workshop")
        .click(),
    );
    await sleep(300);
    await click($(".space-name[aria-current] ~ .space-menu"));
    await click(item("Delete"));
    const ask2 = await p.ev(() => document.querySelector("#popover .confirm").textContent);
    await click(item("Delete with"));
    check(
      "deleting Workshop cascades to 9 folders and 96 bookmarks",
      ask2 === "Delete with 9 folders and 96 bookmarks?" &&
        (await p.ev(async () => {
          const d = await stored(),
            n = (t) => d.tombstones.filter((x) => x.type === t).length;
          const g = new Set(d.groups.map((x) => x.id)),
            s = new Set(d.spaces.map((x) => x.id));
          return (
            n("space") === 1 &&
            n("group") === 10 &&
            n("bookmark") === 98 &&
            d.groups.every((x) => s.has(x.spaceId)) &&
            d.bookmarks.every((x) => g.has(x.groupId)) &&
            spaces()[0] === "Everyday" &&
            document.querySelector(".space-name").ariaCurrent === "true"
          );
        })),
    );

    // Two pages of the same browser changing data at once.
    const q = await b.open(b.newtab);
    const many = (tag) =>
      `async () => { const { mutate } = await import(chrome.runtime.getURL("newtab/sync.js")), { addItem } = await import(chrome.runtime.getURL("newtab/schema.js")); await Promise.all(Array.from({ length: 25 }, (_, i) => mutate((d, now) => addItem(d, "space", { id: "${tag}" + i, name: "${tag}" + i }, now)))); }`;
    const n0 = await p.ev(async () => (await stored()).spaces.length);
    await Promise.all([p.ev(many("p")), q.ev(many("q"))]);
    await sleep(400);
    check(
      "50 changes from two open pages: none lost, both pages agree",
      (await p.ev(async () => (await stored()).spaces.length)) === n0 + 50 &&
        (await p.ev(() => document.querySelectorAll(".space-tab").length)) === n0 + 50 &&
        (await q.ev(() => document.querySelectorAll(".space-tab").length)) === n0 + 50,
    );

    // Opening bookmarks, including an address a link can't reach, and a failure.
    await p.ev(async () => {
      const { mutate } = await import(chrome.runtime.getURL("newtab/sync.js"));
      const d = await stored();
      window.gid = d.groups.find((g) => g.name === "Other folder").id;
      await mutate((x) => ({
        ...x,
        bookmarks: [
          ...x.bookmarks,
          ...["chrome://version/", "bogus:nowhere"].map((url, i) => ({
            id: "o" + i,
            url,
            title: url,
            groupId: gid,
            order: 50 + i,
            createdAt: x.updatedAt,
            updatedAt: x.updatedAt,
          })),
        ],
      }));
      await chrome.storage.local.set({
        activeSpaceId: d.spaces.find((s) => s.name === "Gamma").id,
        collapsedGroupIds: [],
      });
      await wait(300);
    });
    const count = () =>
      p.ev(async () => (await chrome.tabs.query({})).map((t) => t.url || t.pendingUrl));
    const c0 = (await count()).length;
    await click(`folder("Other folder").querySelectorAll("a")[0]`);
    await sleep(700);
    await click(`folder("Other folder").querySelectorAll("a")[1]`);
    await sleep(700);
    const c2 = await count();
    check(
      "bookmarks open in new tabs, browser pages too",
      c2.length === c0 + 2 &&
        c2.filter((u) => u.startsWith(`${base}/icon/one`)).length === 2 &&
        c2.some((u) => /^(chrome|edge|brave):\/\/version/.test(u)),
      c2.slice(-2),
    );

    const gone = await p.ev(async () => {
      const { mutate } = await import(chrome.runtime.getURL("newtab/sync.js")),
        { addItem } = await import(chrome.runtime.getURL("newtab/schema.js"));
      return mutate((d, now) => addItem(d, "bookmark", { id: "z", groupId: "gone" }, now)).catch(
        (e) => e.message,
      );
    });
    check(
      "saving into a deleted folder fails cleanly",
      gone === "that folder no longer exists",
      gone,
    );

    checkQuiet(name, [p, q]);
  } catch (e) {
    fail(e);
  }
  await b.close();
}

finish();
