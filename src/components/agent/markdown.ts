// Markdown (GFM: tables, strikethrough, task lists, bare URLs), parsed by @lezer/markdown and
// drawn with `h`. Raw HTML shows as the text it is. Links are links: buche opens a clicked
// one in a webpage tab beside the cell (src/host/links.ts). Images show as their alt text,
// linked the same way (no fetching from components).

import type { SyntaxNode } from "@lezer/common";
import { GFM, parser as base } from "@lezer/markdown";
import { codeBlock, type H } from "./code.ts";

const parser = base.configure(GFM);

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", copy: "©", mdash: "—", ndash: "–", hellip: "…", rarr: "→", larr: "←" };

function entity(s: string): string {
    const m = /^&(#x[0-9a-f]+|#\d+|\w+);$/i.exec(s);
    if (!m) return s;
    const e = m[1]!;
    if (e[0] === "#") {
        const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : s;
    }
    return ENTITIES[e] ?? s;
}

const children = (n: SyntaxNode): SyntaxNode[] => {
    const out: SyntaxNode[] = [];
    for (let c = n.firstChild; c; c = c.nextSibling) out.push(c);
    return out;
};

/** Draws markdown `src`: the blocks, as an array. */
export function markdown(h: H, ctx: any, src: string): unknown[] {
    const text = (from: number, to: number) => src.slice(from, to);
    let codes = 0;

    const link = (url: string, label: unknown[], cls = "link") =>
        h("a", { class: cls, href: url, title: url }, ...label);

    /** Inline content of `n`, between `from` and `to` (marks and quote markers left out). */
    function inline(n: SyntaxNode, from = n.from, to = n.to): unknown[] {
        const out: unknown[] = [];
        let at = from;
        const plain = (a: number, b: number) => {
            if (b > a) out.push(text(a, b).replace(/\n[ \t]*/g, "\n"));
        };
        for (const c of children(n)) {
            if (c.to <= from || c.from >= to) continue;
            plain(at, c.from);
            at = c.to;
            const name = c.name;
            if (name === "QuoteMark") {
                if (src[at] === " ") at++;
            } else if (name.endsWith("Mark") || name === "TaskMarker") {
                // (skipped)
            } else if (name === "Emphasis") out.push(h("em", null, inline(c)));
            else if (name === "StrongEmphasis") out.push(h("strong", null, inline(c)));
            else if (name === "Strikethrough") out.push(h("del", null, inline(c)));
            else if (name === "InlineCode") {
                const marks = children(c).filter((m) => m.name === "CodeMark");
                let code = text(marks[0]?.to ?? c.from, marks[1]?.from ?? c.to).replace(/\n/g, " ");
                if (/^ .*[^ ].* $/.test(code)) code = code.slice(1, -1);
                out.push(h("code", null, code));
            } else if (name === "Link" || name === "Image") {
                const marks = children(c).filter((m) => m.name === "LinkMark");
                const url = children(c).find((m) => m.name === "URL");
                const label = marks.length >= 2 ? inline(c, marks[0]!.to, marks[1]!.from) : [];
                const href = url ? text(url.from, url.to).replace(/^<|>$/g, "") : "";
                if (name === "Image") out.push(href ? link(href, ["▣ ", ...label], "link image") : h("span", { class: "image" }, "▣ ", ...label));
                else out.push(href ? link(href, label) : h("span", null, ...label));
            } else if (name === "Autolink") {
                const url = children(c).find((m) => m.name === "URL");
                const href = url ? text(url.from, url.to) : text(c.from + 1, c.to - 1);
                out.push(link(/^[^:/]+@/.test(href) ? `mailto:${href}` : href, [href]));
            } else if (name === "URL") {
                const href = text(c.from, c.to);
                out.push(link(/^www\./i.test(href) ? `https://${href}` : href, [href]));
            } else if (name === "Escape") out.push(text(c.from + 1, c.to));
            else if (name === "Entity") out.push(entity(text(c.from, c.to)));
            else if (name === "HardBreak") out.push(h("br", null));
            else out.push(...inline(c));
        }
        plain(at, to);
        return out;
    }

    function cells(row: SyntaxNode, tag: string, align: (string | null)[]): unknown {
        const cs = children(row).filter((c) => c.name === "TableCell");
        return h("tr", null, align.map((a, i) => {
            const c = cs[i];
            return h(tag, a ? { style: { "text-align": a } } : null, c ? inline(c) : null);
        }));
    }

    function block(n: SyntaxNode): unknown {
        const name = n.name;
        const heading = /^(?:ATX|Setext)Heading(\d)$/.exec(name);
        if (heading) {
            // (Between its marks: `## Title ##`, or a title and its underline; blanks around left out.)
            const marks = children(n).filter((c) => c.name === "HeaderMark");
            let from = n.from;
            let to = n.to;
            for (const m of marks) {
                if (m.from === n.from) from = m.to;
                else to = Math.min(to, m.from);
            }
            while (from < to && /\s/.test(src[from]!)) from++;
            while (to > from && /\s/.test(src[to - 1]!)) to--;
            return h(`h${heading[1]}`, null, inline(n, from, to));
        }
        switch (name) {
            case "Paragraph":
                return h("p", null, inline(n));
            case "Blockquote":
                return h("blockquote", null, blocks(n));
            case "BulletList":
                return h("ul", null, blocks(n));
            case "OrderedList": {
                const mark = n.firstChild?.getChild("ListMark");
                const start = mark ? parseInt(text(mark.from, mark.to), 10) : 1;
                return h("ol", start !== 1 && !Number.isNaN(start) ? { start } : null, blocks(n));
            }
            case "ListItem": {
                const task = n.getChild("Task");
                if (task) {
                    const marker = task.getChild("TaskMarker");
                    const done = marker ? /x/i.test(text(marker.from, marker.to)) : false;
                    return h("li", { class: "task" }, h("span", { class: `check${done ? " done" : ""}` }), inline(task), blocks(n, ["Task"]));
                }
                return h("li", null, blocks(n));
            }
            case "FencedCode":
            case "CodeBlock": {
                const info = n.getChild("CodeInfo");
                const body = n.getChild("CodeText");
                const lang = info ? text(info.from, info.to) : null;
                let code = body ? text(body.from, body.to) : "";
                // (In a list or a quote, the item's indentation and markers come along: drop them.)
                const indent = n.from - src.lastIndexOf("\n", n.from - 1) - 1;
                if (indent > 0) code = code.replace(new RegExp(`\\n(?:[ \\t>]{0,${indent}})`, "g"), "\n");
                return codeBlock(h, ctx, code, lang, { key: `code${codes++}` });
            }
            case "HorizontalRule":
                return h("hr", null);
            case "Table": {
                const delim = children(n).find((c) => c.name === "TableDelimiter");
                const align = (delim ? text(delim.from, delim.to) : "")
                    .replace(/^\s*\||\|\s*$/g, "")
                    .split("|")
                    .map((s) => {
                        s = s.trim();
                        return s.startsWith(":") && s.endsWith(":") ? "center" : s.endsWith(":") ? "right" : s.startsWith(":") ? "left" : null;
                    });
                const head = n.getChild("TableHeader");
                const rows = children(n).filter((c) => c.name === "TableRow");
                return h(
                    "div",
                    { class: "table-wrap" },
                    h("table", null, head ? h("thead", null, cells(head, "th", align)) : null, h("tbody", null, rows.map((r) => cells(r, "td", align)))),
                );
            }
            case "HTMLBlock":
                return h("p", { class: "raw" }, text(n.from, n.to));
            case "LinkReference":
            case "CommentBlock":
            case "ProcessingInstructionBlock":
                return null;
            default:
                return name.endsWith("Mark") ? null : h("p", null, inline(n));
        }
    }

    function blocks(n: SyntaxNode, skip: string[] = []): unknown[] {
        return children(n)
            .filter((c) => !c.name.endsWith("Mark") && !skip.includes(c.name))
            .map(block);
    }

    return blocks(parser.parse(src).topNode);
}
