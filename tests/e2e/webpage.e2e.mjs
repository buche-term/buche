// `buche:webpage` in a browser (an iframe there; Electron's webview: electron-webpage.e2e.mjs).
// `npm run e2e`, after `npm run build`.

import assert from "node:assert/strict";
import { test } from "node:test";
import { pageFile, ready, useBrowser, watch } from "./lib.mjs";

const browser = useBrowser();

test("webpage: a focus token on what holds it reaches the page, not its hidden address bar", async () => {
    const directory = { "": { wrap: `(node, ctx) => ctx.h("div", { focus: node.f }, ctx.render("page"))` } };
    const state = { $component: "wrap", f: null, page: { $component: "buche:webpage", url: "https://example.invalid/" } };
    const ctx = await browser().newContext();
    const page = await ctx.newPage();
    const { errors } = watch(page);
    await page.goto(`file://${pageFile("webpage")}`);
    await page.evaluate(([s, d]) => __buche.boot({ state: s, directory: d, overlay: {} }), [state, directory]);
    await ready(page);
    await page.evaluate(() => __buche.patch([{ op: "replace", path: "/f", value: 1 }]));
    await page.waitForTimeout(200);
    const focused = await page.evaluate(() => {
        let a = document.activeElement;
        while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement;
        return a?.tagName;
    });
    assert.equal(focused, "IFRAME");
    assert.deepEqual(errors, []);
});
