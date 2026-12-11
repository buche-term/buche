// The user's configuration (src/server/config.ts) reaching the window: its key bindings, over the
// defaults, drive the workspace; those for a component (`when: component == NAME`) go to it, with
// the focus in it; what's wrong in them is shown. Through the web server, with a shell that draws
// two cells and writes down what comes to it. `npm run e2e`, after `npm run build`.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { serve } from "../../src/server/web.ts";
import { useBrowser } from "./lib.mjs";

const home = mkdtempSync(join(tmpdir(), "buche-config-"));
mkdirSync(join(home, "buche"), { recursive: true });
writeFileSync(
    join(home, "buche", "config.yaml"),
    `shell: unused
bindings:
  - { key: ctrl+tab, action: -nextTab }
  - { key: alt+y, action: nextTab }
  - { key: ctrl+space, action: setMode, args: { mode: nav, hold: ctrl } }
  - { key: j, action: nextTab, when: mode == nav }
  - { key: ctrl+l, action: clearPrompt, when: inPrompt }
  - { key: ctrl+l, action: clear, args: { all: true }, when: component == t:handled }
  - { key: alt+k, action: save, when: component == t:plain }
`,
);
// (Two cells, in one pane: A, whose component takes its actions (\`onAction\`), and B, whose
// component doesn't: they come to the shell, which writes down all that comes to it.)
const log = join(home, "log.jsonl");
const init = join(home, "init.jsonl");
writeFileSync(
    init,
    [
        { protocol: 1 },
        {
            type: "components",
            components: {
                "t:handled": `(node, ctx) => ctx.h("div", {onAction: (e) => ctx.set("/got", e.action + " " + JSON.stringify(e.args))}, ctx.h("input", {class: "h"}), ctx.h("span", {class: "got"}, node.got || "-"))`,
                "t:plain": `(node, ctx) => ctx.h("input", {class: "p"})`,
            },
        },
        { type: "state", state: { cells: { a: { $tab: "A", $component: "t:handled" }, b: { $tab: "B", $component: "t:plain" } } } },
    ]
        .map((m) => `${JSON.stringify(m)}\n`)
        .join(""),
);
const shell = `cat '${init}' >&3; while IFS= read -r line <&3; do printf '%s\\n' "$line" >> '${log}'; done`;

let server;
let saved;
before(async () => {
    saved = process.env.XDG_CONFIG_HOME;
    process.env.XDG_CONFIG_HOME = home;
    server = await serve({ command: shell, config: true });
});
after(() => {
    server?.close();
    if (saved === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = saved;
});
const browser = useBrowser();

test("the configuration's bindings replace and add to the defaults; its errors are shown", async () => {
    const page = await browser().newPage({ viewport: { width: 1000, height: 600 } });
    await page.goto(server.url);
    const active = () => page.evaluate(() => document.querySelector("buche-b")?.shadowRoot?.querySelector(".carreau-tab.active")?.textContent ?? null);
    await page.waitForFunction(() => document.querySelector("buche-b")?.shadowRoot?.querySelectorAll(".carreau-tab").length === 2);
    await page.waitForTimeout(300);
    // (What's wrong: shown, the rest applies.)
    assert.match(await page.locator(".buche-problem").first().innerText(), /inPrompt.*expected `mode == NAME` or `component == NAME`/);

    const first = await active();
    const press = async (...keys) => {
        for (const k of keys) await page.keyboard.press(k);
        await page.waitForTimeout(200);
        return active();
    };
    assert.equal(await press("Control+Tab"), first, "ctrl+tab no longer goes to the next tab");
    const second = await press("Alt+KeyY");
    assert.notEqual(second, first, "alt+y does");
    assert.equal(await press("Control+Shift+Tab"), first, "the defaults' other bindings still apply");

    // The mode, on Ctrl+Space now, while Ctrl is held: J (in it) goes to the next tab.
    await page.keyboard.down("Control");
    await page.keyboard.press("Space");
    await page.keyboard.press("KeyJ");
    await page.keyboard.up("Control");
    await page.waitForTimeout(200);
    assert.equal(await active(), second, "ctrl+space, j");
    await page.close();
});

test("a component's bindings go to it, with the focus in it: to its onAction, or to its program", async () => {
    const page = await browser().newPage({ viewport: { width: 1000, height: 600 } });
    await page.goto(server.url);
    await page.waitForFunction(() => document.querySelector("buche-b")?.shadowRoot?.querySelectorAll(".carreau-tab").length === 2);
    const tab = (name) => page.locator(".carreau-tab", { hasText: name });

    // A takes its own: Ctrl+L, its action and its arguments, at its onAction.
    await tab("A").click();
    await page.locator("input.h").click();
    await page.keyboard.press("Control+KeyL");
    await page.waitForFunction(() => {
        const walk = (r) => { for (const el of r.querySelectorAll("*")) { if (el.matches(".got")) return el; const i = el.shadowRoot && walk(el.shadowRoot); if (i) return i; } return null; };
        return walk(document)?.textContent === 'clear {"all":true}';
    });
    // (Alt+K is B's: nothing here.)
    await page.keyboard.press("Alt+KeyK");
    await page.keyboard.type("x");
    assert.equal(await page.locator("input.h").inputValue(), "x", "typing still goes to the field");

    // B has no onAction: Alt+K's action goes to the shell.
    await tab("B").click();
    await page.locator("input.p").click();
    await page.keyboard.press("Alt+KeyK");
    await page.waitForTimeout(300);
    const messages = readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((m) => m.type === "message");
    assert.deepEqual(messages.map((m) => m.data), [{ action: "save" }]);
    // (Ctrl+L isn't B's: no message for it.)
    await page.keyboard.press("Control+KeyL");
    await page.waitForTimeout(200);
    assert.equal(readFileSync(log, "utf8").trim().split("\n").filter((l) => l.includes('"message"')).length, 1);
    await page.close();
});
