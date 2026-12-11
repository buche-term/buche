// A terminal's screen, as buche state: what a PTY's producer (the router, next to the
// PTY) sends its viewers, instead of the bytes. The emulator runs here (@xterm/headless); the
// viewer (`buche:pty`) only draws rows of styled runs and sends keys back as data.
//
// State:
//   {$component: "buche:pty", cols, rows, lines: [{$id, runs: [{t, s?}]}],
//    cursor: {x, y, visible}, modes: {appCursor, bracketedPaste, mouse}, alt, title?}
// `lines` holds a window of recent scrollback, then the screen (its last `rows` lines; the
// cursor's `y` is within the screen). Lines keep their `$id` as they scroll: a scroll costs
// the lines that went and those that came, and the viewer redraws only those.
//
// `Screen.frame()` gives the patch from the last frame to now (null: nothing changed).

import type { Terminal } from "@xterm/headless";
import type { Patch } from "../../src/core/json-patch.ts";

/** A run's style: colors (a palette index, or "#rrggbb"), and flags. */
export interface Style {
    fg?: number | string;
    bg?: number | string;
    b?: 1;
    i?: 1;
    u?: 1;
    d?: 1;
    v?: 1;
    x?: 1;
    h?: 1;
}

export interface Run {
    t: string;
    s?: Style;
}

export interface Line {
    $id: number;
    runs: Run[];
}

export interface PtyState {
    $component: unknown;
    cols: number;
    rows: number;
    lines: Line[];
    cursor: { x: number; y: number; visible: boolean };
    modes: { appCursor: boolean; bracketedPaste: boolean; mouse: string };
    alt: boolean;
    title?: string;
}

type Cell = NonNullable<ReturnType<NonNullable<ReturnType<Terminal["buffer"]["active"]["getLine"]>>["getCell"]>>;

function color(fg: boolean, c: Cell): number | string | undefined {
    if (fg ? c.isFgDefault() : c.isBgDefault()) return undefined;
    const v = fg ? c.getFgColor() : c.getBgColor();
    if (fg ? c.isFgRGB() : c.isBgRGB()) return `#${v.toString(16).padStart(6, "0")}`;
    return v;
}

function styleOf(c: Cell): Style | undefined {
    const s: Style = {};
    const fg = color(true, c);
    const bg = color(false, c);
    if (fg !== undefined) s.fg = fg;
    if (bg !== undefined) s.bg = bg;
    if (c.isBold()) s.b = 1;
    if (c.isItalic()) s.i = 1;
    if (c.isUnderline()) s.u = 1;
    if (c.isDim()) s.d = 1;
    if (c.isInverse()) s.v = 1;
    if (c.isStrikethrough()) s.x = 1;
    if (c.isInvisible()) s.h = 1;
    return Object.keys(s).length ? s : undefined;
}

/** A buffer line, as runs (trailing unstyled blanks left out). */
function runsOf(term: Terminal, y: number): Run[] {
    const line = term.buffer.active.getLine(y);
    if (!line) return [];
    const runs: Run[] = [];
    let text = "";
    let key = "";
    let style: Style | undefined;
    const cell = line.getCell(0);
    for (let x = 0; x < term.cols; x++) {
        const c = line.getCell(x, cell);
        if (!c || c.getWidth() === 0) continue; // (the second half of a wide character)
        const s = styleOf(c);
        const k = s ? JSON.stringify(s) : "";
        const ch = c.getChars() || " ";
        if (k !== key && text) {
            runs.push(style ? { t: text, s: style } : { t: text });
            text = "";
        }
        key = k;
        style = s;
        text += ch;
    }
    if (text) runs.push(style ? { t: text, s: style } : { t: text });
    // Trailing blanks without style: not drawn.
    while (runs.length) {
        const last = runs[runs.length - 1]!;
        if (last.s) break;
        const trimmed = last.t.replace(/ +$/, "");
        if (trimmed) {
            last.t = trimmed;
            break;
        }
        runs.pop();
    }
    return runs;
}

export class Screen {
    readonly term: Terminal;
    /** How many lines of scrollback the state carries (more stays here: on demand, later). */
    readonly window: number;
    /** The node's `$component` (default "buche:pty"; `{name: "buche:pty", height: 24}`...). */
    readonly component: unknown;
    private keys: string[] = [];
    private ids: number[] = [];
    private lines: Line[] = [];
    private nextId = 1;
    private last: Omit<PtyState, "lines"> | null = null;
    title = "";

    constructor(term: Terminal, opts: { window?: number; component?: unknown } = {}) {
        this.term = term;
        this.window = opts.window ?? 500;
        this.component = opts.component ?? "buche:pty";
        term.onTitleChange((t) => {
            this.title = t;
        });
    }

    /** The whole state, now (and the base the next frame is a patch from). */
    snapshot(): PtyState {
        this.frame();
        return { ...this.last!, lines: this.lines };
    }

    /** What changed since the last frame, as a patch on the PTY node (null: nothing). */
    frame(): Patch | null {
        const t = this.term;
        const b = t.buffer.active;
        const start = Math.max(0, b.length - (this.window + t.rows));
        const keys: string[] = [];
        const runs: Run[][] = [];
        for (let y = start; y < b.length; y++) {
            const r = runsOf(t, y);
            runs.push(r);
            keys.push(JSON.stringify(r));
        }
        const alt = b.type === "alternate";
        // How far it scrolled: anchor lines found in the previous frame give candidates; the one
        // keeping the most lines in place wins (0 if none: then lines change in place).
        const reset = !this.last || this.last.alt !== alt;
        let k = 0;
        if (!reset) {
            const at = new Map<string, number[]>();
            this.keys.forEach((key, i) => (at.get(key) ?? at.set(key, []).get(key)!).push(i));
            const candidates = new Set<number>([0]);
            let anchors = 0;
            for (let j = 0; j < keys.length && anchors < 4; j++) {
                if (keys[j] === "[]") continue;
                anchors++;
                for (const i of at.get(keys[j]!) ?? []) if (i >= j) candidates.add(i - j);
            }
            let best = -1;
            for (const c of candidates) {
                let score = 0;
                for (let j = 0; j + c < this.keys.length && j < keys.length; j++) if (this.keys[j + c] === keys[j]) score++;
                if (score > best) [best, k] = [score, c];
            }
        }
        const overlap = reset ? 0 : Math.max(0, Math.min(this.keys.length - k, keys.length));
        const ids = keys.map((_, j) => (j < overlap ? this.ids[j + k]! : this.nextId++));
        const lines: Line[] = keys.map((_, j) => ({ $id: ids[j]!, runs: runs[j]! }));
        const meta: Omit<PtyState, "lines"> = {
            $component: this.component,
            cols: t.cols,
            rows: t.rows,
            cursor: { x: b.cursorX, y: b.cursorY, visible: true },
            modes: { appCursor: t.modes.applicationCursorKeysMode, bracketedPaste: t.modes.bracketedPasteMode, mouse: t.modes.mouseTrackingMode },
            alt,
            ...(this.title ? { title: this.title } : {}),
        };
        const patch: Patch = [];
        if (reset) {
            patch.push({ op: "replace", path: "/lines", value: lines as never });
        } else {
            const ops: Patch = [];
            for (let i = 0; i < k && i < this.keys.length; i++) ops.push({ op: "remove", path: "/lines/0" });
            for (let j = 0; j < overlap; j++) if (keys[j] !== this.keys[j + k]) ops.push({ op: "replace", path: `/lines/${j}`, value: lines[j] as never });
            for (let j = overlap; j < keys.length; j++) ops.push({ op: "add", path: "/lines/-", value: lines[j] as never });
            // (Most of it changed: send it whole.)
            if (ops.length > Math.max(8, keys.length / 2)) patch.push({ op: "replace", path: "/lines", value: lines as never });
            else patch.push(...ops);
        }
        for (const key of ["cols", "rows", "cursor", "modes", "alt", "title"] as const) {
            const now = meta[key];
            const was = this.last?.[key];
            if (JSON.stringify(now) !== JSON.stringify(was)) {
                patch.push(now === undefined ? { op: "remove", path: `/${key}` } : { op: "add", path: `/${key}`, value: now as never });
            }
        }
        this.keys = keys;
        this.ids = ids;
        this.lines = lines;
        this.last = meta;
        return patch.length ? patch : null;
    }
}
