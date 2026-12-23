// A prompt's inherited bindings (cq's configuration: `bindings.<chord>.inherit`): they work in
// the cells of the commands run from it too (the focus in a command's terminal), relative to that
// cell (the command request's `anchor`), with none of the prompt's text; the others don't.
// `npm run e2e`, after `npm run build`; needs cq (see ./shell-lib.mjs).

import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { useBrowser } from "./lib.mjs";
import { skip, tempHome, useServer, waitFor } from "./shell-lib.mjs";

const { home, env } = tempHome("buche-inherit-");
const work = join(home, "work");
mkdirSync(work, { recursive: true });
mkdirSync(join(home, ".config", "cq"), { recursive: true });
writeFileSync(
    join(home, ".config", "cq", "config.yaml"),
    `bindings:
  Ctrl+KeyE: {command: "sh -c 'printf %s \\"$BUCHE_CHANNEL\\" > fired'", inherit: true}
  Ctrl+KeyG: "touch not-inherited"
`,
);

const browser = useBrowser({ skip });
const server = useServer({ cwd: work, env });

test("inherit: a prompt's inherited binding fires in a command's cell, relative to it; the others don't", { skip }, async () => {
    const page = await browser().newPage({ viewport: { width: 900, height: 600 } });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(server().url);
    const cells = async () => (await page.evaluate(() => window.__buche.snapshot().state?.cells)) ?? {};
    const entries = async () =>
        Object.entries(await cells())
            .filter(([k]) => /^cq\/\d+$/.test(k))
            .map(([k, n]) => [k.slice(3), n])
            .sort((a, b) => a[0] - b[0]);
    await waitFor(page, async () => (await cells())["cq/prompt"]?.context, 15000);
    const prompt = (await cells())["cq/prompt"];
    assert.equal(prompt.bindings["Ctrl+KeyE"].inherit, true);

    await page.keyboard.type("cat");
    await page.keyboard.press("Enter");
    const [[cat, entry]] = await waitFor(page, async () => ((await entries()).length ? await entries() : null));
    assert.deepEqual(Object.keys(entry.bindings), ["Ctrl+KeyE"]);
    // (The focus in cat's terminal.)
    await page.waitForTimeout(400);
    await page.keyboard.press("Control+g");
    await page.keyboard.press("Control+e");
    await waitFor(page, async () => existsSync(join(work, "fired")) && readFileSync(join(work, "fired"), "utf8"));
    const request = JSON.parse(readFileSync(join(work, "fired"), "utf8")).command;
    assert.deepEqual(request.anchor, ["$proc", "cq", cat]);
    assert.equal(request.text ?? "", "");
    assert.ok(!existsSync(join(work, "not-inherited")));
    // What it ran: placed relative to cat's cell.
    const ran = await waitFor(page, async () => (await entries()).find(([id]) => id !== cat)?.[1]);
    assert.equal(ran.$place.anchor, cat);
    // cat still runs (Ctrl+G, not inherited, went to it as any key does).
    assert.equal((await cells())[`cq/${cat}`].status, "running");
    assert.deepEqual(errors, []);
    await page.close();
});
