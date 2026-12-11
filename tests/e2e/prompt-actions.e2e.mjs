// A prompt's context parts with an `action` (cq's configuration: `prompt.parts[].action`), with a
// configuration of its own (the other shell tests have none): lit on hover, and a click runs it.
// `npm run e2e`, after `npm run build`; needs cq (see ./shell-lib.mjs).

import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { useBrowser } from "./lib.mjs";
import { skip, tempHome, useServer, waitFor } from "./shell-lib.mjs";

const { home, env } = tempHome("buche-prompt-actions-");
const work = join(home, "work");
mkdirSync(work, { recursive: true });
mkdirSync(join(home, ".config", "cq"), { recursive: true });
writeFileSync(
    join(home, ".config", "cq", "config.yaml"),
    `prompt:
  parts:
    - {text: "plain ", style: cyan}
    - {text: "clickme", action: "touch clicked"}
`,
);

const browser = useBrowser({ skip });
const server = useServer({ cwd: work, env });

const FIND = `(text) => {
    const walk = (root) => {
        for (const el of root.querySelectorAll("*")) {
            if (el.classList.contains("styled-text-action") && el.textContent === text) return el;
            if (el.shadowRoot) { const f = walk(el.shadowRoot); if (f) return f; }
        }
        return null;
    };
    const el = walk(document);
    if (!el) return null;
    const b = el.getBoundingClientRect();
    return { x: b.x + b.width / 2, y: b.y + b.height / 2, bg: getComputedStyle(el).backgroundColor, cursor: getComputedStyle(el).cursor };
}`;

test("prompt: a context part with an action is lit on hover, and a click runs it (a part without, not clickable)", { skip }, async () => {
    const page = await browser().newPage({ viewport: { width: 900, height: 600 } });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(server().url);
    const part = await waitFor(page, () => page.evaluate(`(${FIND})("clickme")`), 15000);
    assert.equal(part.cursor, "pointer");
    assert.equal(part.bg, "rgba(0, 0, 0, 0)");
    assert.equal(await page.evaluate(`(${FIND})("plain ")`), null);
    await page.mouse.move(part.x, part.y);
    await waitFor(page, async () => (await page.evaluate(`(${FIND})("clickme")`)).bg !== "rgba(0, 0, 0, 0)");
    await page.mouse.click(part.x, part.y);
    await waitFor(page, async () => existsSync(join(work, "clicked")));
    assert.deepEqual(errors, []);
    await page.close();
});
