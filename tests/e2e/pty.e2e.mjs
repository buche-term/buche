// `buche:pty` in a browser (Playwright, headless Chromium), fed as a producer would: a
// headless terminal here (tests/pty/screen.ts), its frames patched into the page.
// `npm run e2e`, after `npm run build`.

import assert from "node:assert/strict";
import { test } from "node:test";
import xterm from "@xterm/headless";
import { Screen } from "../pty/screen.ts";
import { messages, pageFile, ready, useBrowser, watch } from "./lib.mjs";

const file = pageFile("pty");
const browser = useBrowser();

async function open({ rows = 6, cols = 40, window = 20 } = {}) {
    const page = await browser().newPage({ viewport: { width: 800, height: 600 } });
    const { errors, take } = watch(page, { takeMs: 150 });
    await page.goto(`file://${file}`);
    const term = new xterm.Terminal({ rows, cols, scrollback: 1000, allowProposedApi: true });
    const screen = new Screen(term, { window, component: { name: "buche:pty", height: "rows" } });
    await page.evaluate((s) => __buche.boot({ state: s, directory: {} }), screen.snapshot());
    await ready(page);
    const write = async (s) => {
        await new Promise((r) => term.write(s, r));
        const p = screen.frame();
        if (p) await page.evaluate((p) => __buche.patch(p), p);
        await page.waitForTimeout(120);
        return p;
    };
    const lines = () => page.locator(".l").allTextContents();
    return { page, errors, term, screen, write, take, lines };
}

test("pty: draws the screen, styled; the cursor where it is", async () => {
    const { page, errors, write, lines } = await open();
    await write("hello \x1b[31mred\x1b[0m \x1b[1;38;5;196mbold\x1b[0m\r\n$ ");
    const ls = await lines();
    assert.equal(ls.length, 6);
    assert.deepEqual(ls.slice(0, 2), ["hello red bold", "$"]);
    const red = page.locator(".l span", { hasText: "red" }).first();
    assert.equal(await red.evaluate((el) => getComputedStyle(el).color), "rgb(204, 0, 0)");
    const bold = page.locator(".l span", { hasText: "bold" });
    assert.equal(await bold.evaluate((el) => getComputedStyle(el).color), "rgb(255, 0, 0)");
    // The cursor: on the second line, after "$ ".
    const cur = await page.locator(".cur").boundingBox();
    const line = await page.locator(".l").nth(1).boundingBox();
    const ch = await page.locator(".probe").boundingBox();
    assert.ok(Math.abs(cur.y - line.y) < 1.5, `${cur.y} vs ${line.y}`);
    assert.ok(Math.abs(cur.x - (line.x + 2 * (ch.width / 10))) < 1.5, `${cur.x}`);
    assert.deepEqual(errors, []);
});

test("pty: a scroll redraws the lines that came; the others stay as they are", async () => {
    const { page, write, lines } = await open({ rows: 6, window: 4 });
    for (let i = 0; i < 12; i++) await write(`line ${i}\r\n`);
    await page.locator(".l").evaluateAll((els) => els.forEach((el) => (el.__mark = 1)));
    const p = await write("line 12\r\nline 13\r\n");
    assert.ok(!p.some((o) => o.path === "/lines"), "patched, not replaced");
    const ls = await lines();
    assert.equal(ls.length, 10);
    assert.deepEqual(ls.slice(-3), ["line 12", "line 13", ""]);
    const kept = await page.locator(".l").evaluateAll((els) => els.filter((el) => el.__mark).length);
    // (Two lines went, two came; the old blank last line changed: 7 of 10 untouched.)
    assert.ok(kept >= 7, `kept ${kept}`);
    // Stuck to the bottom.
    const atEnd = await page.locator(".view").evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight < 2);
    assert.ok(atEnd);
});

test("pty: keys and pastes go to the producer, as data; the system's copy is left alone", async () => {
    const { page, take, write } = await open();
    await write("\x1b[?2004h$ ");
    await take();
    await page.locator(".pty").focus();
    await page.keyboard.type("ab");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Control+c");
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("Shift");
    const prevented = await page.locator(".pty").evaluate((el) => {
        const e = new KeyboardEvent("keydown", { key: "c", code: "KeyC", metaKey: true, bubbles: true, cancelable: true });
        el.dispatchEvent(e);
        const v = new KeyboardEvent("keydown", { key: "x", code: "KeyX", bubbles: true, cancelable: true });
        el.dispatchEvent(v);
        return [e.defaultPrevented, v.defaultPrevented];
    });
    assert.deepEqual(prevented, [false, true]);
    await page.locator(".pty").evaluate((el) => {
        const dt = new DataTransfer();
        dt.setData("text/plain", "pasted\ntext");
        el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
    });
    const ms = messages(await take(300)).filter((m) => m.pty !== "resize");
    assert.deepEqual(
        ms.map((m) => (m.pty === "key" ? `${m.ctrlKey ? "C-" : ""}${m.key}` : `${m.pty}:${m.text}`)),
        ["a", "b", "Enter", "C-c", "ArrowUp", "x", "paste:pasted\ntext"],
    );
});

test("pty: asks for the size that fits its width", async () => {
    const { page, take, write, term } = await open({ cols: 40 });
    await write("x");
    let ms = messages(await take(300)).filter((m) => m.pty === "resize");
    const ch = await page.locator(".probe").boundingBox();
    const view = await page.locator(".view").boundingBox();
    const cols = Math.floor(view.width / (ch.width / 10));
    assert.deepEqual(ms.at(-1), { pty: "resize", cols, rows: 6 });
    // The producer resizes: no more asks. The page narrows: one more.
    term.resize(cols, 6);
    await write("");
    await take(300);
    await page.setViewportSize({ width: 500, height: 600 });
    ms = messages(await take(400)).filter((m) => m.pty === "resize");
    assert.equal(ms.length, 1);
    assert.ok(ms[0].cols < cols);
});

test("pty: the alternate screen replaces the lines; back, the shell's are there", async () => {
    const { write, lines } = await open();
    await write("shell$ ");
    await write("\x1b[?1049h\x1b[H\x1b[2J\x1b[44mtop bar\x1b[0m\x1b[6;1Hbottom");
    let ls = await lines();
    assert.equal(ls.length, 6);
    assert.equal(ls[0], "top bar");
    assert.equal(ls[5], "bottom");
    await write("\x1b[?1049l");
    ls = await lines();
    assert.equal(ls[0], "shell$");
});
