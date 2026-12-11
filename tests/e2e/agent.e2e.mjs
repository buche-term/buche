// `buche:agent` in a browser (Playwright, headless Chromium): tests/fixtures/agent.json.
// `npm run e2e`, after `npm run build`. ($BUCHE_AGENT_SHOTS=<dir>: screenshots there, dark and
// light, to look at.)

import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { messages, pageFile, readJson, useBrowser, watch } from "./lib.mjs";

const example = readJson("tests/fixtures/agent.json");
const browser = useBrowser();

async function open(state = example, scheme = "dark") {
    const ctx = await browser().newContext({ viewport: { width: 820, height: 1400 }, permissions: ["clipboard-read", "clipboard-write"] });
    const page = await ctx.newPage();
    const w = watch(page);
    await page.goto(`file://${pageFile("agent", state, {})}`);
    if (scheme === "light") await page.evaluate(() => { document.body.style.background = "#fff"; document.documentElement.style.colorScheme = "light"; });
    await page.locator(".transcript").waitFor();
    await page.waitForTimeout(200);
    const loadErrors = () => page.evaluate(() => window.events.filter((e) => e.event === "error").map((e) => e.error));
    return { page, ...w, loadErrors };
}

test("agent: draws every block type, without errors", async () => {
    const { page, errors, loadErrors } = await open();
    assert.deepEqual(await loadErrors(), []);
    assert.deepEqual(errors, []);
    // (markdown)
    assert.equal(await page.locator(".md h2").textContent(), "The cause");
    assert.equal(await page.locator(".md strong code").textContent(), "first");
    assert.equal(await page.locator(".md del").textContent(), "nothing");
    assert.equal(await page.locator(".md .check.done").count(), 1);
    assert.deepEqual(await page.locator(".md tbody tr:first-child td").allTextContents(), ["check", "top, bottom", "left"]);
    assert.equal(await page.locator(".md td").nth(2).evaluate((e) => getComputedStyle(e).textAlign), "right");
    assert.match(await page.locator(".md p").last().textContent(), /escaped \*star\*, an entity & a bare URL: https:\/\/buche\.dev$/);
    // (highlighting: TypeScript in the markdown, shell in a tool, Python with line numbers)
    assert.equal(await page.locator(".md .code-block .tk-k").first().textContent(), "const");
    assert.equal(await page.locator(".md .code-block .tk-c").textContent(), "// the first cell");
    assert.equal(await page.locator(".tool .input .tk-f").first().textContent(), "node");
    assert.deepEqual(await page.locator("pre.numbered .ln").allTextContents(), ["1", "2", "3", "4", "5"]);
    // (tools)
    assert.equal(await page.locator(".tool").count(), 6);
    assert.deepEqual(await page.locator(".diff .del, .diff .ins").allTextContents(), ['-checkboxes ? h("td", { class: "check" })', '+checkboxes ? h("td", { class: "check first" })']);
    assert.equal(await page.locator(".diff .gap").count(), 2);
    assert.deepEqual(await page.locator(".args .ak").allTextContents(), ["pattern", "path", "context"]);
    assert.equal(await page.locator(".tool-error .out.err").textContent(), "error: no such directory: src");
    assert.equal(await page.locator(".out-long > summary").textContent(), "Output · 5 lines");
    assert.equal(await page.locator(".out-long").evaluate((e) => e.open), false);
    assert.equal(await page.locator(".tool-running .st-running").count(), 1);
    // (thinking: the last thought's end in the summary)
    assert.equal(await page.locator(".thinking").first().evaluate((e) => e.open), false);
    assert.equal(await page.locator(".thinking .last-thought").first().textContent(), "So the edge should go on whichever cell starts the row.");
    assert.equal(await page.locator(".thinking.live .label").textContent(), "Thinking…");

    const dir = process.env.BUCHE_AGENT_SHOTS;
    if (dir) {
        await page.screenshot({ path: join(dir, "agent-dark.png"), fullPage: true });
        const light = await open(example, "light");
        await light.page.screenshot({ path: join(dir, "agent-light.png"), fullPage: true });
    }
});

test("agent: permission, stop and copy talk to the program; links are announced, not followed", async () => {
    const { page, take } = await open();
    await take(0);
    await page.evaluate(() => {
        window.opened = [];
        window.addEventListener("buche-open", (e) => window.opened.push(e.detail));
    });
    await page.locator(".ask .allow").click();
    await page.locator(".ask .deny").click();
    const link = page.locator(".md a.link", { hasText: "the code" });
    await link.click();
    await link.click({ modifiers: ["ControlOrMeta"] });
    await link.click({ button: "middle" });
    await page.locator(".stop").click();
    assert.deepEqual(messages(await take()), [
        { agent: "permission", id: "x5", allow: true },
        { agent: "permission", id: "x5", allow: false },
        { agent: "stop" },
    ]);
    // (The window went nowhere.)
    assert.match(page.url(), /^file:/);
    const url = "https://example.com/table.ts";
    assert.deepEqual(await page.evaluate(() => window.opened), [
        { url, background: false },
        { url, background: true },
        { url, background: true },
    ]);
    const block = page.locator(".code-block", { hasText: "fib.py" });
    await block.hover();
    await block.locator(".copy").click();
    await page.waitForTimeout(100);
    assert.equal(await block.locator(".copy").textContent(), "Copied");
    assert.match(await page.evaluate(() => navigator.clipboard.readText()), /^def fib\(n: int\) -> int:/);
});

test("agent: a block's details stay as the user left them as it changes; ended, no stop", async () => {
    const { page } = await open();
    const edit = page.locator(".tool", { hasText: "Edit" });
    await edit.locator("summary").click();
    assert.equal(await edit.evaluate((e) => e.open), false);
    await page.evaluate(() => __buche.patch([{ op: "add", path: "/blocks/5/meta", value: "0.2s" }]));
    await page.waitForTimeout(200);
    assert.equal(await edit.locator(".meta").textContent(), "0.2s");
    assert.equal(await edit.evaluate((e) => e.open), false);
    // (Streaming thinking: the last thought follows.)
    await page.evaluate(() => __buche.patch([{ op: "replace", path: "/blocks/11/text", value: "First this.\nThen that." }]));
    await page.waitForTimeout(200);
    assert.equal(await page.locator(".thinking.live .last-thought").textContent(), "Then that.");
    await page.evaluate(() => __buche.patch([{ op: "replace", path: "/status", value: "done" }]));
    await page.waitForTimeout(200);
    assert.equal(await page.locator(".stop").count(), 0);
    assert.equal(await page.locator(".bar").count(), 0);
});
