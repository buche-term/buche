// A shell's cells (coquille's view.rs), as buche's window workspace holds them: its prompt,
// in the prompt of the prompt column its tab holds (`buche:prompt`), and its commands' cells,
// in that column or where their zone put them (`buche:entry`). Each is a boundary (typing
// redraws the prompt alone).
//
//   prompt: {context, color, label, icon, bindings, text, selection, v, highlight: {rid, parts},
//            filigrane, focus}
//   entry:  {$id, submission: {content, context}, status, code, background, fill?,
//            term: <a scope: the command's terminal, `buche:pty`>,
//            ui: <a scope: what the command draws, from its own channel>}
//           | {$id, error: {error_type, message}}
//          (and `bindings`: the prompt's inherited ones, `inherit: true`, for the keys pressed
//          anywhere in the cell, its terminal or what it draws)
//
// What they say to the shell:
//
//   {prompt: "parse", text, request_id}             (highlight this; answered in `highlight`)
//   {prompt: "command", action, text, selection}    (a binding fired: submit, complete...)
//   {prompt: "command", action, text: "", selection, anchor: $id}
//                                                   (an inherited binding fired in a command's
//                                                   cell: what it runs goes relative to that cell)
//   {size: {cols, rows}}                            (what fits: new commands start at that size)
//   {prompt: "clear"}                               (Ctrl+L: the stream's spent cells go)
//   {kill: id}                                      (stop a command)
//
// The prompt's text is the user's while typing (`ctx.state`): the shell replaces it only when
// it says where the cursor goes (`v` counts the replacements). `buche:nest` draws a cell of a
// process relayed by another (a shell run in the shell), in the relaying one's scope.

import { canonicalChord, chordOf } from "../../core/chords.ts";
import { resolveColor } from "../lib/color.ts";
import { STYLED_CSS, plainText, styled } from "../lib/styled.ts";

// (A line's height in whole pixels: a fractional one leaves the stream's scroller short of its end.)
const FONT = `font-family: var(--bu-font-mono, monospace); font-size: var(--bu-size, 13px); line-height: round(calc(var(--bu-size, 13px) * 1.35), 1px);`;

type Part = { text: string; [k: string]: unknown };

/** `parts` (styled text) of an older text, made into `now`'s: what both start and end with keeps its
 *  parts; what's new between takes the style of what's just before it (typing at a word's end
 *  continues its color). Null if the parts aren't plain text runs. */
function carryOver(parts: unknown[], now: string): Part[] | null {
    if (!parts.every((x): x is Part => !!x && typeof x === "object" && typeof (x as Part).text === "string")) return null;
    const old = parts.map((x) => x.text).join("");
    if (old === now) return parts;
    let a = 0;
    const max = Math.min(old.length, now.length);
    while (a < max && old[a] === now[a]) a++;
    let b = 0;
    while (b < max - a && old[old.length - 1 - b] === now[now.length - 1 - b]) b++;
    const slice = (from: number, to: number): Part[] => {
        const out: Part[] = [];
        let at = 0;
        for (const x of parts) {
            const end = at + x.text.length;
            const s = Math.max(from, at);
            const e = Math.min(to, end);
            if (e > s) out.push({ ...x, text: x.text.slice(s - at, e - at) });
            at = end;
        }
        return out;
    };
    // (The style at the edit: the part holding the character before it (none: the first).)
    const at = a > 0 ? a - 1 : 0;
    let pos = 0;
    const around = parts.find((x) => (pos += x.text.length) > at) ?? parts[parts.length - 1];
    const middle = now.slice(a, now.length - b);
    return [...slice(0, a), ...(middle ? [{ ...(around ?? {}), text: middle } as Part] : []), ...slice(old.length - b, old.length)];
}

export const entry = {
    style: `
${STYLED_CSS}
.entry { ${FONT} }
.err { color: var(--bu-err, #e55); border: 1px solid currentColor; border-radius: 4px; padding: 3px 6px; white-space: pre-wrap; }
.ui { padding: 0 2px 2px; }
/* (No bottom padding: a terminal keeps a strip of its own there, for its squashed cursor.) */
.out { padding: 0 2px; }
/* (Its cell given a size, \`--buche-fill\`: the terminal fills it.) */
@container style(--buche-fill: 1) {
    .entry { height: 100%; display: flex; flex-direction: column; box-sizing: border-box; }
    .entry .out { flex: 1 1 auto; min-height: 0; }
    .entry .out > * { height: 100%; }
    .entry .ui.grow { flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; }
    .entry .ui.grow > * { flex: 1 0 auto; }
    .entry .out.quiet { flex: 0 0 auto; height: 0; padding: 0; overflow: hidden; --buche-fill: 0; }
    /* (Its padding stays as it was: still a cell of the stream, only taller (a cell of its own,
       in a pane: \`.cell\`, below).) */
}
/* (A cell of its own, in a carreau pane: the terminal fills it.) */
.entry.cell { height: 100%; display: flex; flex-direction: column; box-sizing: border-box; padding: 0; }
.entry.cell .out { flex: 1 1 auto; min-height: 0; }
.entry.cell .out, .entry.cell .ui { padding: 0; }
.entry.cell .out > * { height: 100%; }
/* (What it draws, beside a quiet terminal or none: given the space too (an editor, a frame fill it; the rest grows
   past it as it needs).) */
.entry.cell .ui.grow { flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; }
.entry.cell .ui.grow > * { flex: 1 0 auto; }
/* (The quiet terminal beside it shows nothing: out of sight, at the size it measures alone.) */
.entry.cell .out.quiet { flex: 0 0 auto; height: 0; padding: 0; overflow: hidden; --buche-fill: 0; }
`,
    render(node: any, ctx: any): unknown {
        const { h } = ctx;
        if (node?.error) {
            const e = node.error;
            return h("div", { class: "entry" }, h("div", { class: "err" }, `${e.error_type ? `${e.error_type}: ` : ""}${e.message ?? ""}`));
        }
        // (What was run, where, its status: the cell's header shows them, its tab's \`long\`.)
        const status = String(node?.status ?? "running");
        // (A ui: the terminal beside it is quiet (what's printed goes to a tab of its own: the
        // shell's view.rs), and the ui takes the space.)
        const quiet = !!node?.ui;
        // (The prompt's inherited bindings: with the focus anywhere in the cell, they run as in
        // the prompt, but relative to this cell (`anchor`), with no text of the prompt's.)
        const byChord = new Map<string, any>();
        if (node?.bindings && typeof node.bindings === "object" && !ctx.ended) {
            for (const [chord, action] of Object.entries(node.bindings)) {
                const c = canonical(chord);
                if (c && action && typeof action === "object" && (action as any).inherit) byChord.set(c, action);
            }
        }
        const keyProps = byChord.size
            ? {
                  keys: { chords: [...byChord.keys()].sort(), within: true },
                  onKey: ctx.on((e: any) => {
                      const action = byChord.get(chordOf(e));
                      if (!action || e.repeat) return;
                      ctx.send({ prompt: "command", action: { ...action }, text: "", selection: { start: 0, end: 0 }, anchor: String(node.$id ?? "") });
                  }),
              }
            : {};
        return h(
            "div",
            // (Hollow: a terminal that shows nothing (a `cd`), and nothing else, makes the entry
            // empty: its cell shows only its header.)
            { class: `entry ${status}${node?.fill ? " cell" : ""}`, "data-hollow": "", ...keyProps },
            node?.ui ? h("div", { class: `ui${quiet ? " grow" : ""}` }, ctx.render("ui")) : null,
            node?.term ? h("div", { class: `out${quiet ? " quiet" : ""}`, "data-hollow": "" }, ctx.render("term")) : null,
        );
    },
};

// ── The prompt ──────────────────────────────────────────────────────────────

/** A binding's chord, as the page says chords (`Ctrl+KeyD`); null for the virtual ones. */
/** Where Ctrl+W's deletion starts, from `at` back (as CodeMirror's deleteGroupBackward, old buche's
 *  prompt's): the spaces before it, then the run of word characters, or else of other ones. */
export function wordStart(t: string, at: number): number {
    let i = at;
    while (i > 0 && /\s/.test(t[i - 1])) i--;
    const word = (c: string) => /[\p{L}\p{N}_]/u.test(c);
    if (i > 0) {
        const kind = word(t[i - 1]);
        while (i > 0 && !/\s/.test(t[i - 1]) && word(t[i - 1]) === kind) i--;
    }
    return i;
}

function canonical(chord: string): string | null {
    return chord === "Previous" || chord === "Next" ? null : canonicalChord(chord);
}

interface Draft {
    /** What the field holds (the user's). */
    text: string;
    /** The parse asked for last. */
    rid: number;
    /** The shell's replacement drawn last (`v`), and the field's generation (a replacement makes a new one). */
    v: number;
    gen: number;
    /** What the field was made with (text, selection), and its selection now. */
    base: string;
    bsel: { start: number; end: number };
    sel: { start: number; end: number };
    /** The size last said to fit. */
    cols?: number;
    rows?: number;
}

export const prompt = {
    style: `
${STYLED_CSS}
/* As buche's prompt: a dim accent rectangle crowned by a brighter accent line, the context in
   small type on top, then the editor. */
.prompt { ${FONT} display: flex; flex-direction: column; gap: 2px; padding: 2px 8px 4px 22px;
    background: color-mix(in srgb, var(--prompt-accent, transparent) 6%, transparent);
    border-top: 2px solid color-mix(in srgb, var(--prompt-accent, var(--buche-prompt-line-default, transparent)) var(--buche-prompt-line, 50%), transparent); }
/* (\`--buche-prompt-line\`: how much of the accent the top line takes; the workspace makes it 100%
   while the prompt is selected in navigation mode, with \`--buche-prompt-line-default\` for a
   prompt with no accent.) */
/* (Where the cells' headers have their text: the context, then the command, line up.) */
.ctx { font-size: 11px; line-height: 14px; display: flex; white-space: pre; }
.ctx .styled-text-spaced { flex: 1; }
.editor { flex: none; display: grid; min-width: 0; }
.editor > * { grid-area: 1 / 1; margin: 0; padding: 0; border: 0; font: inherit; line-height: inherit; letter-spacing: inherit;
    white-space: pre-wrap; word-break: break-all; overflow-wrap: anywhere; }
.mirror { pointer-events: none; color: var(--bu-fg); }
.ghost { opacity: 0.35; }
textarea { background: transparent; color: transparent; caret-color: var(--bu-fg); resize: none; outline: none;
    field-sizing: content; min-height: 1lh; overflow: hidden; width: 100%; }
textarea::selection { background: color-mix(in srgb, var(--bu-accent, #7d7be5) 40%, transparent); color: transparent; }
.closed { filter: grayscale(1); opacity: 0.55; }
.closing { color: var(--bu-muted, #888); font-style: italic; }
.prompt { position: relative; }
.probe { position: absolute; visibility: hidden; white-space: pre; top: 0; left: 0;
    font-family: var(--pty-font, var(--bu-font-mono, monospace)); font-size: var(--pty-size, var(--bu-size, 13px));
    line-height: round(calc(var(--pty-size, var(--bu-size, 13px)) * var(--pty-lh, 1.25)), 1px); }
.sizer { position: absolute; visibility: hidden; top: 0; width: 100%; pointer-events: none;
    height: min(calc(var(--pty-max-rows, 24) * round(calc(var(--pty-size, var(--bu-size, 13px)) * var(--pty-lh, 1.25)), 1px)), calc(100cqh - 4em)); }
`,
    render(node: any, ctx: any): unknown {
        const { h } = ctx;
        const p = node ?? {};
        // (Closed (Ctrl+D): the shell goes once what it runs has ended; meanwhile its prompt stays,
        // greyed, nothing to type in.)
        if (p.closed) {
            return h(
                "div",
                { class: "prompt closed", style: p.color ? { "--prompt-accent": resolveColor(String(p.color)) } : null },
                p.context ? h("div", { class: "ctx" }, styled(h, p.context)) : null,
                h("div", { class: "closing" }, "closed: the shell goes once what runs has ended"),
            );
        }
        const v = Number(p.v) || 0;
        const text = String(p.text ?? "");
        const sel = p.selection && typeof p.selection.start === "number" ? p.selection : { start: text.length, end: text.length };
        let st: Draft = ctx.state;
        // (A draft come back from the overlay, a window reattaching: the new field holds it.)
        if (st && ctx.first && st.v === v && st.text !== st.base) {
            st = { ...st, base: st.text, bsel: st.sel, gen: st.gen + 1 };
            ctx.setState(st);
        }
        if (!st || st.v !== v) {
            // (The shell replaced the text: a new field with it.)
            st = { text, rid: st?.rid ?? 0, v, gen: (st?.gen ?? 0) + 1, base: text, bsel: sel, sel };
            ctx.setState(st);
        }
        const draft = st;
        const live = !ctx.ended;
        const bindings: Record<string, any> = p.bindings && typeof p.bindings === "object" ? p.bindings : { Enter: { builtin: "submit" }, Tab: { builtin: "complete" }, Previous: { builtin: "previous" }, Next: { builtin: "next" } };
        const byChord = new Map<string, any>();
        for (const [chord, action] of Object.entries(bindings)) {
            const c = canonical(chord);
            if (c) byChord.set(c, action);
        }
        // (Ctrl+L: the stream's spent cells go, as buche's clearPrompt; in the prompt only, so that
        // programs in terminals keep theirs.)
        // (Up and down are history only from the first visual line, and the last: within the text,
        // they move the caret.)
        // (Escape: the text cleared, as buche's prompt did; on an empty prompt, not taken. Ctrl+W:
        // the word before the caret deleted, as in a shell (on macOS: elsewhere it's buche's
        // Mod+W, which buche takes before the prompt).)
        const clears = !!draft.text && !byChord.has("Escape");
        const prevent = [...byChord.keys(), "ArrowUp@edge", "ArrowDown@edge", "Ctrl+KeyL", "Ctrl+KeyW", ...(clears ? ["Escape"] : [])];

        const command = (action: any, t = draft.text, selection = draft.sel) =>
            ctx.send({ prompt: "command", action: { ...action }, text: t, selection });
        const replace = (t: string, caret = t.length) => {
            draft.rid += 1;
            const end = { start: caret, end: caret };
            ctx.setState({ ...draft, text: t, gen: draft.gen + 1, base: t, bsel: end, sel: end });
            ctx.send({ prompt: "parse", text: t, request_id: draft.rid });
        };

        const onInput = ctx.on((e: any) => {
            const t = String(e.value ?? "");
            draft.rid += 1;
            const sel = { start: e.selStart ?? t.length, end: e.selEnd ?? t.length };
            ctx.setState({ ...draft, text: t, sel });
            ctx.send({ prompt: "parse", text: t, request_id: draft.rid });
        });
        const onKeyDown = ctx.on(
            (e: any) => {
                const t = String(e.value ?? draft.text);
                const selection = { start: e.selStart ?? t.length, end: e.selEnd ?? t.length };
                const chord = chordOf(e);
                const plain = !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey;
                if (plain && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
                    if (e.edge === false) return;
                    const action = bindings[e.key === "ArrowUp" ? "Previous" : "Next"];
                    if (action) command(action, t, selection);
                    return;
                }
                if (plain && e.key === "ArrowRight" && selection.start === t.length && typeof p.filigrane === "string" && p.filigrane.startsWith(t) && p.filigrane.length > t.length) {
                    replace(p.filigrane);
                    return;
                }
                // (Ctrl+L: the shell clears its cells, and says so in the prompt's tab, so that
                // those of prompts merged with it go too: carreau's view.ts.)
                if (chord === "Ctrl+KeyL" && !byChord.has(chord)) {
                    ctx.send({ prompt: "clear" });
                    return;
                }
                if (chord === "Escape" && !byChord.has(chord)) {
                    if (t) replace("");
                    return;
                }
                if (chord === "Ctrl+KeyW" && !byChord.has(chord)) {
                    const { start, end } = selection;
                    const from = start !== end ? Math.min(start, end) : wordStart(t, start);
                    const to = Math.max(start, end);
                    if (from < to) replace(t.slice(0, from) + t.slice(to), from);
                    return;
                }
                const action = byChord.get(chord);
                if (action) command(action, t, selection);
            },
            { prevent, except: ["Shift+Enter"] },
        );

        // What the field shows, colored: the shell's highlighting; of an older text (typed since, its
        // answer on its way), carried over to this one, so the colors don't blink at each key.
        const hl = p.highlight;
        const parts = hl && Array.isArray(hl.parts) ? carryOver(hl.parts, draft.text) : null;
        const colored = parts ? styled(h, { parts }) : null;
        const ghost =
            typeof p.filigrane === "string" && draft.text && p.filigrane.startsWith(draft.text) && p.filigrane.length > draft.text.length
                ? h("span", { class: "ghost" }, p.filigrane.slice(draft.text.length))
                : null;
        // What fits, in a terminal's characters: the size new commands start with (their
        // terminals then say what fits them).
        const onResize = ctx.on(
            (e: any) => {
                const ch = e.rects?.ch;
                const box = e.rects?.box;
                if (!ch?.w || !ch?.h || !box?.w) return;
                const cols = Math.max(2, Math.floor((box.w - 12) / (ch.w / 10)));
                const rows = Math.max(4, Math.floor((box.h || 24 * ch.h) / ch.h));
                if (draft.cols === cols && draft.rows === rows) return;
                draft.cols = cols;
                draft.rows = rows;
                ctx.send({ size: { cols, rows } });
            },
            { rects: true },
        );
        return h(
            "div",
            { class: "prompt", onResize, style: p.color ? { "--prompt-accent": resolveColor(String(p.color)) } : null },
            h("span", { class: "probe", "data-measure": "ch" }, "MMMMMMMMMM"),
            h("span", { class: "sizer", "data-measure": "box" }),
            // (Its parts with an action (a command line, a builtin) fire it when clicked, as a
            // binding would.)
            p.context ? h("div", { class: "ctx" }, styled(h, p.context, (action) => ctx.send({ prompt: "command", action, text: draft.text, selection: draft.sel }))) : null,
            h(
                    "div",
                    { class: "editor" },
                    h("pre", { class: "mirror", "aria-hidden": "true" }, colored ?? draft.text, ghost, "​"),
                    h("textarea", {
                        // (One field throughout: a replacement sets it again (`rev`), and it keeps the focus.)
                        value: draft.base,
                        rev: draft.gen,
                        selectionStart: draft.bsel.start,
                        selectionEnd: draft.bsel.end,
                        rows: 1,
                        spellcheck: "false",
                        autocomplete: "off",
                        autocapitalize: "off",
                        disabled: !live,
                        focus: p.focus ?? 0,
                        onInput,
                        onKeyDown,
                    }),
            ),
        );
    },
};

/** `buche:nest`: a cell of a process relayed by another, in the relaying process's scope: draws
 *  what it holds (`n`, the next scope in). */
export const nest = {
    // (At least its cell's height, its content stretched to it (a terminal fills it); taller with
    // its content, which then scrolls in the cell. A fixed height would clip it: boundaries
    // contain their paint.)
    style: `.nest { display: grid; min-height: 100%; }`,
    render(node: any, ctx: any): unknown {
        return ctx.h("div", { class: "nest" }, node?.n ? ctx.render("n") : null);
    },
};
