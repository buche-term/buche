// Code, highlighted: lines of runs `[text, class]`. Lezer's parsers (the ones CodeMirror's
// languages use), a small tokenizer for shell, and line coloring for diffs. No DOM: runs are
// drawn with `h` by code.ts. Classes are short (`k` keyword, `s` string, `c` comment, ...),
// colored by CODE_CSS (style.ts).

import type { Parser } from "@lezer/common";
import { highlightTree, tagHighlighter, tags as t } from "@lezer/highlight";
import { parser as css } from "@lezer/css";
import { parser as html } from "@lezer/html";
import { parser as js } from "@lezer/javascript";
import { parser as json } from "@lezer/json";
import { parser as python } from "@lezer/python";
import { parser as rust } from "@lezer/rust";

export type Run = [text: string, cls: string];
export type Line = Run[];

const classes = tagHighlighter([
    { tag: [t.comment, t.lineComment, t.blockComment, t.docComment], class: "c" },
    { tag: [t.keyword, t.controlKeyword, t.definitionKeyword, t.moduleKeyword, t.operatorKeyword, t.modifier, t.self], class: "k" },
    { tag: [t.string, t.special(t.string), t.character, t.docString], class: "s" },
    { tag: [t.regexp, t.escape], class: "s2" },
    { tag: [t.number, t.integer, t.float, t.bool, t.null, t.atom, t.unit, t.color], class: "n" },
    { tag: [t.operator, t.derefOperator, t.arithmeticOperator, t.logicOperator, t.compareOperator, t.updateOperator, t.definitionOperator, t.tagName, t.angleBracket], class: "o" },
    { tag: [t.function(t.variableName), t.function(t.propertyName), t.function(t.definition(t.variableName)), t.attributeName, t.macroName], class: "f" },
    { tag: [t.definition(t.variableName), t.definition(t.propertyName)], class: "d" },
    { tag: [t.typeName, t.className, t.namespace, t.standard(t.typeName)], class: "t" },
    { tag: [t.propertyName], class: "p" },
    { tag: [t.meta, t.annotation, t.processingInstruction, t.documentMeta], class: "m" },
    { tag: [t.invalid], class: "err" },
]);

const PARSERS: Record<string, () => Parser> = {
    js: () => js,
    jsx: () => js.configure({ dialect: "jsx" }),
    ts: () => js.configure({ dialect: "ts" }),
    tsx: () => js.configure({ dialect: "ts jsx" }),
    python: () => python,
    json: () => json,
    css: () => css,
    html: () => html,
    rust: () => rust,
};

const ALIASES: Record<string, string> = {
    javascript: "js", mjs: "js", cjs: "js", node: "js",
    typescript: "ts", mts: "ts", cts: "ts",
    py: "python", python3: "python", py3: "python",
    jsonc: "json", json5: "json",
    htm: "html", xml: "html", svg: "html", vue: "html",
    rs: "rust",
    sh: "shell", bash: "shell", zsh: "shell", fish: "shell", console: "shell", shellsession: "shell", terminal: "shell",
    patch: "diff", udiff: "diff",
};

/** A language's canonical name (`py` -> `python`), or null if it isn't highlighted. */
export function languageOf(lang: unknown): string | null {
    if (typeof lang !== "string" || !lang) return null;
    const l = lang.trim().toLowerCase().split(/[\s{]/)[0]!;
    const name = ALIASES[l] ?? l;
    return name in PARSERS || name === "shell" || name === "diff" ? name : null;
}

const built: Record<string, Parser> = {};

/** `code`, in lines of runs (one run of class "" per line, if the language is unknown). */
export function highlight(code: string, lang: unknown): Line[] {
    const name = languageOf(lang);
    if (name === "shell") return shell(code);
    if (name === "diff") return diff(code);
    const make = name ? PARSERS[name] : undefined;
    if (!make) return code.split("\n").map((l) => [[l, ""]]);
    const parser = (built[name!] ??= make());
    let spans: [number, number, string][] = [];
    try {
        highlightTree(parser.parse(code), classes, (from, to, cls) => spans.push([from, to, cls]));
    } catch {
        spans = [];
    }
    return split(code, spans);
}

/** Text and spans (sorted, disjoint) into lines of runs. */
function split(code: string, spans: [number, number, string][]): Line[] {
    const lines: Line[] = [[]];
    const push = (text: string, cls: string) => {
        const parts = text.split("\n");
        parts.forEach((p, i) => {
            if (i) lines.push([]);
            if (p) lines[lines.length - 1]!.push([p, cls]);
        });
    };
    let at = 0;
    for (const [from, to, cls] of spans) {
        if (from > at) push(code.slice(at, from), "");
        push(code.slice(Math.max(from, at), to), cls);
        at = Math.max(at, to);
    }
    if (at < code.length) push(code.slice(at), "");
    return lines;
}

const SH_KEYWORDS = new Set([
    "if", "then", "else", "elif", "fi", "for", "while", "until", "do", "done", "case", "esac", "in", "function", "select", "return", "local", "export", "set", "unset",
]);

/** Shell, roughly: comments, strings, variables, options, and each command's first word. */
function shell(code: string): Line[] {
    const spans: [number, number, string][] = [];
    const re = /(#[^\n]*)|('[^']*'?)|("(?:[^"\\]|\\[\s\S])*"?)|(\$\{[^}\n]*\}?|\$\(|\$[\w@*#?$!-]+)|(\|\||&&|;;|[|;&<>()])|(\n)|(\s+)|([^\s|;&<>()'"$#]+(?:#[^\s|;&<>()'"$]*)*)/g;
    let start = true; // (at a command's start: its first word is the command)
    let m: RegExpExecArray | null;
    while ((m = re.exec(code))) {
        const [all, comment, sq, dq, variable, op, nl, ws, word] = m;
        const from = m.index;
        const to = from + all.length;
        if (comment !== undefined) {
            // (`#` starts a comment only after a blank or at a line's start.)
            if (from === 0 || /\s/.test(code[from - 1]!)) spans.push([from, to, "c"]);
        } else if (sq !== undefined || dq !== undefined) {
            spans.push([from, to, "s"]);
            start = false;
        } else if (variable !== undefined) {
            spans.push([from, to, "d"]);
            start = variable === "$(";
        } else if (op !== undefined) {
            spans.push([from, to, "o"]);
            start = op !== ">" && op !== "<" && op !== ")";
        } else if (nl !== undefined) {
            start = code[from - 1] !== "\\";
        } else if (ws !== undefined) {
            // (nothing)
        } else if (word !== undefined) {
            if (start && /^\w+=/.test(word)) {
                spans.push([from, from + word.indexOf("="), "d"]);
            } else if (start) {
                spans.push([from, to, SH_KEYWORDS.has(word) ? "k" : "f"]);
                start = SH_KEYWORDS.has(word);
            } else if (/^--?[\w-]/.test(word)) {
                spans.push([from, to, "p"]);
            } else if (/^\d+$/.test(word)) {
                spans.push([from, to, "n"]);
            }
        }
    }
    return split(code, spans);
}

/** A unified diff: added, removed, hunk headers and file headers. */
function diff(code: string): Line[] {
    return code.split("\n").map((l): Line => {
        const cls = /^(\+\+\+|---)\s/.test(l) || l.startsWith("diff ") || l.startsWith("index ") ? "m" : l.startsWith("@@") ? "hunk" : l.startsWith("+") ? "ins" : l.startsWith("-") ? "del" : "";
        return [[l, cls]];
    });
}
