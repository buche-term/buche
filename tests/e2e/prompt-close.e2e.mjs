// Mod+W from a prompt closes the cell above it, never the prompt's own tab, however the prompt
// got the keyboard: a click on its tab; back to its tab in navigation (Alt+Q held, `,`), which
// selects the tab's pane, the keyboard going back to the prompt quietly (no focus event to put
// the selection back on the prompt).
// `npm run e2e`, after `npm run build`; needs cq (see ./shell-lib.mjs).

import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { useBrowser } from "./lib.mjs";
import { skip, tempHome, useServer, waitFor } from "./shell-lib.mjs";

const { home, env } = tempHome("buche-prompt-close-");
const work = join(home, "work");
mkdirSync(work, { recursive: true });
const browser = useBrowser({ skip });
const server = useServer({ cwd: work, env });

/** Whether the prompt's field has the keyboard (through the shadow roots). */
const inPrompt = (page) =>
    page.evaluate(() => {
        let a = document.activeElement;
        while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement;
        return a?.tagName === "TEXTAREA";
    });

const DEEP = `(sel) => {
    const walk = (root) => { for (const el of root.querySelectorAll("*")) { if (el.matches(sel)) return el; if (el.shadowRoot) { const f = walk(el.shadowRoot); if (f) return f; } } return null; };
    return walk(document);
}`;

test("prompt: Mod+W closes the cell above the prompt, even after a click on the prompt's tab", { skip }, async () => {
    const page = await browser().newPage({ viewport: { width: 900, height: 600 } });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(server().url);
    const cells = async () => (await page.evaluate(() => window.__buche.snapshot().state?.cells)) ?? {};
    const tab = (id) => page.evaluate(`!!(${DEEP})('.carreau-tab[data-tab="${id}"]')`);
    await waitFor(page, async () => (await cells())["cq/prompt"]?.context, 15000);
    for (const n of [1, 2]) {
        await page.keyboard.type(`echo ${n}`);
        await page.keyboard.press("Enter");
        await waitFor(page, async () => (await cells())[`cq/${n}`]?.status === "success");
    }
    await page.waitForTimeout(300);
    // (The prompt has the keyboard; a click on its tab, which selects its pane.)
    const box = await page.evaluate(`(${DEEP})('.carreau-tab[data-tab="cq/prompt"]')?.getBoundingClientRect().toJSON()`);
    assert.ok(box, "no prompt tab");
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await page.waitForTimeout(300);
    await page.keyboard.press("ControlOrMeta+KeyW");
    await waitFor(page, async () => !(await cells())["cq/2"]);
    await page.waitForTimeout(300);
    assert.ok((await cells())["cq/prompt"], "the prompt went");
    assert.ok(await tab("cq/prompt"), "the prompt's tab went");
    assert.ok((await cells())["cq/1"], "the other cell went too");
    // Typing still goes to the prompt.
    await page.keyboard.type("echo 3");
    await page.keyboard.press("Enter");
    await waitFor(page, async () => (await cells())["cq/3"]?.status === "success");
    assert.deepEqual(errors, []);
    await page.close();
});

test("prompt: Mod+W closes the cell above the prompt after going back to the prompt's tab in navigation", { skip }, async () => {
    const page = await browser().newPage({ viewport: { width: 900, height: 600 } });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(server().url);
    const cells = async () => (await page.evaluate(() => window.__buche.snapshot().state?.cells)) ?? {};
    await waitFor(page, async () => (await cells())["cq/prompt"]?.context, 15000);
    const ids = async () => Object.keys(await cells()).filter((k) => /^cq\/\d+$/.test(k)).sort();
    await page.keyboard.type("echo 1");
    await page.keyboard.press("Enter");
    const [echo] = await waitFor(page, async () => ((await ids()).length === 1 ? await ids() : null));
    await waitFor(page, async () => (await cells())[echo]?.status === "success");
    // A tab beside the prompt's, in its pane; then back to the prompt's tab, by keys.
    await page.waitForTimeout(300);
    await page.keyboard.type("@tab sh -c 'sleep 30'");
    await page.keyboard.press("Enter");
    await waitFor(page, async () => (await ids()).length === 2);
    await page.waitForTimeout(500);
    // (From the prompt, typing: the mode takes the keyboard from it, and gives it back quietly.)
    await page.keyboard.press("ControlOrMeta+KeyP");
    await waitFor(page, () => inPrompt(page));
    await page.keyboard.down("Alt");
    await page.keyboard.press("KeyQ");
    await page.keyboard.press("Period");
    await page.keyboard.press("Comma");
    await page.keyboard.up("Alt");
    await waitFor(page, () => inPrompt(page));
    await page.waitForTimeout(300);
    await page.keyboard.press("ControlOrMeta+KeyW");
    await waitFor(page, async () => !(await cells())[echo], 15000);
    await page.waitForTimeout(300);
    assert.ok((await cells())["cq/prompt"], "the prompt went");
    assert.ok(await page.evaluate(`!!(${DEEP})('.carreau-tab[data-tab="cq/prompt"]')`), "the prompt's tab went");
    assert.deepEqual(errors, []);
    await page.close();
});
