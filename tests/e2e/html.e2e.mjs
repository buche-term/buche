// `buche:html` in a browser (Playwright, headless Chromium). `npm run e2e`, after `npm run build`.

import assert from "node:assert/strict";
import { test } from "node:test";
import { messages, pageFile, ready, useBrowser, watch } from "./lib.mjs";

const browser = useBrowser();

const STATE = {
    $component: { name: "buche:html", style: ".box { color: rgb(255, 0, 0); } b { color: rgb(0, 128, 0); }" },
    content: [
        { tag: "div", attributes: { class: "box", id: "box" }, children: ["Hello ", { tag: "b", children: "world" }] },
        { html: `<p class="p">A &amp; B<br><button id="go" onclick="message:go#7" title='x'>Go</button><img src="javascript:alert(1)" onerror="alert(1)"><script>alert(1)</script></p>` },
        { tag: "input", attributes: { id: "in", oninput: "message:typed" } },
        { tag: "span", attributes: { id: "bad", onclick: "alert(1)" }, children: "bad" },
        { component: { $component: { name: "buche:html", style: "i { color: rgb(0, 0, 255); }" }, content: { html: "<i id=inner onclick='message:inner#n'>nested</i>" } } },
    ],
};

async function open(state = STATE) {
    const ctx = await browser().newContext({ viewport: { width: 800, height: 600 } });
    const page = await ctx.newPage();
    const w = watch(page, { takeMs: 200 });
    await page.goto(`file://${pageFile("html")}`);
    await page.evaluate((s) => __buche.boot({ state: s, directory: {}, overlay: {} }), state);
    await ready(page);
    return { page, ...w };
}

const color = (page, sel) => page.locator(sel).evaluate((e) => getComputedStyle(e).color);

test("html: elements, markup and nested components, each with its own sheet", async () => {
    const { page, errors } = await open();
    assert.equal(await page.locator("#box").textContent(), "Hello world");
    assert.equal(await color(page, "#box"), "rgb(255, 0, 0)");
    assert.equal(await color(page, "#box b"), "rgb(0, 128, 0)");
    assert.equal(await page.locator(".p").evaluate((e) => e.firstChild.textContent), "A & B");
    assert.equal(await page.locator(".p br").count(), 1);
    assert.equal(await page.locator("#go").getAttribute("title"), "x");
    // (What the page refuses of any component.)
    assert.equal(await page.locator(".p script").count(), 0);
    assert.equal(await page.locator(".p img").getAttribute("onerror"), null);
    assert.notEqual(await page.locator(".p img").getAttribute("src"), "javascript:alert(1)");
    assert.equal(await color(page, "#inner"), "rgb(0, 0, 255)");
    assert.deepEqual(errors, []);
});

test("html: message:name#id handlers send the event; other values are dropped", async () => {
    const { page, take } = await open();
    await take(0);
    await page.locator("#go").click();
    await page.locator("#bad").click();
    await page.locator("#inner").click();
    await page.locator("#in").fill("hi");
    const ms = messages(await take());
    assert.deepEqual(ms.map(({ event, ...m }) => m), [{ html: "go", id: "7" }, { html: "inner", id: "n" }, { html: "typed" }]);
    assert.equal(ms[0].event.type, "click");
    assert.equal(ms[2].event.value, "hi");
});

test("html: a new style sheet with a patch", async () => {
    const { page } = await open();
    await page.evaluate(() => __buche.patch([{ op: "replace", path: "/$component/style", value: ".box { color: rgb(1, 2, 3); }" }]));
    await page.waitForTimeout(150);
    assert.equal(await color(page, "#box"), "rgb(1, 2, 3)");
    // (The old sheet is gone: its rule for b too.)
    assert.notEqual(await color(page, "#box b"), "rgb(0, 128, 0)");
});
