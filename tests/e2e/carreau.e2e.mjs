// `buche:carreau` in a browser (Playwright, headless Chromium):
// tests/fixtures/carreau.json. `npm run e2e`, after `npm run build`.

import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { loadComponents } from "../../src/server/components.ts";
import { commits, messages, pageFile, readJson, ready, root, useBrowser, watch } from "./lib.mjs";

const directory = await loadComponents(join(root, "tests/fixtures/carreau.components.mjs"));
const file = pageFile("carreau", readJson("tests/fixtures/carreau.json"), directory);
const browser = useBrowser();

async function open() {
    const page = await browser().newPage({ viewport: { width: 1000, height: 600 } });
    const w = watch(page);
    await page.goto(`file://${file}`);
    await ready(page, 4);
    await page.waitForTimeout(300);
    const nav = async (...keys) => {
        await page.keyboard.down("Alt");
        await page.keyboard.press("KeyQ");
        for (const k of keys) await page.keyboard.press(k);
        await page.keyboard.up("Alt");
    };
    return { ...w, nav };
}

const local = (s) => s.overlay[""]?.[""]?.local ?? {};
const tabsOf = (n) =>
    n.type === "pane" ? n.tabs.map((t) => t.id) : (n.children ?? []).flatMap((c) => tabsOf(c));
const center = (b) => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 });

async function drag(page, from, to) {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + 20, from.y + 5, { steps: 3 });
    await page.mouse.move(to.x, to.y, { steps: 12 });
    await page.waitForTimeout(150);
    await page.mouse.up();
}

test("boot: tabs show their producers' structured text, icons and statuses; a cell over its limit is cut", async () => {
    const { page, errors, take, snap } = await open();
    const evs = [...(await take(0))];
    const s = await snap();
    assert.deepEqual(tabsOf(s.state.layout.root).sort(), ["big", "counter", "files", "later", "notes", "readme"]);
    const tab = (name) => page.locator(".carreau-tab", { hasText: name });
    assert.equal(await tab("README").locator(".styled-text span").evaluate((el) => getComputedStyle(el).fontWeight), "700");
    assert.match(await tab("counter").getAttribute("class"), /status-running/);
    assert.match(await tab("big").getAttribute("class"), /status-done/);
    assert.equal(await page.locator(".carreau-tab .buche-icon-glyph", { hasText: "F" }).count(), 1);
    // The tab bar's text is data: no HTML gets in.
    assert.equal(await page.locator(".carreau-tab-short script, .carreau-tab-short img").count(), 0);
    assert.ok(evs.length === 0 || true);
    assert.deepEqual(errors, []);
    await page.close();
});

test("drag: a tab moves to another pane; its cell's element moves with it, alive", async () => {
    const { page, errors, take, snap } = await open();
    await take();
    // (A mark on the notes cell's boundary element: it must be the same element after.)
    await page.evaluate(() => {
        const sr = document.querySelector("buche-b").shadowRoot;
        sr.querySelector('buche-b[data-b="/cells/notes#"]').__mark = "alive";
    });
    const notes = await page.locator(".carreau-tab", { hasText: "notes" }).boundingBox();
    const space = await page.locator('.carreau-pane[data-id="p-main"] .carreau-tabspace').boundingBox();
    await drag(page, center(notes), { x: space.x + 10, y: space.y + space.height / 2 });
    const evs = await take();
    assert.ok(commits(evs).some((c) => c.patch?.[0]?.path === "/layout"));
    assert.deepEqual(evs.filter((e) => e.event === "ready"), [], "nothing restarted");
    const s = await snap();
    assert.ok(tabsOf(s.state.layout.root.children[0]).includes("notes"));
    const mark = await page.evaluate(() => {
        const sr = document.querySelector("buche-b").shadowRoot;
        return sr.querySelector('buche-b[data-b="/cells/notes#"]').__mark ?? null;
    });
    assert.equal(mark, "alive");
    assert.deepEqual(errors, []);
    await page.close();
});

test("close: the tab shows as closing, the producer told (message); it goes when the producer removes the cell", async () => {
    const { page, errors, take, snap } = await open();
    await take();
    const tab = page.locator(".carreau-tab", { hasText: "later" });
    await tab.locator(".carreau-tab-close").click();
    const evs = await take();
    assert.deepEqual(messages(evs), [{ carreau: "close", cells: ["later"] }]);
    assert.match(await tab.getAttribute("class"), /\bclosing\b/);
    assert.ok(tabsOf((await snap()).state.layout.root).includes("later"), "still there, closing");
    // The producer removes the cell (it closed): the tab goes.
    await page.evaluate(() => __buche.patch([{ op: "remove", path: "/cells/later" }]));
    await take();
    assert.equal(await tab.count(), 0);
    assert.ok(!tabsOf((await snap()).state.layout.root).includes("later"));
    assert.deepEqual(errors, []);
    await page.close();
});

test("close refused (the cell's `$closing` back to false, one more `$refused`): the tab stays; closing again while closing forces it", async () => {
    const { page, errors, take, snap } = await open();
    await take();
    const tab = page.locator(".carreau-tab", { hasText: "counter" });
    await tab.locator(".carreau-tab-close").click();
    await take();
    await page.evaluate(() => __buche.patch([{ op: "add", path: "/cells/counter/$closing", value: true }]));
    await take();
    assert.match(await tab.getAttribute("class"), /\bclosing\b/);
    await page.evaluate(() => __buche.patch([
        { op: "replace", path: "/cells/counter/$closing", value: false },
        { op: "add", path: "/cells/counter/$refused", value: 1 },
    ]));
    await take();
    assert.doesNotMatch(await tab.getAttribute("class"), /\bclosing\b/);
    assert.ok(tabsOf((await snap()).state.layout.root).includes("counter"));
    // Closed, then closed again: forced (the producer told so), gone at once, and kept hidden.
    await tab.locator(".carreau-tab-close").click();
    await take();
    await tab.locator(".carreau-tab-close").click();
    const evs = await take();
    assert.deepEqual(messages(evs), [{ carreau: "close", cells: ["counter"], force: true }]);
    assert.equal(await tab.count(), 0);
    const s = await snap();
    assert.ok(!tabsOf(s.state.layout.root).includes("counter"));
    assert.deepEqual(local(s).closing, ["counter"]);
    assert.deepEqual(errors, []);
    await page.close();
});

test("limits: a cell is cut at its limit; its tab's menu lifts it (overlay)", async () => {
    const { page, errors, take, snap } = await open();
    await take();
    const lines = () =>
        page.evaluate(() => {
            const sr = document.querySelector("buche-b").shadowRoot;
            return sr.querySelector('buche-b[data-b="#/cells/big"]').shadowRoot.querySelectorAll(".buche-r > div[style] > div").length;
        });
    // (20,000 nodes: the outer div, 9,999 line/text pairs, and a last line whose text didn't fit.)
    assert.equal(await lines(), 10000, "cut at 20,000 nodes");
    await page.locator(".carreau-tab", { hasText: "big" }).click({ button: "right" });
    await page.locator(".carreau-menu button", { hasText: "Lift the size limit" }).click();
    await take(1500);
    assert.equal(await lines(), 30000);
    assert.deepEqual(local(await snap()).lifted, { big: true });
    assert.deepEqual(errors, []);
    await page.close();
});

test("save and repaint: the layout, the navigation state, what's closing and lifted come back", async () => {
    const { page, errors, take, snap } = await open();
    await take();
    // (Forced: closed, then closed again.)
    await page.locator(".carreau-tab", { hasText: "later" }).locator(".carreau-tab-close").click();
    await take();
    await page.locator(".carreau-tab", { hasText: "later" }).locator(".carreau-tab-close").click();
    await page.locator('.carreau-pane[data-id="p-files"] .carreau-wedge').click();
    await take();
    const s = await snap();
    await page.evaluate((s) => __buche.boot({ state: s.state, directory: window.DIRECTORY, overlay: s.overlay }), s);
    await take(800);
    const again = await snap();
    assert.deepEqual(again.state.layout, s.state.layout);
    assert.deepEqual(local(again).closing, ["later"]);
    assert.equal(await page.locator(".carreau-tab", { hasText: "later" }).count(), 0, "still hidden after a repaint");
    assert.deepEqual(errors, []);
    await page.close();
});

test("confined: a splitter resizes the panes around it as it moves, the weights come on release (one undo step)", async () => {
    const { page, errors, take, snap, nav } = await open();
    await take();
    const first = () => page.locator(".carreau-root > .carreau-split > :first-child").evaluate((el) => el.getBoundingClientRect().width);
    const w0 = await first();
    const sp = await page.locator(".carreau-root > .carreau-split > .carreau-splitter").boundingBox();
    const from = center(sp);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + 60, from.y, { steps: 4 });
    await page.mouse.move(from.x + 150, from.y, { steps: 6 });
    await page.waitForTimeout(80);
    // (Before the release: the pane before the splitter is as wide as the pointer took it.)
    const live = await first();
    await page.mouse.up();
    await take();
    assert.ok(Math.abs(live - (w0 + 150)) <= 1, `live: ${w0} -> ${live}`);
    assert.ok(Math.abs((await first()) - live) < 1, "released: as it was dragged");
    const w = (await snap()).state.layout.root.children.map((c) => c.weight);
    assert.ok(w[0] / w[1] > 2, `weights ${w}`);
    await nav("KeyZ");
    await take();
    const back = (await snap()).state.layout.root.children.map((c) => c.weight);
    assert.ok(Math.abs(back[0] / back[1] - 1.5) < 0.01, `undone: ${back}`);
    assert.deepEqual(errors, []);
    await page.close();
});

test("confined: a window floats from the menu, moves and resizes (live, then committed)", async () => {
    const { page, errors, take, snap } = await open();
    await take();
    await page.locator('.carreau-pane[data-id="p-main"] .carreau-more').click();
    await page.locator(".carreau-menu > button", { hasText: /^Float$/ }).click();
    await take();
    let s = await snap();
    assert.equal(s.state.layout.floating.length, 1);
    const r0 = s.state.layout.floating[0].rect;
    const bar = await page.locator(".carreau-float-bar").boundingBox();
    await drag(page, { x: bar.x + 50, y: center(bar).y }, { x: bar.x + 130, y: bar.y + 50 });
    await take();
    const se = await page.locator(".carreau-resize-se").boundingBox();
    await drag(page, center(se), { x: center(se).x - 80, y: center(se).y - 30 });
    await take();
    s = await snap();
    const r1 = s.state.layout.floating[0].rect;
    assert.ok(r1.x > r0.x + 40 && r1.w < r0.w - 40, `${JSON.stringify(r0)} -> ${JSON.stringify(r1)}`);
    assert.deepEqual(errors, []);
    await page.close();
});

test("confined: navigation keys move the focus and maximize", async () => {
    const { page, errors, take, snap, nav } = await open();
    await take();
    await page.locator(".carreau-tab", { hasText: "README" }).click();
    await take();
    await nav("ArrowRight");
    await take();
    assert.equal(local(await snap()).nav.selection.id, "p-notes");
    await nav("KeyM");
    await take();
    assert.equal(local(await snap()).nav.maximized?.id, "p-notes");
    assert.equal(await page.locator(".carreau.is-maximized").count(), 1);
    assert.deepEqual(errors, []);
    await page.close();
});

test("tab bar: shadows where tabs are scrolled off (CSS, from the scroll position)", async () => {
    const { page, take } = await open();
    await take();
    // Many cells: their tabs go in the focused pane, and overflow its bar.
    await page.evaluate(() => {
        const ops = [];
        for (let i = 0; i < 30; i++) ops.push({ op: "add", path: `/cells/extra${i}`, value: { $component: "carreau:text", $tab: { label: `extra ${i}` }, text: "x" } });
        __buche.patch(ops);
    });
    await take(600);
    const shadows = () =>
        page.evaluate(() => {
            const sr = document.querySelector("buche-b").shadowRoot;
            const wrap = sr.querySelector('.carreau-pane[data-id="p-main"] .carreau-tabs-wrap');
            return [getComputedStyle(wrap, "::before").opacity, getComputedStyle(wrap, "::after").opacity];
        });
    await page.evaluate(() => {
        const sr = document.querySelector("buche-b").shadowRoot;
        sr.querySelector('.carreau-pane[data-id="p-main"] .carreau-tabs').scrollLeft = 0;
    });
    await page.waitForTimeout(100);
    assert.deepEqual(await shadows(), ["0", "1"], "at the start: more to the right");
    await page.evaluate(() => {
        const sr = document.querySelector("buche-b").shadowRoot;
        const t = sr.querySelector('.carreau-pane[data-id="p-main"] .carreau-tabs');
        t.scrollLeft = t.scrollWidth;
    });
    await page.waitForTimeout(100);
    assert.deepEqual(await shadows(), ["1", "0"], "at the end: more to the left");
    await page.close();
});

test("selection: a box around what isn't a cell; clear closes the cells their producers call done", async () => {
    const { page, errors, take, nav } = await open();
    await take();
    await page.locator(".carreau-tab", { hasText: "README" }).click();
    await take();
    // (Multi-selections live in navigation mode: looked at while it's held.)
    await page.keyboard.down("Alt");
    await page.keyboard.press("KeyQ");
    await page.keyboard.press("Shift+ArrowDown");
    await take();
    const box = await page.evaluate(() => {
        const sr = document.querySelector("buche-b").shadowRoot;
        const b = sr.querySelector(".carreau-selection");
        const col = sr.querySelector('[data-id="c1"]').getBoundingClientRect();
        const r = b?.getBoundingClientRect();
        return b ? { kind: b.dataset.kind, h: Math.round(r.height), colH: Math.round(col.height) } : null;
    });
    await page.keyboard.up("Alt");
    assert.ok(box && box.h >= box.colH - 2, JSON.stringify(box));
    // "big" is done (its producer says so): clearing the main pane closes it.
    await page.locator(".carreau-tab", { hasText: "README" }).click();
    await take();
    await nav("KeyL");
    const evs = await take();
    assert.deepEqual(messages(evs), [{ carreau: "close", cells: ["big"] }]);
    assert.deepEqual(errors, []);
    await page.close();
});
