// Sessions (`buche --session NAME`): the shell in a server of its own, which outlives the
// window. A page shows it, goes; another one comes back to it: the shell, its cells (terminals
// included) and the window's arrangement are there. `npm run e2e`, after `npm run build`; needs
// cq (see ./shell-lib.mjs).

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { sessionAlive, shutdownSession } from "../../src/server/session.ts";
import { useBrowser } from "./lib.mjs";
import { skip, tempHome, useServer, waitFor } from "./shell-lib.mjs";

const { home, env } = tempHome("buche-session-");
mkdirSync(join(home, "work", "sub"), { recursive: true });
const name = `test-${process.pid}`;
// A program drawn by a component of its own (sent before its state, as programs do).
writeFileSync(
    join(home, "work", "comp.py"),
    `import json, os, time
fd = json.loads(os.environ["BUCHE_CHANNEL"])["fd"]
def send(m): os.write(fd, (json.dumps(m) + "\\n").encode())
send({"protocol": 1})
send({"type": "components", "components": {"comp": """(node, ctx) => ctx.h("div", { class: "compy" }, "drawn " + node.n)"""}})
send({"type": "state", "state": {"$component": "comp", "n": 0}})
n = 0
while True:
    time.sleep(0.3)
    n += 1
    send({"type": "patch", "patch": [{"op": "replace", "path": "/n", "value": n}]})
`,
);

const browser = useBrowser({ skip });
const server = useServer({ cwd: join(home, "work"), env, session: name });
after(() => {
    try {
        execFileSync("pkill", ["-f", `session.mjs --name ${name}`]);
    } catch {}
});

async function open() {
    const page = await browser().newPage({ viewport: { width: 900, height: 600 } });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(server().url);
    const state = () => page.evaluate(() => window.__buche.snapshot().state ?? null);
    await waitFor(page, async () => (await state())?.cells?.["cq/prompt"]?.context);
    await page.waitForTimeout(300);
    const run = async (command) => {
        await page.keyboard.type(command);
        await page.keyboard.press("Enter");
    };
    return { page, errors, state, run };
}

test("session: closing the window leaves the shell running; another window gets it back, arranged as it was", { skip }, async () => {
    const a = await open();
    await a.run("cd sub");
    await waitFor(a.page, async () => (await a.state()).cells["cq/1"]?.status === "success");
    await a.run("@right sh -c 'echo kept; sleep 61'");
    await waitFor(a.page, async () => JSON.stringify((await a.state()).cells["cq/2"]?.term?.lines ?? []).includes("kept"));
    await waitFor(a.page, async () => (await a.state()).layout.root.type === "row");
    await a.page.waitForTimeout(600); // (the arrangement, reported)
    await a.page.close();
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(await sessionAlive(name), true, "the session outlives its window");

    const b = await open();
    const s = await b.state();
    assert.equal(s.layout.root.type, "row", "the arrangement is back");
    assert.equal(s.cells["cq/2"].status, "running", "the command runs on");
    assert.ok(JSON.stringify(s.cells["cq/2"].term.lines).includes("kept"), "its terminal, as it was");
    assert.match(JSON.stringify(s.cells["cq/prompt"].context), /sub/, "the shell's directory");
    // And it goes on: a command in the new window (from the prompt: the focus came back where it
    // was, the running command's cell).
    await b.page.keyboard.press("ControlOrMeta+KeyP");
    await b.page.waitForTimeout(300);
    await b.run("echo again");
    await waitFor(b.page, async () => (await b.state()).cells["cq/3"]?.status === "success");
    assert.deepEqual([...a.errors, ...b.errors], []);
    // Ctrl+D ends the shell, once what it runs is done: the session goes with it.
    try {
        execFileSync("pkill", ["-f", "sleep 61"]);
    } catch {}
    await waitFor(b.page, async () => (await b.state()).cells["cq/2"]?.status !== "running");
    await b.page.keyboard.press("Control+d");
    await waitFor(b.page, async () => !(await sessionAlive(name)), 10000);
    await b.page.close();
});

const DEEP = `(sel) => { const walk = (root) => { for (const el of root.querySelectorAll("*")) { if (el.matches(sel)) return el; if (el.shadowRoot) { const f = walk(el.shadowRoot); if (f) return f; } } return null; }; return walk(document); }`;

test("session: what was typed and not run comes back; a new window takes the session, the old one can take it back", { skip }, async () => {
    const a = await open();
    await a.run("echo first");
    await waitFor(a.page, async () => (await a.state()).cells["cq/1"]?.status === "success");
    await a.page.waitForTimeout(300);
    await a.page.keyboard.type("echo half-typed");
    await a.page.waitForTimeout(700); // (the overlay, reported)
    // A second window: it takes the session; the first one is told, and frozen.
    const b = await open();
    const field = (p) => p.evaluate(`(${DEEP})("textarea")?.value`);
    await waitFor(b.page, async () => (await field(b.page)) === "echo half-typed");
    await waitFor(a.page, () => a.page.evaluate(() => !!document.querySelector(".buche-stolen")));
    // It runs things...
    await b.page.keyboard.press("ControlOrMeta+a");
    await b.page.keyboard.press("Backspace");
    await b.run("echo second");
    await waitFor(b.page, async () => (await b.state()).cells["cq/2"]?.status === "success");
    // ... and the first window takes it back: it has what happened meanwhile.
    await a.page.click(".buche-stolen button");
    await waitFor(a.page, async () => (await a.state())?.cells?.["cq/2"]?.status === "success");
    assert.equal(await a.page.evaluate(() => !!document.querySelector(".buche-stolen")), false);
    await waitFor(b.page, () => b.page.evaluate(() => !!document.querySelector(".buche-stolen")));
    await a.page.keyboard.press("ControlOrMeta+KeyP");
    await a.page.waitForTimeout(300);
    await a.run("echo third");
    await waitFor(a.page, async () => (await a.state()).cells["cq/3"]?.status === "success");
    assert.deepEqual([...a.errors, ...b.errors], []);
    await a.page.keyboard.press("Control+d");
    await waitFor(a.page, async () => !(await sessionAlive(name)), 10000);
    await a.page.close();
    await b.page.close();
});

test("session: a program's own components come back with it (the replay sends them before any state)", { skip }, async () => {
    const a = await open();
    await a.run("python3 comp.py");
    await waitFor(a.page, () => a.page.evaluate(`(${DEEP})(".compy")?.textContent.startsWith("drawn")`));
    await a.page.close();
    await new Promise((r) => setTimeout(r, 500));
    const b = await open();
    await waitFor(b.page, () => b.page.evaluate(`(${DEEP})(".compy")?.textContent.startsWith("drawn")`));
    // (And it goes on: its patches still drawn.)
    const n = await b.page.evaluate(`(${DEEP})(".compy").textContent`);
    await waitFor(b.page, async () => (await b.page.evaluate(`(${DEEP})(".compy").textContent`)) !== n);
    assert.deepEqual([...a.errors, ...b.errors], []);
    try {
        execFileSync("pkill", ["-f", "python3 comp.py"]);
    } catch {}
    await b.page.close();
});

test("session: `buche --shutdown NAME` ends it, what it runs too; probing it leaves its window be", { skip }, async () => {
    const a = await open();
    await a.run("sleep 73");
    await waitFor(a.page, async () => (await a.state()).cells["cq/1"]?.status === "running");
    // (Asking whether it runs doesn't take it from its window.)
    assert.equal(await sessionAlive(name), true);
    await a.page.waitForTimeout(300);
    assert.equal(await a.page.evaluate(() => !!document.querySelector(".buche-stolen")), false);
    const pgrep = () => { try { execFileSync("pgrep", ["-f", "^sleep 73$"]); return true; } catch { return false; } };
    assert.equal(pgrep(), true);
    assert.equal(await shutdownSession(name), true);
    assert.equal(await sessionAlive(name), false);
    await waitFor(a.page, async () => !pgrep(), 5000);
    assert.equal(await shutdownSession(name), false, "no session any more");
    assert.deepEqual(a.errors, []);
    await a.page.close();
});
