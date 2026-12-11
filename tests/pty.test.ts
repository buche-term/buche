import assert from "node:assert/strict";
import { test } from "node:test";
import xterm from "@xterm/headless";
import { applyPatch, type Patch } from "../src/core/json-patch.ts";
import { keyBytes, pasteBytes } from "./pty/keys.ts";
import { type PtyState, Screen } from "./pty/screen.ts";

const { Terminal } = xterm;

function setup(rows = 5, cols = 20, window = 10) {
    const term = new Terminal({ rows, cols, scrollback: 1000, allowProposedApi: true });
    const screen = new Screen(term, { window });
    let state: PtyState = screen.snapshot();
    const write = (s: string) => new Promise<void>((r) => term.write(s, r));
    const frame = () => {
        const p = screen.frame();
        if (p) state = applyPatch(state as never, p) as never;
        return p;
    };
    return { term, screen, write, frame, get state() { return state; } };
}

const text = (s: PtyState) => s.lines.map((l) => l.runs.map((r) => r.t).join(""));

test("pty: the screen as lines of runs, and the cursor", async () => {
    const t = setup();
    await t.write("hello \x1b[31mred\x1b[0m world\r\nnext");
    t.frame();
    assert.deepEqual(text(t.state).slice(0, 2), ["hello red world", "next"]);
    assert.deepEqual(t.state.lines[0]!.runs[1], { t: "red", s: { fg: 1 } });
    assert.deepEqual(t.state.cursor, { x: 4, y: 1, visible: true });
    assert.equal(t.state.lines.length, 5);
    // Equals a fresh snapshot.
    assert.deepEqual(t.state, t.screen.snapshot());
});

test("pty: nothing changed, no patch; one line changed, one op (and the cursor)", async () => {
    const t = setup();
    await t.write("a\r\nb\r\nc");
    t.frame();
    assert.equal(t.frame(), null);
    await t.write("d");
    const p = t.frame()!;
    assert.deepEqual(p.map((o) => [o.op, o.path]), [["replace", "/lines/2"], ["add", "/cursor"]]);
});

test("pty: a scroll keeps the lines' ids: it costs the lines that came", async () => {
    const t = setup(5, 20, 3);
    for (let i = 0; i < 8; i++) await t.write(`line ${i}\r\n`);
    t.frame();
    const ids = t.state.lines.map((l) => l.$id);
    await t.write("line 8\r\nline 9\r\n");
    const p = t.frame()!;
    const ops = p.filter((o) => o.path.startsWith("/lines"));
    // (The window is full: two go at the top, two come at the bottom; the old last line, blank
    // then, changes in place.)
    assert.ok(ops.length <= 6, JSON.stringify(ops));
    assert.ok(!ops.some((o) => o.path === "/lines"), "not a full replace");
    assert.deepEqual(t.state.lines.slice(0, 4).map((l) => l.$id), ids.slice(2, 6));
    assert.deepEqual(t.state, t.screen.snapshot());
    assert.deepEqual(text(t.state).slice(-3), ["line 8", "line 9", ""]);
});

test("pty: the alternate screen, and back, are full replaces", async () => {
    const t = setup();
    await t.write("shell$ ");
    t.frame();
    await t.write("\x1b[?1049h\x1b[H\x1b[2Jfull screen app");
    const p = t.frame()!;
    assert.ok(p.some((o) => o.op === "replace" && o.path === "/lines"));
    assert.equal(t.state.alt, true);
    assert.equal(text(t.state)[0], "full screen app");
    await t.write("\x1b[?1049l");
    t.frame();
    assert.equal(t.state.alt, false);
    assert.equal(text(t.state)[0], "shell$");
});

test("pty: big changes are sent whole", async () => {
    const t = setup(10, 20);
    await t.write("x\r\n".repeat(9));
    t.frame();
    await t.write("\x1b[H" + "abcdefghij".split("").map((c) => c.repeat(5)).join("\r\n"));
    const p = t.frame()!;
    assert.ok(p.some((o) => o.path === "/lines" && o.op === "replace"));
});

test("pty: styles, true colors, wide characters, modes, title", async () => {
    const t = setup();
    await t.write("\x1b[1;4;38;2;255;128;0mX\x1b[0m\x1b[7mY\x1b[0m界Z\x1b]0;my title\x07\x1b[?1h\x1b[?2004h");
    t.frame();
    const runs = t.state.lines[0]!.runs;
    assert.deepEqual(runs[0], { t: "X", s: { fg: "#ff8000", b: 1, u: 1 } });
    assert.deepEqual(runs[1], { t: "Y", s: { v: 1 } });
    assert.equal(runs[2]!.t, "界Z");
    assert.equal(t.state.title, "my title");
    assert.deepEqual(t.state.modes, { appCursor: true, bracketedPaste: true, mouse: "none" });
});

test("pty: keys to bytes", () => {
    assert.equal(keyBytes({ key: "a" }), "a");
    assert.equal(keyBytes({ key: "A", shiftKey: true }), "A");
    assert.equal(keyBytes({ key: "c", ctrlKey: true }), "\x03");
    assert.equal(keyBytes({ key: "b", altKey: true }), "\x1bb");
    assert.equal(keyBytes({ key: "Enter" }), "\r");
    assert.equal(keyBytes({ key: "Backspace" }), "\x7f");
    assert.equal(keyBytes({ key: "ArrowUp" }), "\x1b[A");
    assert.equal(keyBytes({ key: "ArrowUp" }, { appCursor: true }), "\x1bOA");
    assert.equal(keyBytes({ key: "ArrowLeft", ctrlKey: true }), "\x1b[1;5D");
    assert.equal(keyBytes({ key: "Delete" }), "\x1b[3~");
    assert.equal(keyBytes({ key: "F1" }), "\x1bOP");
    assert.equal(keyBytes({ key: "Tab", shiftKey: true }), "\x1b[Z");
    assert.equal(keyBytes({ key: "Shift", shiftKey: true }), "");
    assert.equal(keyBytes({ key: "c", metaKey: true }), "");
    assert.equal(pasteBytes("a\nb"), "a\rb");
    assert.equal(pasteBytes("a\nb", { bracketedPaste: true }), "\x1b[200~a\rb\x1b[201~");
});
