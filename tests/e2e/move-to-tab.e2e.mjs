// Alt+Q A T on a cell of the prompt's stream: out of it, to a tab of its own beside the prompt's.
// `npm run e2e`, after `npm run build`; needs cq (see ./shell-lib.mjs).

import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { useBrowser } from "./lib.mjs";
import { skip, tempHome, useServer, waitFor } from "./shell-lib.mjs";

const { home, env } = tempHome("buche-move-to-tab-");
const work = join(home, "work");
mkdirSync(work, { recursive: true });
const browser = useBrowser({ skip });
const server = useServer({ cwd: work, env });

const DEEP = `(sel) => {
    const out = [];
    const walk = (root) => { for (const el of root.querySelectorAll("*")) { if (el.matches(sel)) out.push(el); if (el.shadowRoot) walk(el.shadowRoot); } };
    walk(document);
    return out;
}`;

test("Alt+Q A T: the cell above the prompt goes to a tab beside the prompt's", { skip }, async () => {
    const page = await browser().newPage({ viewport: { width: 900, height: 600 } });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(server().url);
    const cells = async () => (await page.evaluate(() => window.__buche.snapshot().state?.cells)) ?? {};
    await waitFor(page, async () => (await cells())["cq/prompt"]?.context, 15000);
    for (const n of [1, 2]) {
        await page.keyboard.type(`echo ${n}`);
        await page.keyboard.press("Enter");
        await waitFor(page, async () => (await cells())[`cq/${n}`]?.status === "success");
    }
    await page.waitForTimeout(300);
    // (The tab bar each tab is in: the prompt's, and the cell's.)
    const bars = () =>
        page.evaluate(`(() => {
            const bar = (id) => (${DEEP})('.carreau-tab[data-tab="' + id + '"]').map((t) => t.closest(".carreau-tabbar, .carreau-tabs") ?? t.parentElement);
            const p = bar("cq/prompt");
            return { prompt: p.length, same: bar("cq/2").some((b) => p.includes(b)) };
        })()`);
    assert.equal((await bars()).same, false, "the cell's tab is beside the prompt's already");
    await page.keyboard.down("Alt");
    await page.keyboard.press("KeyQ");
    await page.keyboard.press("KeyA");
    await page.keyboard.press("KeyT");
    await page.keyboard.up("Alt");
    await waitFor(page, async () => (await bars()).same, 5000);
    assert.ok((await cells())["cq/1"] && (await cells())["cq/2"], "a cell went");
    assert.deepEqual(errors, []);
    await page.close();
});
