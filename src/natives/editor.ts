// `editor`: a code editor (CodeMirror 6), a native component: trusted, on the page. Drawn by
// `buche:editor` (src/components/editor), which hands it its node's fields as data.
//
// The text is the node's `value`. What the user types is the editor's own: it commits it to the
// node (`/value`), and tells the process, a moment after the typing stops:
//
//   {editor: "change", value}
//   {editor: "save", value}       (Mod-S)
//   {editor: "submit", value}     (Mod-Enter)
//
// A `value` coming from the process (one the editor didn't commit) replaces the text, keeping
// what it can of the selection (the common start and end stay put).
//
// It lives in a shadow root of its own (CodeMirror mounts its styles there; the boundary's own
// sheets are buche's to set). Content-sized, up to `maxRows` lines (24), then it scrolls; filling
// its box where buche gives it one (`--buche-fill: 1`, a pane).

import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap } from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { css } from "@codemirror/lang-css";
import { html } from "@codemirror/lang-html";
import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { markdown } from "@codemirror/lang-markdown";
import { python } from "@codemirror/lang-python";
import { rust } from "@codemirror/lang-rust";
import { bracketMatching, foldGutter, foldKeymap, HighlightStyle, indentOnInput, indentUnit, syntaxHighlighting } from "@codemirror/language";
import { highlightSelectionMatches, searchKeymap } from "@codemirror/search";
import { Annotation, Compartment, EditorState, type Extension } from "@codemirror/state";
import {
    drawSelection,
    dropCursor,
    EditorView,
    highlightActiveLine,
    highlightActiveLineGutter,
    highlightSpecialChars,
    keymap,
    lineNumbers,
    placeholder,
    rectangularSelection,
} from "@codemirror/view";
import { tags as t } from "@lezer/highlight";
import type { Json } from "../core/types.ts";
import type { Native, NativeApi } from "../host/dom.ts";

/** What `buche:editor` hands over. */
interface Data {
    value?: string;
    language?: string;
    readOnly?: boolean;
    placeholder?: string;
    lineNumbers?: boolean;
    wrap?: boolean;
    tabSize?: number;
    maxRows?: number;
    focus?: Json;
    ended?: boolean;
}

/** How long after the last keystroke the text is committed and told (ms). */
const SETTLE_MS = 250;

const LANGUAGES: Record<string, () => Extension> = {
    javascript: () => javascript(),
    js: () => javascript(),
    jsx: () => javascript({ jsx: true }),
    typescript: () => javascript({ typescript: true }),
    ts: () => javascript({ typescript: true }),
    tsx: () => javascript({ typescript: true, jsx: true }),
    python: () => python(),
    py: () => python(),
    json: () => json(),
    markdown: () => markdown(),
    md: () => markdown(),
    css: () => css(),
    html: () => html(),
    rust: () => rust(),
    rs: () => rust(),
};

const highlight = HighlightStyle.define([
    { tag: [t.keyword, t.modifier, t.controlKeyword, t.operatorKeyword], color: "var(--bu-series-7)" },
    { tag: [t.string, t.special(t.string), t.regexp], color: "var(--bu-series-3)" },
    { tag: [t.number, t.bool, t.null, t.atom], color: "var(--bu-series-4)" },
    { tag: [t.comment, t.lineComment, t.blockComment], color: "var(--bu-muted)", fontStyle: "italic" },
    { tag: [t.function(t.variableName), t.function(t.propertyName)], color: "var(--bu-series-1)" },
    { tag: [t.typeName, t.className, t.namespace], color: "var(--bu-series-5)" },
    { tag: [t.propertyName, t.attributeName], color: "var(--bu-accent)" },
    { tag: [t.tagName, t.heading], color: "var(--bu-series-2)", fontWeight: "bold" },
    { tag: [t.definition(t.variableName)], color: "var(--bu-fg-strong)" },
    { tag: t.invalid, color: "var(--bu-err)" },
    { tag: t.emphasis, fontStyle: "italic" },
    { tag: t.strong, fontWeight: "bold" },
    { tag: t.link, textDecoration: "underline" },
]);

const theme = EditorView.theme({
    "&": { color: "var(--bu-fg)", backgroundColor: "var(--bu-bg)", fontSize: "var(--bu-size, 13px)", height: "100%" },
    "&.cm-focused": { outline: "none" },
    ".cm-scroller": { fontFamily: "var(--bu-font-mono)", lineHeight: "1.45" },
    ".cm-content": { caretColor: "var(--bu-accent)" },
    ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--bu-accent)" },
    "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, ::selection": {
        backgroundColor: "var(--bu-sel-strong) !important",
    },
    ".cm-activeLine": { backgroundColor: "var(--bu-sel-faint)" },
    ".cm-gutters": { backgroundColor: "var(--bu-bg-alt)", color: "var(--bu-faint)", border: "none", borderRight: "1px solid var(--bu-border)" },
    ".cm-activeLineGutter": { backgroundColor: "var(--bu-sel)", color: "var(--bu-muted)" },
    ".cm-selectionMatch": { backgroundColor: "var(--bu-sel)" },
    "&.cm-focused .cm-matchingBracket": { backgroundColor: "var(--bu-sel-strong)", outline: "1px solid var(--bu-border-strong)" },
    ".cm-searchMatch": { backgroundColor: "var(--bu-mark-bg)", outline: "1px solid var(--bu-mark-fg)" },
    ".cm-panels": { backgroundColor: "var(--bu-bg-alt)", color: "var(--bu-fg)" },
    ".cm-panels input, .cm-panels button": { font: "inherit", color: "inherit" },
    ".cm-tooltip": { backgroundColor: "var(--bu-bg-alt)", border: "1px solid var(--bu-border-strong)", color: "var(--bu-fg)" },
    ".cm-tooltip-autocomplete > ul > li[aria-selected]": { backgroundColor: "var(--bu-sel-strong)", color: "var(--bu-fg-strong)" },
    ".cm-placeholder": { color: "var(--bu-faint)" },
    ".cm-foldPlaceholder": { backgroundColor: "var(--bu-bg-alt)", border: "1px solid var(--bu-border)", color: "var(--bu-muted)" },
});

/** A change from the process (not the user's: not committed back). */
const external = Annotation.define<boolean>();

const SHEET = `
:host { display: block; }
.wrap { border: 1px solid var(--bu-border); border-radius: 4px; overflow: hidden; }
.wrap:focus-within { border-color: var(--bu-border-strong); }
.cm-editor { max-height: calc(var(--editor-rows) * 1.45em + 8px); }
.ended .cm-cursorLayer { display: none; }
/* (Its space given a size (a pane): it fills it.) */
@container style(--buche-fill: 1) {
    :host, .wrap { height: 100%; }
    .wrap { border: none; border-radius: 0; }
    .cm-editor { max-height: none; }
}
`;

export function editor(container: HTMLElement, api: NativeApi): Native {
    const shadow = container.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    style.textContent = SHEET;
    const wrap = document.createElement("div");
    wrap.className = "wrap";
    shadow.append(style, wrap);
    container.style.height = "100%";

    let data: Data = {};
    let first = true;
    /** The node's `value` last seen: only a change of it is news. */
    let seen: string | undefined;
    /** Values committed, not seen back yet. */
    let sent: string[] = [];
    let timer: ReturnType<typeof setTimeout> | null = null;
    let dirty = false;
    let focus: Json | undefined;
    const lang = new Compartment();
    const opts = new Compartment();

    const tell = (kind: string) => {
        if (data.ended) return;
        const value = view.state.doc.toString();
        api.commit({ message: { editor: kind, value } });
    };
    const flush = () => {
        if (timer) clearTimeout(timer);
        timer = null;
        if (!dirty) return;
        dirty = false;
        const value = view.state.doc.toString();
        sent.push(value);
        if (sent.length > 32) sent = sent.slice(-32);
        api.commit({ patch: [{ op: "replace", path: "/value", value }], ...(data.ended ? {} : { message: { editor: "change", value } }) });
    };

    const optionsFor = (d: Data): Extension => {
        const readOnly = !!d.readOnly || !!d.ended;
        return [
            d.lineNumbers === false ? [] : [lineNumbers(), highlightActiveLineGutter(), foldGutter()],
            d.wrap ? EditorView.lineWrapping : [],
            d.placeholder ? placeholder(d.placeholder) : [],
            EditorState.readOnly.of(readOnly),
            EditorView.editable.of(!d.ended),
            EditorState.tabSize.of(d.tabSize ?? 4),
            indentUnit.of(" ".repeat(d.tabSize ?? 4)),
        ];
    };
    const languageFor = (d: Data): Extension => LANGUAGES[String(d.language ?? "").toLowerCase()]?.() ?? [];

    const view = new EditorView({
        root: shadow,
        parent: wrap,
        state: EditorState.create({
            doc: "",
            extensions: [
                highlightSpecialChars(),
                history(),
                drawSelection(),
                dropCursor(),
                EditorState.allowMultipleSelections.of(true),
                indentOnInput(),
                syntaxHighlighting(highlight),
                bracketMatching(),
                closeBrackets(),
                autocompletion(),
                rectangularSelection(),
                highlightActiveLine(),
                highlightSelectionMatches(),
                keymap.of([
                    { key: "Mod-s", preventDefault: true, run: () => (flush(), tell("save"), true) },
                    { key: "Mod-Enter", preventDefault: true, run: () => (flush(), tell("submit"), true) },
                    ...closeBracketsKeymap,
                    ...defaultKeymap,
                    ...searchKeymap,
                    ...historyKeymap,
                    ...foldKeymap,
                    ...completionKeymap,
                    indentWithTab,
                ]),
                theme,
                lang.of([]),
                opts.of([]),
                EditorView.updateListener.of((u) => {
                    if (!u.docChanged || u.transactions.every((tr) => tr.annotation(external))) return;
                    dirty = true;
                    if (timer) clearTimeout(timer);
                    timer = setTimeout(flush, SETTLE_MS);
                }),
                EditorView.domEventHandlers({ blur: () => void flush() }),
            ],
        }),
    });

    /** The text, from the process: replaced, keeping the common start and end. */
    const replace = (value: string) => {
        const old = view.state.doc.toString();
        if (old === value) return;
        let a = 0;
        const max = Math.min(old.length, value.length);
        while (a < max && old.charCodeAt(a) === value.charCodeAt(a)) a++;
        let b = 0;
        while (b < max - a && old.charCodeAt(old.length - 1 - b) === value.charCodeAt(value.length - 1 - b)) b++;
        view.dispatch({ changes: { from: a, to: old.length - b, insert: value.slice(a, value.length - b) }, annotations: external.of(true) });
    };

    return {
        update(raw) {
            const prev = data;
            data = (raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}) as Data;
            const value = typeof data.value === "string" ? data.value : "";
            if (value !== seen) {
                seen = value;
                const i = sent.indexOf(value);
                if (i >= 0) {
                    sent = sent.slice(i + 1);
                } else {
                    // (Not ours: the process's. What was being typed gives way.)
                    sent = [];
                    dirty = false;
                    if (timer) clearTimeout(timer);
                    timer = null;
                    replace(value);
                }
            }
            const effects = [];
            if (first || prev.language !== data.language) {
                effects.push(lang.reconfigure(languageFor(data)));
            }
            first = false;
            effects.push(opts.reconfigure(optionsFor(data)));
            view.dispatch({ effects });
            wrap.classList.toggle("ended", !!data.ended);
            container.style.setProperty("--editor-rows", String(Math.max(1, Number(data.maxRows) || 24)));
            if (data.focus !== undefined && data.focus !== null && data.focus !== false && JSON.stringify(data.focus) !== JSON.stringify(focus)) {
                requestAnimationFrame(() => view.focus());
            }
            focus = data.focus;
        },
        destroy() {
            flush();
            view.destroy();
        },
    };
}
