// `buche:pty`: a terminal's screen, as its producer computes it (tests/pty/screen.ts: the
// emulator runs next to the PTY, not here). Draws rows of styled runs, each line a boundary of
// its own (`buche:pty-line`, by `$id`: a scroll redraws the lines that came, not the screen),
// a cursor over them, and sends back what the user does, as messages:
//
//   {pty: "key", key, code, altKey, ctrlKey, metaKey, shiftKey}   (the producer makes bytes)
//   {pty: "paste", text}
//   {pty: "resize", cols, rows}                                   (what fits, measured)
//   {pty: "mouse", event: "press" | "release" | "motion" | "wheel", button?, up?, count?,
//    col, row, altKey, ctrlKey, shiftKey}                         (the screen's cells, from 0)
//
// The mouse: the program's, when it asks for it (`modes.mouse` not "none": presses, releases,
// the wheel, and motion as it asked), as terminals do; Shift keeps it the terminal's (selecting).
// Otherwise, the wheel scrolls; but the alternate screen has nothing to scroll: it's arrow keys
// there (`less`, `man` scroll), as terminals do.
//
// Selecting: the terminal's own (lines are boundaries apart: the page's selection stops at each):
// drag over the text, double-click a word, triple-click a line; Cmd+C (Ctrl+Shift+C) copies it.
// It's kept by the lines' \`$id\`s, so it stays on its text as it scrolls; a key sent, or a plain
// click, clears it.
//
// Node: the state from tests/pty/screen.ts (or coquille's screen.rs); `focus`: a token, the
// focus goes to the terminal when it changes; `sized: false`: its first measure is sent even if it
// changes nothing (the producer waits for it: coquille starts the process at that size). Params (`{name: "buche:pty", ...}`): `height` (in
// lines; "rows": the terminal's, which then only fits its width; "content": as tall as what it
// shows (never less than it has shown: a rerun keeps its height; and a blank row the cursor is
// on, last, isn't drawn: the cursor is squashed under the row above), up to `--pty-max-rows` lines (24) and what fits in its container's height
// (`container-type: size` on a scroller around it; the viewport's otherwise), which is the rows
// it asks for; but filling its box when it has a size of its own (`--buche-fill: 1`, which
// buche's carreau sets); else it fills its box:
// give it one), `fit: false` (never resize).

type Style = { fg?: number | string; bg?: number | string; b?: 1; i?: 1; u?: 1; d?: 1; v?: 1; x?: 1; h?: 1 };
type Run = { t: string; s?: Style };

const LEVELS = [0, 95, 135, 175, 215, 255];

function colorOf(c: number | string | undefined): string | undefined {
    if (c === undefined) return undefined;
    if (typeof c === "string") return /^#[0-9a-fA-F]{6}$/.test(c) ? c : undefined;
    if (!Number.isInteger(c) || c < 0 || c > 255) return undefined;
    if (c < 16) return `var(--pty-c${c})`;
    if (c < 232) {
        const n = c - 16;
        return `rgb(${LEVELS[Math.floor(n / 36)]}, ${LEVELS[Math.floor(n / 6) % 6]}, ${LEVELS[n % 6]})`;
    }
    const g = 8 + (c - 232) * 10;
    return `rgb(${g}, ${g}, ${g})`;
}

function cssOf(s: Style): Record<string, string> {
    let fg = colorOf(s.fg);
    let bg = colorOf(s.bg);
    // (Bold in the first 8 colors: the bright ones, as terminals do.)
    if (s.b && typeof s.fg === "number" && s.fg < 8) fg = colorOf(s.fg + 8);
    if (s.v) [fg, bg] = [bg ?? "var(--pty-bg)", fg ?? "var(--pty-fg)"];
    const out: Record<string, string> = {};
    if (fg) out.color = fg;
    if (bg) out["background-color"] = bg;
    if (s.b) out["font-weight"] = "bold";
    if (s.i) out["font-style"] = "italic";
    const deco = [s.u && "underline", s.x && "line-through"].filter(Boolean).join(" ");
    if (deco) out["text-decoration"] = deco;
    if (s.d) out.opacity = "0.6";
    if (s.h) out.color = "transparent";
    return out;
}

// (A line's height in whole pixels: fractional ones leave seams between rows, where a
// program paints its background on every cell.)
const FONT = `
    font-family: var(--pty-font, var(--bu-font-mono, monospace));
    font-size: var(--pty-size, var(--bu-size, 13px));
    --pty-line: round(calc(var(--pty-size, var(--bu-size, 13px)) * var(--pty-lh, 1.25)), 1px);
    line-height: var(--pty-line);
`;

/** A run's text in pieces: printable ASCII as is (the font has it), and every other glyph (with
 *  its combining marks, variation selectors, ZWJ sequences) alone. */
const PIECES = /(?:[\x20-\x7e](?![\p{M}\u200d\ufe0e\ufe0f]))+|[^][\p{M}\ufe0e\ufe0f]*(?:\u200d[^][\p{M}\ufe0e\ufe0f]*)*/gu;
/** Glyphs that take two cells: East Asian wide and fullwidth, and emoji drawn as emoji. */
const WIDE =
    /^(?:[\u1100-\u115f\u2e80-\u303e\u3041-\u33ff\u3400-\u4dbf\u4e00-\u9fff\ua000-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6\u{20000}-\u{3fffd}]|\p{Emoji_Presentation}|\p{Extended_Pictographic}\ufe0f)/u;

/** A run's text, each glyph the font may not have held to its cells (a fallback font's glyph is
 *  as wide as it likes: the columns after it would drift from the cursor's, and the selection's). */
function cells(h: any, text: string): unknown[] {
    const out: unknown[] = [];
    for (const [piece] of text.matchAll(PIECES)) {
        if (!piece) continue;
        if (piece.charCodeAt(0) < 0x7f && piece.charCodeAt(0) >= 0x20) out.push(piece);
        else out.push(h("span", { class: WIDE.test(piece) ? "g w" : "g" }, piece));
    }
    return out;
}

export const line = {
    // (A run's background fills its line: an inline one covers only the font's box, leaving a
    // sliver between rows.)
    style: `.l { ${FONT} white-space: pre; height: var(--pty-line); overflow: hidden; color: var(--pty-fg); }
.l > span { display: inline-block; height: 100%; vertical-align: top; }
.l .g { display: inline-block; width: 1ch; height: 100%; vertical-align: top; text-align: center; overflow: visible; }
.l .g.w { width: 2ch; }`,
    render(node: any, ctx: any): unknown {
        const { h } = ctx;
        const runs: Run[] = Array.isArray(node?.runs) ? node.runs : [];
        return h(
            "div",
            { class: "l" },
            runs.flatMap((r) => {
                const parts = cells(h, String(r?.t ?? ""));
                return r && r.s ? [h("span", { style: cssOf(r.s) }, parts)] : parts;
            }),
        );
    },
};

// (xterm's default palette.)
const PALETTE = [
    "#2e3436", "#cc0000", "#4e9a06", "#c4a000", "#3465a4", "#75507b", "#06989a", "#d3d7cf",
    "#555753", "#ef2929", "#8ae234", "#fce94f", "#729fcf", "#ad7fa8", "#34e2e2", "#eeeeec",
];

const MODIFIERS = new Set(["Shift", "Control", "Alt", "Meta", "CapsLock", "Fn", "OS", "Dead"]);
/** Chords left to the system: copy and paste. */
const SYSTEM = ["Meta+KeyC", "Meta+KeyV", "Shift+Ctrl+KeyC", "Shift+Ctrl+KeyV", "Shift+Insert"];

/** How long a running terminal that has shown nothing stays blank (ms): see `blank`. */
const BLANK_MS = 200;

/** Each terminal's wheel, by boundary: what's left of it (in steps) and the cell the pointer
 *  was last said to be on (motion is said once a cell). */
const wheels = new Map<string, number>();
const lastCell = new Map<string, string>();
/** A mouse level, from `modes.mouse`: 0 none; 1 clicks and the wheel; 2 and drags; 3 and all motion. */
const MOUSE_LEVELS: Record<string, number> = { x10: 1, vt200: 1, drag: 2, any: 3 };
/** The button a `buttons` bitmask holds first, as a terminal numbers them (0 left, 1 middle, 2 right). */
const heldButton = (buttons: number): number | undefined => (buttons & 1 ? 0 : buttons & 4 ? 1 : buttons & 2 ? 2 : undefined);

type Pos = { id: unknown; col: number };
type Sel = { a: Pos; b: Pos };
type Geo = { ch?: { w: number; h: number }; content?: { x: number; y: number } };

const textOf = (line: any): string => (Array.isArray(line?.runs) ? line.runs.map((r: any) => String(r?.t ?? "")).join("") : "");
/** What makes a word, for a double-click: paths, URLs, options. */
const WORD = /[^\s"'`()[\]{}<>|;,]/;

/** A selection's ends in reading order, as line indexes (null: a line of it scrolled away). */
function span(sel: Sel | null, lines: any[]): { i: number; c: number; j: number; d: number } | null {
    if (!sel) return null;
    const at = (p: Pos) => lines.findIndex((l) => l?.$id === p.id);
    const i = at(sel.a);
    const j = at(sel.b);
    if (i < 0 || j < 0) return null;
    const [s, e] = i < j || (i === j && sel.a.col <= sel.b.col) ? [{ i, c: sel.a.col }, { i: j, c: sel.b.col }] : [{ i: j, c: sel.b.col }, { i, c: sel.a.col }];
    if (s.i === e.i && s.c === e.c) return null;
    return { i: s.i, c: s.c, j: e.i, d: e.c };
}

function selectedText(sel: Sel | null, lines: any[]): string {
    const sp = span(sel, lines);
    if (!sp) return "";
    const out: string[] = [];
    for (let k = sp.i; k <= sp.j; k++) {
        const t = textOf(lines[k]);
        out.push(t.slice(k === sp.i ? sp.c : 0, k === sp.j ? sp.d : undefined).replace(/\s+$/, ""));
    }
    return out.join("\n");
}

export const pty = {
    style: `
.pty { position: relative; height: 100%; min-height: calc(var(--pty-min, 4) * var(--pty-line)); outline: none; ${FONT}
    color: var(--pty-fg); background: var(--pty-bg); box-sizing: border-box;
    ${PALETTE.map((c, i) => `--pty-c${i}: var(--bu-ansi-${i}, ${c});`).join(" ")}
    --pty-fg: var(--bu-fg, #d3d7cf); --pty-bg: var(--bu-bg, transparent); --pty-cursor: var(--bu-cursor, light-dark(#000000, #ffffff));
    --pty-sel: var(--bu-accent, #d3d7cf); }
.view { position: absolute; inset: 0 0 var(--pty-strip, 0px); overflow-y: auto; overflow-x: hidden; }
.content { position: relative; user-select: none; } /* (Selecting is the terminal's own: see the header.) */
.sel { position: absolute; height: var(--pty-line); background: color-mix(in srgb, var(--pty-sel) 35%, transparent); pointer-events: none; }
.cur { position: absolute; width: 1ch; height: var(--pty-line); box-sizing: border-box; border: 1px solid var(--pty-cursor); pointer-events: none; }
.pty:focus .cur { background: var(--pty-cursor); opacity: 0.7; }
/* (Squashed: the cursor on a blank row past the last shown, which isn't drawn; a sliver right
   under what is, where that row would start, in a strip content mode keeps below the lines for
   it (always: the height doesn't jump as the cursor comes and goes; and the box paints only
   inside itself: a sliver hanging out of it would be cut).) */
.cur.squashed { height: var(--pty-strip); border: none; border-radius: 1px; background: var(--pty-cursor); opacity: 0.4; z-index: 1; }
.pty:focus .cur.squashed { opacity: 1; }
.probe { position: absolute; visibility: hidden; white-space: pre; top: 0; left: 0; }
.ended .cur { display: none; }
.sizer { position: absolute; visibility: hidden; top: 0; height: var(--pty-cap); width: 1px; }
/* (Content mode: up to --pty-max-rows lines, 24 by default, and never more than its container
   leaves it.) */
.content-mode { --pty-cap: min(calc(var(--pty-max-rows, 24) * var(--pty-line)), calc(100cqh - 2 * var(--pty-line))); }
.content-mode { min-height: 0; --pty-strip: 3px; }
/* (Its space given a size: a pane of its own, its cell made taller, maximized, \`--buche-fill\`:
   it fills it, and asks for the rows that fit.) */
@container style(--buche-fill: 1) {
    .content-mode { height: 100% !important; max-height: none !important; --pty-cap: 100%; }
}
`,
    render(node: any, ctx: any): unknown {
        const { h } = ctx;
        const lines: unknown[] = Array.isArray(node?.lines) ? node.lines : [];
        const rows = Number(node?.rows) || 24;
        const cur = node?.cursor ?? { x: 0, y: 0, visible: true };
        const params = ctx.params ?? {};
        // (Ended: the page's, or the terminal's own: its process is done.)
        const live = !ctx.ended && !node?.ended;
        const send = (m: unknown) => live && ctx.send(m);
        // (The screen is the last `rows` lines; the cursor is in it.)
        const top = Math.max(0, lines.length - rows) + (Number(cur.y) || 0);
        const content = params.height === "content";
        // (The state as last set from this drawing: `ctx.state` is what it was when it began.)
        let now: Record<string, any> = ctx.state ?? {};
        const put = (next: Record<string, any>) => ctx.setState((now = next));
        // (Content mode: the lines up to the last that shows something; the whole screen in the
        // alternate one. While it runs, the rows above the cursor's too; the cursor's own, blank
        // past those, isn't drawn: the cursor is squashed on their bottom edge instead (a
        // trailing newline costs no row). And never fewer than it has shown (`hw`, its
        // high-water mark, in rows): a rerun clears, then prints as many lines again, and the
        // cell keeps its height through the blank moment instead of collapsing and growing.)
        let used = lines.length;
        let squashed = false;
        if (content && !node?.alt) {
            let last = 0;
            for (let i = lines.length - 1; i >= 0; i--) {
                const runs = (lines[i] as any)?.runs;
                if (Array.isArray(runs) && runs.length) {
                    last = i + 1;
                    break;
                }
            }
            // (`quiet`: the program draws elsewhere; the terminal shows only what it prints.)
            const counted = live && cur.visible !== false && !node?.quiet;
            const hw = Number(now.hw) || 0;
            used = Math.max(hw, last, counted ? top : 0);
            squashed = counted && top >= used;
            if (used > hw) put({ ...now, hw: used });
        }
        if (!live && (now.waiting || now.waited)) put({ ...now, waiting: false, waited: false });
        if (content && used === 0 && !squashed) return null;
        // (Nothing shown yet, running: nothing for a while, its squashed cursor only after it (a
        // quick command, a `cd`, shows nothing at all). Blank, but there, measured: its program
        // starts at the size it measures. Once it has ended, it would wait again if run again.)
        const blank = content && used === 0 && squashed && !now.waited;
        if (blank && !now.waiting) {
            put({ ...now, waiting: true });
            ctx.after(BLANK_MS, (_n: unknown, c: any) => c.setState({ ...(c.state ?? {}), waited: true }));
        }
        // The mouse (see the header).
        const mouse = live ? (MOUSE_LEVELS[String(node?.modes?.mouse ?? "none")] ?? 0) : 0;
        /** The screen's cell under (x, y), relative to the lines; null: not on the screen (scrollback). */
        const cellAt = (x: number, y: number): { col: number; row: number } | null => {
            const cw = Number(now.cw);
            const lh = Number(now.lh);
            if (!cw || !lh) return null;
            const row = Math.floor(y / lh) - Math.max(0, lines.length - rows);
            if (row < 0 || row >= rows) return null;
            return { col: Math.max(0, Math.min((Number(node?.cols) || 80) - 1, Math.floor(x / cw))), row };
        };
        const mods = (e: any) => ({ altKey: !!e.altKey, ctrlKey: !!e.ctrlKey, shiftKey: !!e.shiftKey });
        const sendMouse = (e: any, event: string, button?: number) => {
            const at = cellAt(e.x, e.y);
            if (!at) return;
            if (event === "motion") {
                const key = `${at.col},${at.row},${button ?? ""}`;
                if (lastCell.get(ctx.boundary) === key) return;
                lastCell.set(ctx.boundary, key);
            }
            send({ pty: "mouse", event, ...(button !== undefined ? { button } : {}), ...at, ...mods(e) });
        };
        const mouseHandlers = mouse
            ? {
                  onMouseDown: ctx.on((e: any) => !e.shiftKey && e.button <= 2 && sendMouse(e, "press", e.button)),
                  onMouseUp: ctx.on((e: any) => !e.shiftKey && e.button <= 2 && sendMouse(e, "release", e.button)),
                  ...(mouse >= 2 ? { onMouseMove: ctx.on((e: any) => {
                      const b = heldButton(Number(e.buttons) || 0);
                      if (e.shiftKey || (b === undefined && mouse < 3)) return;
                      sendMouse(e, "motion", b);
                  }) } : {}),
                  // (A right click is the program's: no menu.)
                  onContextMenu: ctx.on(() => {}, { prevent: true, stop: true }),
              }
            : {};
        // (The wheel: the program's, as mouse events or, on the alternate screen, as arrow keys;
        // in steps of a line (keys) or three (events), what's left of a step kept for the next.)
        const wheelTo = mouse ? "mouse" : node?.alt && live ? "keys" : null;
        const onWheel = wheelTo
            ? ctx.on(
                  (e: any) => {
                      if (mouse && e.shiftKey) return;
                      const lh = Number(now.lh) || 16;
                      const lines = e.deltaMode === 1 ? e.deltaY : e.deltaMode === 2 ? e.deltaY * rows : e.deltaY / lh;
                      const steps = (wheels.get(ctx.boundary) ?? 0) + lines / (wheelTo === "mouse" ? 3 : 1);
                      const n = Math.trunc(steps);
                      wheels.set(ctx.boundary, steps - n);
                      if (!n) return;
                      if (wheelTo === "keys") {
                          const key = n < 0 ? "ArrowUp" : "ArrowDown";
                          for (let i = 0; i < Math.min(Math.abs(n), 50); i++) send({ pty: "key", key, code: key, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false });
                      } else {
                          const at = cellAt(e.x, e.y) ?? { col: 0, row: 0 };
                          send({ pty: "mouse", event: "wheel", up: n < 0, count: Math.min(Math.abs(n), 50), ...at, ...mods(e) });
                      }
                  },
                  { prevent: true },
              )
            : undefined;
        // Selecting (see the header).
        const sel: Sel | null = now.sel ?? null;
        const setSel = (next: Sel | null, more: Record<string, unknown> = {}) => put({ ...now, ...more, sel: next });
        const copy = () => {
            const text = selectedText(now.sel ?? null, lines);
            if (text) ctx.copy(text);
        };
        const onKeyDown = ctx.on(
            (e: any) => {
                if (e.code === "KeyC" && (e.metaKey || (e.ctrlKey && e.shiftKey))) return copy();
                if (MODIFIERS.has(e.key) || e.metaKey) return;
                if (now.sel) setSel(null);
                send({ pty: "key", key: e.key, code: e.code, altKey: e.altKey, ctrlKey: e.ctrlKey, metaKey: e.metaKey, shiftKey: e.shiftKey });
            },
            { prevent: true, except: SYSTEM },
        );
        const onPaste = ctx.on((e: any) => typeof e.data === "string" && e.data && send({ pty: "paste", text: e.data }), { prevent: true });
        const onResize = ctx.on(
            (e: any) => {
                const ch = e.rects?.ch;
                const view = e.rects?.view;
                if (!ch || !view || !ch.w || !ch.h) return;
                // (A cell's size, for the mouse.)
                if (ch.w / 10 !== now.cw || ch.h !== now.lh) put({ ...now, cw: ch.w / 10, lh: ch.h });
                if (params.fit === false) return;
                const cols = Math.max(2, Math.floor(view.w / (ch.w / 10)));
                const max = e.rects?.max;
                const fit =
                    params.height === "rows"
                        ? rows
                        : content
                          ? Math.max(4, Math.min(200, Math.floor((max?.h || 24 * ch.h) / ch.h)))
                          : Math.max(1, Math.floor(view.h / ch.h));
                // (`sized: false`: never measured yet; its producer waits for it, even if it changes nothing.)
                if (cols !== node.cols || fit !== rows || node.sized === false) send({ pty: "resize", cols, rows: fit });
            },
            { rects: true },
        );
        const shownLines = content && !node?.alt ? lines.slice(0, Math.max(used, 0)) : lines;
        /** Where (x, y), relative to the lines, falls: a line of those shown, a column boundary. */
        const posAt = (x: number, y: number, geo: Geo): Pos | null => {
            const ch = geo.ch;
            if (!ch?.w || !ch.h || !shownLines.length) return null;
            const i = Math.max(0, Math.min(shownLines.length - 1, Math.floor(y / ch.h)));
            const col = Math.max(0, Math.min(Number(node?.cols) || 1000, Math.round(x / (ch.w / 10))));
            return { id: (shownLines[i] as any)?.$id, col };
        };
        const dragAt = (e: any, geo: Geo) => (geo.content ? posAt(e.px - geo.content.x, e.py - geo.content.y, geo) : null);
        const onDragStart = ctx.on((e: any) => {
            // (The program's mouse: Shift selects.)
            if (mouse && !e.shiftKey) return;
            const geo: Geo = e.rects ?? {};
            const p = dragAt(e, geo);
            if (p) setSel({ a: p, b: p }, { geo });
        });
        const onDragMove = ctx.on((e: any) => {
            const s = now;
            const geo: Geo = e.rects ?? s.geo ?? {};
            const p = dragAt(e, geo);
            if (p && s.sel) setSel({ a: s.sel.a, b: p }, { geo });
        });
        const onDragEnd = onDragMove;
        // (A double-click: the word; a click soon after it: the line; a plain click: nothing.)
        const onDblClick = ctx.on(
            (e: any) => {
                if (mouse && !e.shiftKey) return;
                const p = posAt(e.x, e.y, e.rects ?? {});
                if (!p) return;
                const t = textOf(shownLines.find((l: any) => l?.$id === p.id));
                let a = Math.min(p.col, Math.max(0, t.length - 1));
                if (!WORD.test(t[a] ?? " ")) return;
                let b = a;
                while (a > 0 && WORD.test(t[a - 1]!)) a--;
                while (b < t.length && WORD.test(t[b]!)) b++;
                setSel({ a: { id: p.id, col: a }, b: { id: p.id, col: b } }, { dbl: { time: e.time, id: p.id } });
            },
            { rects: true },
        );
        const onClick = ctx.on((e: any) => {
            const s = now;
            if (mouse && !e.shiftKey && !s.sel) return;
            if (s.dbl && e.time - s.dbl.time < 500) {
                const t = textOf(shownLines.find((l: any) => l?.$id === s.dbl.id));
                setSel({ a: { id: s.dbl.id, col: 0 }, b: { id: s.dbl.id, col: t.length } }, { dbl: null });
            } else if (s.sel || s.dbl) setSel(null, { dbl: null });
        });
        const sp = span(sel, shownLines);
        const cols = Number(node?.cols) || 80;
        const selBoxes = sp
            ? Array.from({ length: sp.j - sp.i + 1 }, (_, n) => {
                  const k = sp.i + n;
                  const from = k === sp.i ? sp.c : 0;
                  const to = k === sp.j ? sp.d : Math.max(cols, textOf(shownLines[k]).length);
                  return to > from ? h("div", { key: `sel${k}`, class: "sel", style: { left: `calc(${from} * 1ch)`, width: `calc(${to - from} * 1ch)`, top: `calc(${k} * var(--pty-line))` } }) : null;
              })
            : null;
        const style: Record<string, string> = {};
        const height = params.height === "rows" ? rows : content ? (node?.alt ? rows : used) : params.height;
        // (Not in `lh`: on this element, it would be its parent's line height.)
        if (blank) style.height = "0px";
        else if (typeof height === "number") style.height = content ? `calc(${height} * var(--pty-line) + var(--pty-strip))` : `calc(${height} * var(--pty-line))`;
        if (content) style["max-height"] = "calc(var(--pty-cap) + var(--pty-strip))";
        const shown = content && !node?.alt ? lines.slice(0, used) : lines;
        return h(
            "div",
            {
                class: `pty${live ? "" : " ended"}${content ? " content-mode" : ""}`,
                // (Counts as drawing nothing, for its cell: see the host's dom.ts.)
                ...(blank ? { "data-blank": "" } : {}),
                tabindex: 0,
                style,
                onKeyDown,
                onPaste,
                onCopy: ctx.on(copy),
                onResize,
                // (Not measured yet: also once drawn, a size its box may have had before.)
                ...(node?.sized === false ? { measure: 1, onMeasure: onResize } : {}),
                // (Ended, a terminal no longer takes the focus; unless it's sticky: a pop, to be read.)
                ...(node?.focus !== undefined && (live || node?.sticky) ? { focus: node.focus } : {}),
            },
            h("span", { class: "probe", "data-measure": "ch" }, "MMMMMMMMMM"),
            // (Past the view's end, or the box's when the view scrolls: stuck to the bottom, the
            // lines shown end there.)
            squashed && !blank
                ? h("div", { class: "cur squashed", style: { left: `calc(${Number(cur.x) || 0} * 1ch)`, top: `min(${used} * var(--pty-line), 100% - var(--pty-strip))` } })
                : null,
            content ? h("span", { class: "sizer", "data-measure": "max" }) : null,
            h(
                "div",
                { class: "view", stick: "bottom", "data-measure": "view", "data-keep": "view" },
                h(
                    "div",
                    { class: "content", "data-measure": "content", drag: { threshold: 3 }, onDragStart, onDragMove, onDragEnd, onDblClick, onClick, ...mouseHandlers, ...(onWheel ? { onWheel } : {}) },
                    shown.map((_, i) => ctx.render("lines", i, { component: "buche:pty-line" })),
                    selBoxes,
                    // (Not past the lines shown: quiet, it would push the first one out of view.)
                    cur.visible !== false && live && !squashed && top < shown.length ? h("div", { class: "cur", style: { left: `calc(${Number(cur.x) || 0} * 1ch)`, top: `calc(${top} * var(--pty-line))` } }) : null,
                ),
            ),
        );
    },
};
