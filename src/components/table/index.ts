// `buche:table`: a table of rows (aesthetic's Table, ported: a confined component). Keyboard
// first: a cursor (a cell, or a whole row), a shift-extended focus, marked rows (x), sorting,
// inline editing, inserting, removing and moving rows, copying.
//
// Node: {rows: [...], columns?: [key | {key, label?, type?: "string"|"number"|"color", align?,
// width?, editable?, show?}], sortable?, editable?: true | {insert?, remove?, move?}, checkboxes?,
// rowDelete?, newRow?: {...}, autofocus?, actions?} (each also as a `$component` parameter). Rows
// may carry `$`-fields (`$id`: then marks follow the row, not its index): not shown. A column's
// `show`: the row's field to show instead of its value (a string, or styled text `{parts}`: a
// file's name in its kind's color, say), which is still what it sorts by, copies and edits.
// `actions`: keys of the program's own, `{key: action}` (a key as `KeyboardEvent.key` says it,
// "t", "F2", with "Ctrl+", "Alt+", "Meta+" before it if held): a name sends
// `{table: "action", action, indices, rows}` (the marked rows if the focus is on them, else the
// focused ones); `{edit: key}` edits that column of the row the cursor is on.
//
// Where things go:
// - the rows are state: edits, inserts, removals and moves are patches on `rows` (moving rows,
//   or inserting while sorted, makes what is shown the state's order);
// - the sort and the marks are overlay (`local: {sort, marks}`): UI state, saved with it;
// - the cursor, the focus and the editor are ephemeral (`ctx.state`);
// - Enter on a row (or a double-click, where nothing is editable) sends
//   `{table: "activate", index, row}`; c (or Cmd/Ctrl+C) copies, as tab-separated values;
// - what the user changes is also told the program (the state is its own: it may do something
//   with it, and send its state back as it sees it): `{table: "edit", index, key, value, old,
//   row}` (`row`: as it is now), `{table: "insert", index, row}`, `{table: "remove", indices,
//   rows}`, `{table: "reorder", order}` (state indices in their new order; null: a new row).
//
// The table is one boundary (rows can't be boundaries: a <table> holds no shadow hosts), with
// one handler of each kind on its root: what was hit comes as `data-at`.

import { STYLED_CSS, styled } from "../lib/styled.ts";

type Row = Record<string, any>;

interface Column {
    key: string;
    label: string;
    type?: "string" | "number" | "color";
    align?: "left" | "right" | "center";
    width?: string;
    editable?: boolean;
    show?: string;
}

interface Pos {
    r: number;
    c: number;
}

interface Model {
    v: number;
    cur: Pos;
    anchor: Pos | null;
    editing: { id: number; r: number; c: number; draft: string } | null;
    nextEdit: number;
    /** The key of a row just inserted: removed if left empty. */
    pendingNew: string | null;
    focus: number;
    flash: "" | "focus" | "marks";
    blink: string[];
    /** The overlay entry as last set (handlers outlive their render). */
    local: { sort?: { key: string; dir: 1 | -1 } | null; marks?: string[] };
}

const HEADER = -2; // cur.r of the header row
const TOPGAP = -1; // cur.r of the line above the first row
const ROW = -1; // cur.c when the whole row is selected

const ICONS: Record<string, string> = {
    up: "M8 13V3M4 7l4-4 4 4",
    down: "M8 3v10M4 9l4 4 4-4",
    close: "M4.5 4.5l7 7m0-7-7 7",
};

const KEYS = ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "Enter", "Escape", " ", "x", "+", "Backspace", "Delete", "c", "a"];
const EDIT_KEYS = ["Enter", "Escape", "Tab", "ArrowUp", "ArrowDown"];

const rowKey = (row: Row, i: number) => (row && (typeof row.$id === "string" || typeof row.$id === "number") ? `@${row.$id}` : `#${i}`);
const empty = (v: unknown) => v === null || v === undefined || v === "";

function columnsOf(given: unknown, rows: Row[]): Column[] {
    const keys: unknown[] = Array.isArray(given)
        ? given
        : [...new Set(rows.flatMap((r) => (r && typeof r === "object" ? Object.keys(r) : [])))].filter((k) => !k.startsWith("$"));
    return keys
        .map((c) => (typeof c === "string" ? { key: c, label: c } : c && typeof (c as Column).key === "string" ? { ...(c as Column), label: (c as Column).label ?? (c as Column).key } : null))
        .filter((c): c is Column => !!c);
}

function compare(a: unknown, b: unknown, col: Column): number {
    if (col.type === "number") return Number(a) - Number(b);
    return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: "base" });
}

export default {
    style: `
${STYLED_CSS}
.tbl { --ring: var(--bu-faint); position: relative; width: fit-content; max-width: 100%; outline: none; }
.tbl:focus-within { --ring: var(--bu-accent); }
table { border-collapse: collapse; font-family: var(--bu-font-mono); font-size: var(--bu-size); line-height: 1.5; color: var(--bu-fg); }
th { font-family: var(--bu-font-sans); font-size: 0.88em; font-weight: 600; color: var(--bu-muted); text-align: left;
     padding: 1px 8px; border-bottom: 1px solid var(--bu-border-strong); white-space: nowrap; user-select: none; }
.sortable th.col { cursor: pointer; }
.sortable th.col:hover, th.sorted { color: var(--bu-fg-strong); }
.sort { display: inline-block; width: 15px; text-align: right; color: var(--bu-accent); }
.icon { display: inline-block; width: 12px; height: 12px; vertical-align: -2px; }
.icon svg { display: block; width: 100%; height: 100%; }
td { padding: 1px 8px; border-bottom: 1px solid var(--bu-border); white-space: pre; vertical-align: top; user-select: none; }
tbody tr:hover td { background: var(--bu-bg-alt); }
tr.empty td { color: var(--bu-muted); font-family: var(--bu-font-sans); font-style: italic; text-align: center; }

tr.marked td:not(.gut) { color: var(--bu-mark-fg); background: var(--bu-mark-bg); }
tr.cur-row td:not(.gut) { background: var(--bu-sel-faint); }
td.sel, tr.row-sel td:not(.gut) { background: var(--bu-sel-faint); }
.tbl:focus-within :is(td.sel, tr.row-sel td:not(.gut)) { background: var(--bu-sel); }
.multi :is(td.sel, tr.row-sel td:not(.gut)) { background: var(--bu-sel); }
.multi:focus-within :is(td.sel, tr.row-sel td:not(.gut)) { background: var(--bu-sel-strong); }
.flash :is(td.sel, tr.row-sel td:not(.gut)), .flash-marks tr.marked td:not(.gut) { animation: flash 0.4s ease-out; }
@keyframes flash { from { background: var(--bu-accent); color: var(--bu-accent-fg); } }
:is(td, th).cur { box-shadow: inset 0 0 0 1px var(--ring); }
.tbl:focus-within th.cur, .tbl:focus-within tr.row-cur th { color: var(--bu-fg-strong); }
tr.row-cur > :not(.gut) { box-shadow: inset 0 1px var(--ring), inset 0 -1px var(--ring); }
tr.row-cur > .first { box-shadow: inset 0 1px var(--ring), inset 0 -1px var(--ring), inset 1px 0 var(--ring); }
tr.row-cur > .last { box-shadow: inset 0 1px var(--ring), inset 0 -1px var(--ring), inset -1px 0 var(--ring); }
tr.row-cur > .first.last { box-shadow: inset 0 0 0 1px var(--ring); }
tr.blink td:not(.gut) { animation: blink 0.125s step-end 4; }
@keyframes blink { 50% { color: var(--bu-fg); background: transparent; } }

:is(td, th).check { width: 1px; padding: 1px 0 1px 3px; }
.dot { display: inline-block; width: 11px; height: 13px; vertical-align: -2px; position: relative; cursor: pointer; }
.dot::after { content: ""; position: absolute; left: 50%; top: 50%; width: 6px; height: 6px; margin: -3px 0 0 -3px; border-radius: 50%; background: var(--bu-faint); }
.dot:hover::after { background: var(--bu-muted); }
tr.marked .dot::after, .dot.all::after { background: var(--bu-mark-fg); transform: scale(1.3); }
.dot.some::after { background: var(--bu-mark-fg); }
:is(td, th).x { width: 1px; padding: 0 2px 0 0; vertical-align: middle; }
.row-x { display: block; width: 14px; height: 14px; padding: 2px; margin: 0; border: none; border-radius: 3px; background: none; color: var(--bu-muted); cursor: pointer; opacity: 0; }
.row-x .icon { width: 10px; height: 10px; display: block; }
tr:is(:hover, .cur-row, .row-cur) .row-x { opacity: 0.75; }
tbody tr .row-x:hover { opacity: 1; color: var(--bu-err); background: var(--bu-bg-alt); }

.swatch { display: inline-block; width: 11px; height: 11px; margin-right: 6px; vertical-align: -1px; border-radius: 2px; overflow: hidden;
          box-shadow: 0 0 0 1px var(--bu-border-strong);
          background: conic-gradient(var(--bu-border-strong) 25%, transparent 0 50%, var(--bu-border-strong) 0 75%, transparent 0) 0 0 / 6px 6px; }
.swatch > span { display: block; width: 100%; height: 100%; }

td.editing { padding: 0; }
.cell-input { font: inherit; color: var(--bu-fg-strong); background: var(--bu-bg); border: none; outline: 1.5px solid var(--bu-accent); outline-offset: -1.5px;
              padding: 1px 8px; margin: 0; min-width: 100%; box-sizing: border-box; display: block; field-sizing: content; }

/* the gutter (insertable tables): a + at each gap between rows; the cursor's gap, a line */
:is(td, th).gut { width: 16px; min-width: 16px; padding: 0; border: none; position: relative; background: none !important; box-shadow: none !important; }
.plus { position: absolute; left: 1px; bottom: -7px; width: 13px; height: 13px; padding: 0; margin: 0; border: none; border-radius: 3px; z-index: 2;
        background: var(--bu-bg); color: var(--bu-muted); box-shadow: inset 0 0 0 1px var(--bu-border-strong);
        font: 600 12px/13px var(--bu-font-mono); text-align: center; cursor: pointer; opacity: 0; }
tr:hover > .gut .plus { opacity: 1; }
.plus:hover { background: var(--bu-accent); color: var(--bu-accent-fg); box-shadow: none; }
.tbl:focus-within tr.gap > :not(.gut) { background-image: linear-gradient(to top, var(--gap, var(--bu-faint)) 1px, transparent 1px); }
.tbl:focus-within tr.gap.strong > :not(.gut) { --gap: var(--bu-accent); background-image: linear-gradient(to top, var(--gap) 2px, transparent 2px); }
.tbl:focus-within tr.gap.strong > .gut .plus { opacity: 1; background: var(--bu-accent); color: var(--bu-accent-fg); box-shadow: none; }
`,
    render(node: any, ctx: any): unknown {
        const { h } = ctx;
        const opt = (k: string) => (ctx.params ?? {})[k] ?? node?.[k];
        const rows: Row[] = Array.isArray(node?.rows) ? node.rows : [];
        const columns = columnsOf(opt("columns"), rows);
        const nc = columns.length;
        const ed = opt("editable");
        const can = (k: "insert" | "remove" | "move") => ed === true || (!!ed && typeof ed === "object" && !!ed[k]);
        const insertable = can("insert");
        const removable = can("remove");
        const movable = can("move");
        const sortable = !!opt("sortable");
        const checkboxes = !!opt("checkboxes");
        const rowDelete = removable && !!opt("rowDelete");
        const live = !ctx.ended;
        const anyEditable = live && columns.some((c) => c.editable);
        const isEditable = (c: number) => live && c >= 0 && !!columns[c]?.editable;

        let m: Model = ctx.state?.m;
        if (!m) {
            m = { v: 0, cur: { r: 0, c: ROW }, anchor: null, editing: null, nextEdit: 1, pendingNew: null, focus: opt("autofocus") ? 1 : 0, flash: "", blink: [], local: {} };
            ctx.setState({ m, v: 0 });
        }
        const model = m;
        model.local = ctx.local && typeof ctx.local === "object" ? ctx.local : {};
        const redraw = () => ctx.setState({ m: model, v: ++model.v });
        const setLocal = (patch: Partial<Model["local"]>) => {
            model.local = { ...model.local, ...patch };
            ctx.setLocal(model.local);
        };

        // ── The order shown (state indices) ──
        const sort = model.local.sort && columns.some((c) => c.key === model.local.sort!.key) ? model.local.sort : null;
        const order = rows.map((_, i) => i);
        if (sort) {
            const col = columns.find((c) => c.key === sort.key)!;
            order.sort((a, b) => {
                const [x, y] = [rows[a]?.[sort.key], rows[b]?.[sort.key]];
                if (empty(x) || empty(y)) return Number(empty(x)) - Number(empty(y)); // (empties last)
                return sort.dir * compare(x, y, col) || a - b;
            });
        }
        const n = order.length;
        const keyAt = (r: number) => rowKey(rows[order[r]!]!, order[r]!);
        const marks = new Set(Array.isArray(model.local.marks) ? model.local.marks : []);
        // (Marks of rows gone: not shown, dropped at the next change.)
        const liveKeys = new Set(order.map((_, r) => keyAt(r)));

        // ── The cursor ──
        const validR = (r: number) => (r === HEADER && (sortable || checkboxes)) || (r === TOPGAP && insertable && live) || (r >= 0 && r < n);
        const cur = model.cur;
        cur.c = Math.max(ROW, Math.min(nc - 1, cur.c));
        if (model.anchor && (model.anchor.r >= n || (model.anchor.c === ROW) !== (cur.c === ROW))) model.anchor = null;
        if (!validR(cur.r)) cur.r = n ? Math.max(0, Math.min(n - 1, cur.r)) : insertable && live ? TOPGAP : HEADER;
        if (model.editing && (model.editing.r >= n || !isEditable(model.editing.c))) model.editing = null;

        const selection = () => {
            if (model.cur.r < 0 || !n) return null;
            const a = model.anchor ?? model.cur;
            return { r0: Math.min(a.r, model.cur.r), r1: Math.max(a.r, model.cur.r), c0: Math.min(a.c, model.cur.c), c1: Math.max(a.c, model.cur.c) };
        };
        const focusRows = () => {
            const s = selection();
            return s ? Array.from({ length: s.r1 - s.r0 + 1 }, (_, i) => s.r0 + i) : [];
        };
        const step = (d: number) => {
            let r = model.cur.r + d;
            while (r >= HEADER && r < n && !validR(r)) r += d;
            if (validR(r)) model.cur.r = r;
        };
        const hmove = (d: number) => {
            const c = model.cur;
            if (c.c === ROW) c.c = d > 0 ? 0 : nc - 1;
            else if (c.c + d < 0 || c.c + d >= nc) c.c = ROW;
            else c.c += d;
        };

        // ── Marks ──
        const setMarks = (s: Set<string>) => setLocal({ marks: [...s].filter((k) => liveKeys.has(k)) });
        const toggleMarks = (rs = focusRows()) => {
            const s = new Set([...marks].filter((k) => liveKeys.has(k)));
            const all = rs.every((r) => s.has(keyAt(r)));
            for (const r of rs) all ? s.delete(keyAt(r)) : s.add(keyAt(r));
            setMarks(s);
        };
        const allOrNone = () => setMarks(marks.size && [...marks].some((k) => liveKeys.has(k)) ? new Set() : new Set(order.map((_, r) => keyAt(r))));
        const markedRows = () => order.map((_, r) => r).filter((r) => marks.has(keyAt(r)));
        /** The marked rows, if the focus is on them; else (confirm) mark the focus, blink, and
         *  act on the next press. */
        const withSelection = (fn: (rs: number[]) => void) => {
            const focus = focusRows();
            if (focus.every((r) => marks.has(keyAt(r)))) {
                const rs = markedRows();
                if (rs.length) fn(rs);
                return;
            }
            const s = new Set(marks);
            for (const r of focus) s.add(keyAt(r));
            setMarks(s);
            model.blink = focus.map(keyAt);
            redraw();
            ctx.after(500, () => {
                model.blink = [];
                redraw();
            });
        };

        // ── Changes (patches on the rows) ──
        /** Marks keyed by index follow their rows: `to[i]` is the new index of row i (or -1). */
        const remap = (to: number[], extra?: Set<string>) => {
            const s = new Set<string>();
            for (const k of extra ?? marks) {
                if (k.startsWith("#")) {
                    const j = to[Number(k.slice(1))];
                    if (j !== undefined && j >= 0) s.add(`#${j}`);
                } else s.add(k);
            }
            return s;
        };
        const removeRows = (rs: number[]) => {
            if (!rs.length) return;
            const gone = [...new Set(rs.map((r) => order[r]!))].sort((a, b) => b - a);
            const goneSet = new Set(gone);
            let j = 0;
            const to = rows.map((_, i) => (goneSet.has(i) ? -1 : j++));
            const s = remap(to);
            for (const i of gone) s.delete(rowKey(rows[i]!, i));
            ctx.update(gone.map((i) => ({ op: "remove", path: `/rows/${i}` })));
            ctx.send({ table: "remove", indices: [...gone].reverse(), rows: [...gone].reverse().map((i) => rows[i]) });
            if (marks.size) setLocal({ marks: [...s] });
            if (model.pendingNew && gone.some((i) => rowKey(rows[i]!, i) === model.pendingNew)) model.pendingNew = null;
            model.anchor = null;
            model.cur.r = Math.max(0, Math.min(Math.min(...rs), n - gone.length - 1));
            if (n - gone.length === 0) model.cur.r = insertable ? TOPGAP : HEADER;
            redraw();
        };
        /** Make the order shown the state's: `next` (state indices, in their new order). */
        const reorder = (next: (number | Row)[]) => {
            const to = rows.map(() => -1);
            next.forEach((x, j) => typeof x === "number" && (to[x] = j));
            ctx.update([{ op: "replace", path: "/rows", value: next.map((x) => (typeof x === "number" ? rows[x] : x)) }]);
            ctx.send({ table: "reorder", order: next.map((x) => (typeof x === "number" ? x : null)) });
            setLocal({ sort: null, ...(marks.size ? { marks: [...remap(to)] } : {}) });
        };
        const moveRows = (d: number) => {
            const s = selection();
            if (!s || s.r0 + d < 0 || s.r1 + d >= n) return;
            const next = order.slice();
            const block = next.splice(s.r0, s.r1 - s.r0 + 1);
            next.splice(s.r0 + d, 0, ...block);
            reorder(next);
            model.cur.r += d;
            if (model.anchor) model.anchor.r += d;
            redraw();
        };
        const insertAt = (g: number) => {
            if (!insertable || !live) return;
            if (model.editing) commitEdit(false);
            const template = opt("newRow");
            const row: Row = template && typeof template === "object" ? { ...template } : Object.fromEntries(columns.map((c) => [c.key, null]));
            if (sort) {
                const next: (number | Row)[] = order.slice();
                next.splice(g, 0, row);
                reorder(next);
            } else {
                const at = g < n ? order[g]! : rows.length;
                const to = rows.map((_, i) => (i >= at ? i + 1 : i));
                ctx.update([{ op: "add", path: `/rows/${at}`, value: row }]);
                ctx.send({ table: "insert", index: at, row });
                if (marks.size) setLocal({ marks: [...remap(to)] });
            }
            model.pendingNew = rowKey(row, g);
            model.anchor = null;
            model.cur = { r: g, c: columns.findIndex((c) => c.editable) };
            model.focus++;
            if (model.cur.c !== ROW) model.editing = { id: model.nextEdit++, r: g, c: model.cur.c, draft: "" };
            redraw();
        };
        const setCell = (r: number, c: number, value: unknown) => {
            const i = order[r]!;
            const key = columns[c]!.key;
            const old = rows[i]?.[key];
            if (value === old || (value === "" && empty(old))) return;
            ctx.update([{ op: rows[i] && key in rows[i]! ? "replace" : "add", path: `/rows/${i}/${key}`, value }]);
            ctx.send({ table: "edit", index: i, key, value, old: old ?? null, row: { ...rows[i], [key]: value } });
        };
        const parse = (col: Column, s: string) => {
            if (col.type !== "number") return s;
            if (s.trim() === "") return null;
            const v = Number(s);
            return Number.isFinite(v) ? v : s;
        };
        const isEmptyRow = (row: Row, patch?: [string, unknown]) =>
            columns.every((c) => empty(patch && patch[0] === c.key ? patch[1] : row?.[c.key]));

        // ── Editing ──
        const startEdit = () => {
            const c = model.cur;
            if (c.r < 0 || !isEditable(c.c)) return;
            model.anchor = null;
            const v = rows[order[c.r]!]?.[columns[c.c]!.key];
            model.editing = { id: model.nextEdit++, r: c.r, c: c.c, draft: v === null || v === undefined ? "" : String(v) };
            redraw();
        };
        /** Done: the value goes in; `leave` (Enter, the focus gone): a new row left empty goes. */
        function commitEdit(refocus: boolean, leave = false, value?: string) {
            const e = model.editing;
            if (!e) return;
            model.editing = null;
            if (refocus) model.focus++;
            const col = columns[e.c]!;
            const v = parse(col, value ?? e.draft);
            const row = rows[order[e.r]!]!;
            if (leave && model.pendingNew === keyAt(e.r) && isEmptyRow(row, [col.key, v])) {
                removeRows([e.r]);
                return;
            }
            setCell(e.r, e.c, v);
            redraw();
        }
        const cancelEdit = () => {
            const e = model.editing;
            if (!e) return;
            model.editing = null;
            model.focus++;
            if (model.pendingNew === keyAt(e.r) && isEmptyRow(rows[order[e.r]!]!)) removeRows([e.r]);
            else redraw();
        };
        const tabTo = (d: number, value: string) => {
            let c = model.cur.c + d;
            while (c >= 0 && c < nc && !isEditable(c)) c += d;
            commitEdit(true, false, value);
            if (c >= 0 && c < nc) {
                model.cur.c = c;
                startEdit();
            }
        };

        // ── Others ──
        const cycleSort = (c: number) => {
            if (!sortable) return;
            if (model.editing) commitEdit(false);
            const key = columns[c]!.key;
            const next = !sort || sort.key !== key ? { key, dir: 1 as const } : sort.dir === 1 ? { key, dir: -1 as const } : null;
            // (The cursor stays on its row.)
            const at = model.cur.r >= 0 ? order[model.cur.r] : undefined;
            setLocal({ sort: next });
            if (at !== undefined) {
                const o = rows.map((_, i) => i);
                if (next) {
                    const col = columns[c]!;
                    o.sort((a, b) => {
                        const [x, y] = [rows[a]?.[key], rows[b]?.[key]];
                        if (empty(x) || empty(y)) return Number(empty(x)) - Number(empty(y));
                        return next.dir * compare(x, y, col) || a - b;
                    });
                }
                model.cur.r = o.indexOf(at);
            }
            model.anchor = null;
            redraw();
        };
        const activate = (r: number) => ctx.send({ table: "activate", index: order[r], row: rows[order[r]!] });
        const copy = () => {
            const s = selection();
            if (!s) return;
            const onMarks = marks.size > 0 && focusRows().every((r) => marks.has(keyAt(r)));
            const cols = onMarks || s.c0 === ROW ? columns : columns.slice(s.c0, s.c1 + 1);
            const rs = onMarks ? markedRows() : focusRows();
            const clean = (v: unknown) => (empty(v) ? "" : String(v).replace(/[\t\n\r]+/g, " "));
            ctx.copy(rs.map((r) => cols.map((c) => clean(rows[order[r]!]?.[c.key])).join("\t")).join("\n"));
            model.flash = onMarks ? "marks" : "focus";
            redraw();
            ctx.after(400, () => {
                model.flash = "";
                redraw();
            });
        };
        const canClear = () => {
            const s = selection();
            if (!s || s.c0 === ROW) return false;
            for (let c = s.c0; c <= s.c1; c++) if (isEditable(c)) return true;
            return false;
        };
        const clearCells = () => {
            const s = selection()!;
            const ops: unknown[] = [];
            for (let r = s.r0; r <= s.r1; r++) {
                for (let c = s.c0; c <= s.c1; c++) {
                    const i = order[r]!;
                    const key = columns[c]!.key;
                    if (isEditable(c) && !empty(rows[i]?.[key])) {
                        ops.push({ op: "replace", path: `/rows/${i}/${key}`, value: null });
                        ctx.send({ table: "edit", index: i, key, value: null, old: rows[i]![key], row: { ...rows[i], [key]: null } });
                    }
                }
            }
            if (ops.length) ctx.update(ops);
        };

        // ── The program's own keys ──
        const actionsOpt = opt("actions");
        const actions: Record<string, unknown> = actionsOpt && typeof actionsOpt === "object" ? actionsOpt : {};
        const actionOf = (e: any) => actions[`${e.ctrlKey ? "Ctrl+" : ""}${e.altKey ? "Alt+" : ""}${e.metaKey ? "Meta+" : ""}${e.key}`];
        const runAction = (a: unknown) => {
            const onRows = model.cur.r >= 0;
            if (a && typeof a === "object" && typeof (a as { edit?: unknown }).edit === "string") {
                const c = columns.findIndex((col) => col.key === (a as { edit: string }).edit);
                if (!onRows || !isEditable(c)) return;
                model.cur.c = c;
                return startEdit();
            }
            if (typeof a !== "string" || !onRows) return;
            const focus = focusRows();
            const rs = marks.size && focus.every((r) => marks.has(keyAt(r))) ? markedRows() : focus;
            ctx.send({ table: "action", action: a, indices: rs.map((r) => order[r]), rows: rs.map((r) => rows[order[r]!]) });
        };

        // ── Handlers (one of each, on the root) ──
        const onKeyDown = ctx.on(
            (e: any) => {
                if (model.editing) return;
                const action = actionOf(e);
                if (action !== undefined) return runAction(action);
                const k = e.key;
                const c = model.cur;
                const onRows = c.r >= 0;
                const mod = e.metaKey || e.ctrlKey;
                if (k === "ArrowUp" || k === "ArrowDown") {
                    const d = k === "ArrowUp" ? -1 : 1;
                    if (e.altKey && movable && live && onRows) return moveRows(d);
                    if (e.shiftKey && onRows) {
                        model.anchor ??= { ...c };
                        c.r = Math.max(0, Math.min(n - 1, c.r + d));
                    } else {
                        model.anchor = null;
                        step(d);
                    }
                } else if (k === "ArrowLeft" || k === "ArrowRight") {
                    const d = k === "ArrowLeft" ? -1 : 1;
                    if (e.shiftKey && onRows) {
                        model.anchor ??= { ...c };
                        if (c.c !== ROW) c.c = Math.max(0, Math.min(nc - 1, c.c + d));
                    } else {
                        model.anchor = null;
                        hmove(d);
                    }
                } else if (k === "Home" || k === "End") {
                    model.anchor = null;
                    c.c = k === "Home" ? 0 : nc - 1;
                } else if (k === "Escape") {
                    if (model.anchor) model.anchor = null;
                    else if (marks.size) return setMarks(new Set());
                } else if ((k === "x" || k === " ") && !mod) {
                    if (onRows) return toggleMarks();
                    if (c.r === HEADER && n) return allOrNone();
                } else if (k === "a" && mod) {
                    if (n) return allOrNone();
                } else if (k === "Enter") {
                    if (c.r === HEADER && c.c !== ROW) return cycleSort(c.c);
                    if (c.r === TOPGAP) return insertAt(0);
                    if (onRows && isEditable(c.c)) return startEdit();
                    if (onRows) return activate(c.r);
                } else if (k === "+") {
                    if (c.r >= TOPGAP) return insertAt(c.r + 1);
                } else if (k === "Backspace" || k === "Delete") {
                    if (e.shiftKey) {
                        if (canClear()) clearCells();
                        return;
                    }
                    if (removable && live && onRows) return withSelection(removeRows);
                } else if (k === "c") {
                    if (onRows) copy();
                    return;
                } else return;
                redraw();
            },
            { prevent: [...KEYS, ...Object.keys(actions).filter((k) => !/^(Ctrl|Alt|Meta)\+/.test(k))] },
        );
        const hit = (e: any): [string, number, number] | null => {
            const at = typeof e.at === "string" ? e.at.split(":") : null;
            return at ? [at[0], Number(at[1]), Number(at[2] ?? ROW)] : null;
        };
        const onMouseDown = ctx.on((e: any) => {
            const t = hit(e);
            if (model.editing) {
                if (t && t[0] === "d" && t[1] === model.editing.r && t[2] === model.editing.c) return;
                commitEdit(false);
            }
            if (!t) return;
            const [what, a, b] = t;
            if (what === "h" && validR(HEADER)) {
                model.cur = { r: HEADER, c: a };
                model.anchor = null;
                return redraw();
            }
            if (what !== "d" && what !== "g") return;
            const pos = { r: a, c: what === "g" || model.cur.c === ROW ? ROW : b };
            if (e.metaKey || e.ctrlKey) {
                model.anchor = null;
                model.cur = pos;
                toggleMarks([a]);
                return redraw();
            }
            if (e.shiftKey && model.cur.r >= 0 && (model.cur.c === ROW) === (pos.c === ROW)) model.anchor ??= { ...model.cur };
            else model.anchor = null;
            model.cur = pos;
            redraw();
        });
        const onClick = ctx.on((e: any) => {
            const t = hit(e);
            if (!t) return;
            const [what, a] = t;
            if (what === "k") return a === HEADER ? allOrNone() : toggleMarks([a]);
            if (what === "x") return removeRows([a]);
            if (what === "p") return insertAt(a);
            if (what === "h") return cycleSort(a);
        });
        const onDblClick = ctx.on((e: any) => {
            const t = hit(e);
            if (!t || t[0] !== "d" || model.editing) return;
            if (isEditable(t[2])) {
                model.cur = { r: t[1], c: t[2] };
                return startEdit();
            }
            activate(t[1]);
        });

        // ── The editor's handlers ──
        const e = model.editing;
        const editId = e?.id;
        const onInput = ctx.on((ev: any) => {
            const ed = model.editing;
            if (ed && ed.id === editId && typeof ev.value === "string") ed.draft = ev.value;
        });
        const onEditKey = ctx.on(
            (ev: any) => {
                const ed = model.editing;
                if (!ed || ed.id !== editId) return;
                const value = typeof ev.value === "string" ? ev.value : ed.draft;
                const k = ev.key;
                if (k === "Escape") cancelEdit();
                else if (k === "Enter") commitEdit(true, true, value);
                else if (k === "ArrowUp" || k === "ArrowDown") {
                    commitEdit(true, false, value);
                    step(k === "ArrowUp" ? -1 : 1);
                    redraw();
                } else if (k === "Tab") tabTo(ev.shiftKey ? -1 : 1, value);
            },
            { prevent: EDIT_KEYS, stop: true },
        );
        const onBlur = ctx.on((ev: any) => {
            if (model.editing?.id === editId) commitEdit(false, true, typeof ev.value === "string" ? ev.value : undefined);
        });

        // ── Drawing ──
        const s = selection();
        const multi = !!s && !!model.anchor && (s.r0 !== s.r1 || s.c0 !== s.c1);
        const align = (col: Column) => col.align ?? (col.type === "number" ? "right" : "left");
        const icon = (name: string) =>
            h("span", { class: "icon" }, h("svg", { viewBox: "0 0 16 16", fill: "none", stroke: "currentColor", "stroke-width": "1.5", "stroke-linecap": "round", "stroke-linejoin": "round" }, h("path", { d: ICONS[name] })));
        const display = (v: unknown, col: Column, row?: Row) => {
            const shown = col.show ? row?.[col.show] : undefined;
            if (shown && typeof shown === "object") return styled(h, shown);
            if (shown !== undefined && shown !== null) return String(shown);
            if (empty(v)) return "";
            if (col.type === "color") return [h("span", { class: "swatch" }, h("span", { style: { background: String(v) } })), String(v)];
            return String(v);
        };
        const gapAt = !e && live && insertable ? (cur.r === TOPGAP ? 0 : cur.r >= 0 ? cur.r + 1 : null) : null;
        const markedShown = order.filter((_, r) => marks.has(keyAt(r))).length;
        const plus = (g: number) => h("button", { class: "plus", tabindex: -1, title: "Insert row", "data-at": `p:${g}` }, "+");

        const head = h(
            "tr",
            { class: [cur.r === HEADER && cur.c === ROW ? "row-cur" : "", gapAt === 0 ? "gap strong" : ""].join(" ") },
            insertable && live ? h("th", { class: "gut" }, plus(0)) : null,
            checkboxes ? h("th", { class: "check first", "data-at": `k:${HEADER}` }, h("span", { class: `dot ${markedShown && markedShown === n ? "all" : markedShown ? "some" : ""}` })) : null,
            columns.map((col, c) => {
                const sorted = sort?.key === col.key;
                return h(
                    "th",
                    {
                        key: col.key,
                        class: ["col", c === 0 && !checkboxes ? "first" : "", c === nc - 1 && !rowDelete ? "last" : "", sorted ? "sorted" : "", cur.r === HEADER && cur.c === c ? "cur" : ""].join(" "),
                        style: { "text-align": align(col), ...(col.width ? { width: col.width } : {}) },
                        "data-at": `h:${c}`,
                        ...(cur.r === HEADER && cur.c === c ? { reveal: model.v } : {}),
                    },
                    col.label,
                    sortable ? h("span", { class: "sort" }, sorted ? icon(sort!.dir === 1 ? "up" : "down") : "") : null,
                );
            }),
            rowDelete ? h("th", { class: "x last" }) : null,
        );

        // (Each row is memoized on what it's drawn from: a cursor move draws two rows again, not
        // the table. The row being edited never is: its field's handlers are this render's.)
        const layout = JSON.stringify([columns, insertable && live, checkboxes, rowDelete]);
        const body = order.map((i, r) => {
            const row = rows[i]!;
            const key = keyAt(r);
            const isCur = cur.r === r;
            const inSel = !!s && r >= s.r0 && r <= s.r1;
            const cells = `${isCur ? `${cur.c}:${model.v}` : ""}|${inSel && s!.c0 !== ROW ? `${s!.c0}:${s!.c1}` : ""}`;
            const editingHere = e && e.r === r ? {} : null;
            return ctx.memo(key, [row, r, cells, editingHere, layout, ...rowClasses(r, key, isCur, inSel)], () => drawRow(row, r, key, isCur, inSel));
        });
        function rowClasses(r: number, key: string, isCur: boolean, inSel: boolean): string[] {
            return [
                marks.has(key) ? "marked" : "",
                isCur && cur.c === ROW ? "row-cur" : "",
                isCur && cur.c !== ROW && !model.anchor ? "cur-row" : "",
                inSel && s!.c0 === ROW ? "row-sel" : "",
                gapAt === r + 1 ? `gap${cur.r === TOPGAP ? " strong" : ""}` : "",
                model.blink.includes(key) ? "blink" : "",
            ].filter(Boolean);
        }
        function drawRow(row: Row, r: number, key: string, isCur: boolean, inSel: boolean): unknown {
            const cls = rowClasses(r, key, isCur, inSel).join(" ");
            return h(
                "tr",
                { key, class: cls, ...(isCur && cur.c === ROW ? { reveal: model.v } : {}) },
                insertable && live ? h("td", { class: "gut", "data-at": `g:${r}` }, plus(r + 1)) : null,
                checkboxes ? h("td", { class: "check first", "data-at": `k:${r}` }, h("span", { class: "dot" })) : null,
                columns.map((col, c) => {
                    const editing = e && e.r === r && e.c === c;
                    const here = isCur && cur.c === c;
                    const props: Record<string, unknown> = {
                        key: col.key,
                        class: [c === 0 && !checkboxes ? "first" : "", c === nc - 1 && !rowDelete ? "last" : "", here ? "cur" : "", inSel && s!.c0 !== ROW && c >= s!.c0 && c <= s!.c1 ? "sel" : "", editing ? "editing" : ""]
                            .filter(Boolean)
                            .join(" "),
                        style: { "text-align": align(col) },
                        "data-at": `d:${r}:${c}`,
                        ...(here ? { reveal: model.v } : {}),
                    };
                    if (editing) {
                        return h(
                            "td",
                            props,
                            h("input", {
                                class: "cell-input",
                                value: e!.draft,
                                spellcheck: "false",
                                autocomplete: "off",
                                style: { "text-align": align(col) },
                                focus: `edit${e!.id}`,
                                onInput,
                                onKeyDown: onEditKey,
                                onBlur,
                            }),
                        );
                    }
                    return h("td", props, display(row?.[col.key], col, row));
                }),
                rowDelete ? h("td", { class: "x last" }, h("button", { class: "row-x", tabindex: -1, title: "Delete row", "data-at": `x:${r}` }, icon("close"))) : null,
            );
        }
        if (!n) {
            const span = nc + (checkboxes ? 1 : 0) + (rowDelete ? 1 : 0);
            body.push(
                h("tr", { key: "-empty", class: "empty" }, insertable && live ? h("td", { class: "gut" }) : null, h("td", { colspan: span }, insertable && live ? "empty — press + to add a row" : "empty")),
            );
        }

        return h(
            "div",
            {
                class: ["tbl", sortable ? "sortable" : "", multi ? "multi" : "", model.flash === "focus" ? "flash" : model.flash === "marks" ? "flash-marks" : ""].filter(Boolean).join(" "),
                tabindex: 0,
                ...(model.focus ? { focus: model.focus } : {}),
                onKeyDown,
                onMouseDown,
                onClick,
                onDblClick,
            },
            h("table", null, h("thead", null, head), h("tbody", null, body)),
        );
    },
};
