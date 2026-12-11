// `buche:table` in a browser (Playwright, headless Chromium): tests/fixtures/table.json.
// `npm run e2e`, after `npm run build`.

import assert from "node:assert/strict";
import { test } from "node:test";
import { commits, messages, pageFile, readJson, ready, useBrowser, watch } from "./lib.mjs";

const example = readJson("tests/fixtures/table.json");
const file = pageFile("table");
const browser = useBrowser();

async function open(state = example, overlay = {}, directory = {}) {
    const ctx = await browser().newContext({ viewport: { width: 900, height: 600 }, permissions: ["clipboard-read", "clipboard-write"] });
    const page = await ctx.newPage();
    const { errors, take, snap } = watch(page, { takeMs: 200 });
    await page.goto(`file://${file}`);
    await page.evaluate(([s, o, d]) => __buche.boot({ state: s, directory: d, overlay: o }), [state, overlay, directory]);
    await ready(page);
    const names = () => page.locator(NAME).allTextContents();
    const local = async () => (await snap()).overlay[""]?.[""]?.local ?? {};
    const press = async (...keys) => {
        for (const k of keys) await page.keyboard.press(k);
        await page.waitForTimeout(120);
    };
    if (await page.locator(".tbl").count()) await page.locator(".tbl").focus();
    return { page, errors, take, snap, names, local, press };
}

const NAME = "tbody td[data-at^='d:'][data-at$=':0']";

test("table: draws the rows; sorts by a header (overlay)", async () => {
    const { page, errors, names, local, press } = await open();
    assert.deepEqual(await names(), ["buche", "coquille", "carreau", "ovld", "buche"]);
    assert.equal(await page.locator(".swatch").count(), 4);
    await press("ArrowDown"); // (row 1: coquille)
    await page.locator("th", { hasText: "Stars" }).click();
    await page.waitForTimeout(150);
    assert.deepEqual(await names(), ["buche", "coquille", "buche", "carreau", "ovld"]);
    assert.deepEqual((await local()).sort, { key: "stars", dir: 1 });
    await page.locator("th", { hasText: "Stars" }).click();
    await page.waitForTimeout(150);
    assert.deepEqual(await names(), ["ovld", "carreau", "buche", "coquille", "buche"]);
    await page.locator("th", { hasText: "Stars" }).click();
    await page.waitForTimeout(150);
    assert.deepEqual(await names(), ["buche", "coquille", "carreau", "ovld", "buche"]);
    assert.deepEqual(errors, []);
});

test("table: the cursor moves, by row and by cell; shift extends; marks with x go to the overlay", async () => {
    const { page, local, press } = await open();
    assert.equal(await page.locator("tr.row-cur").count(), 1);
    await press("ArrowRight");
    assert.equal(await page.locator("td.cur").textContent(), "buche");
    await press("ArrowRight", "ArrowDown");
    assert.equal(await page.locator("td.cur").textContent(), "Python");
    await press("Shift+ArrowDown", "Shift+ArrowRight");
    assert.equal(await page.locator("td.sel").count(), 4);
    await press("Escape");
    assert.equal(await page.locator("td.sel").count(), 1);
    // (The cursor is where the focus ended: carreau.)
    await press("x", "ArrowDown", "x");
    assert.deepEqual((await local()).marks, ["@c", "@d"]);
    assert.equal(await page.locator("tr.marked").count(), 2);
    await page.locator(NAME).nth(4).click({ modifiers: ["Meta"] });
    await page.waitForTimeout(150);
    assert.deepEqual((await local()).marks.sort(), ["@c", "@d", "@e"]);
    await press("Escape");
    assert.deepEqual((await local()).marks, []);
    await press("Meta+a");
    assert.equal((await local()).marks.length, 5);
    assert.match(await page.locator("th .dot").getAttribute("class"), /all/);
});

test("table: edits a cell in place (Enter), a number parsed; Escape cancels", async () => {
    const { page, take, snap, press } = await open();
    await take(0);
    await press("ArrowRight", "ArrowRight", "ArrowRight"); // stars, row 0
    await press("Enter");
    const input = page.locator(".cell-input");
    assert.equal(await input.inputValue(), "12");
    assert.ok(await input.evaluate((el) => el.matches(":focus")));
    await input.fill("13");
    await press("Enter");
    const evs = await take();
    assert.deepEqual(commits(evs).map((c) => c.patch).filter(Boolean), [[{ op: "replace", path: "/rows/0/stars", value: 13 }]]);
    assert.equal((await snap()).state.rows[0].stars, 13);
    assert.equal(await page.locator(".cell-input").count(), 0);
    assert.ok(await page.locator(".tbl").evaluate((el) => el.matches(":focus")));
    // Escape: nothing changes.
    await press("Enter");
    await page.locator(".cell-input").fill("99");
    await press("Escape");
    assert.equal((await snap()).state.rows[0].stars, 13);
    // Double-click, Tab to the next editable cell.
    await page.locator("td", { hasText: "coquille" }).dblclick();
    await page.waitForTimeout(150);
    await page.locator(".cell-input").fill("shell");
    await press("Tab");
    assert.equal(await page.locator(".cell-input").inputValue(), "Python");
    await press("Escape");
    assert.equal((await snap()).state.rows[1].name, "shell");
});

test("table: + inserts a row and edits it; left empty, it goes; Backspace removes (marking first)", async () => {
    const { page, snap, press } = await open();
    await press("+");
    let s = await snap();
    assert.equal(s.state.rows.length, 6);
    assert.deepEqual(s.state.rows[1], { name: null, lang: null, stars: null, color: null });
    assert.equal(await page.locator(".cell-input").count(), 1);
    await press("Enter"); // (empty: it goes)
    s = await snap();
    assert.equal(s.state.rows.length, 5);
    // (The cursor stayed at the gone row's place: the next goes under it.)
    await press("+");
    await page.locator(".cell-input").fill("new");
    await press("Enter");
    s = await snap();
    assert.equal(s.state.rows[2].name, "new");
    // Backspace on an unmarked row: marks it (blinks); again: removes it.
    await press("Backspace");
    assert.equal((await snap()).state.rows.length, 6);
    assert.equal(await page.locator("tr.marked").count(), 1);
    await press("Backspace");
    s = await snap();
    assert.equal(s.state.rows.length, 5);
    assert.ok(!s.state.rows.some((r) => r.name === "new"));
    // The row's × button.
    await page.locator("tbody tr").nth(0).hover();
    await page.locator("tbody tr").nth(0).locator(".row-x").click();
    await page.waitForTimeout(150);
    assert.deepEqual((await snap()).state.rows.map((r) => r.name), ["coquille", "carreau", "ovld", "buche"]);
    // The gutter's +, at a gap.
    await page.locator("tbody tr").nth(1).hover();
    await page.locator("tbody tr").nth(1).locator(".plus").click();
    await page.waitForTimeout(150);
    await page.locator(".cell-input").fill("gap");
    await press("Enter");
    assert.deepEqual((await snap()).state.rows.map((r) => r.name), ["coquille", "carreau", "gap", "ovld", "buche"]);
});

test("table: Alt+arrows move rows (the shown order becomes the state's: the sort goes)", async () => {
    const { page, snap, local, names, press } = await open();
    await page.locator("th", { hasText: "Stars" }).click();
    await page.waitForTimeout(150);
    await page.locator(".tbl").focus();
    // (From the header: the top gap, then the rows.)
    await press("ArrowDown", "ArrowDown", "ArrowDown", "ArrowDown", "Alt+ArrowUp");
    assert.deepEqual(await names(), ["buche", "buche", "coquille", "carreau", "ovld"]);
    assert.deepEqual((await snap()).state.rows.map((r) => r.name), ["buche", "buche", "coquille", "carreau", "ovld"]);
    assert.equal((await local()).sort, null);
    // (The header's click put the cursor on a cell: it went down that column.)
    assert.equal(await page.locator(`tr.cur-row ${NAME.slice(6)}`).textContent(), "buche");
});

test("table: c copies the focus (tab-separated); Enter on a read-only row activates it", async () => {
    const ro = { ...example, $component: "buche:table", columns: ["name", "stars"] };
    const { page, take, press } = await open(ro);
    await take(0);
    await press("ArrowDown", "Shift+ArrowDown", "c");
    const text = await page.evaluate(() => navigator.clipboard.readText());
    assert.equal(text, "coquille\t7\ncarreau\t31");
    assert.equal(await page.locator(".tbl.flash").count(), 1);
    await press("Escape", "Enter");
    const evs = await take();
    assert.deepEqual(messages(evs), [{ table: "activate", index: 2, row: ro.rows[2] }]);
});

test("ctx.copy: honoured right after a user event in the instance, not otherwise", async () => {
    // (A component that copies from a timer, long after anything happened; and on a click.)
    const copier = `{ render(node, ctx) {
        if (!ctx.state) { ctx.setState(1); ctx.after(2500, (n, c) => c.copy("sneaky")); }
        return ctx.h("button", { class: "copy", onClick: () => ctx.copy("clicked") }, "copy");
    } }`;
    const { page } = await open({ $component: "t:copier" }, {}, { "": { "t:copier": copier } });
    await page.evaluate(() => navigator.clipboard.writeText("before"));
    await page.waitForTimeout(3000);
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "before");
    await page.locator("button.copy").click();
    await page.waitForTimeout(200);
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "clicked");
});
