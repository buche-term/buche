// A block of code, highlighted (highlight.ts), with a copy button; line numbers if asked.

import { highlight, type Line } from "./highlight.ts";

export type H = (tag: string, props: Record<string, unknown> | null, ...children: unknown[]) => unknown;

export interface CodeOptions {
    /** What the head shows (the language otherwise; no head if neither, or false). */
    title?: unknown;
    lineNumbers?: boolean;
    /** Its key in the boundary (the copy button's "copied" note is kept by it). */
    key?: string;
    /** Wrap long lines (the default) or scroll them. */
    wrap?: boolean;
    /** No copy button. */
    bare?: boolean;
    class?: string;
}

const runs = (h: H, line: Line) => line.map(([text, cls]) => (cls ? h("span", { class: `tk-${cls}` }, text) : text));

/** The lines of `code` in a `<pre>` (no chrome). */
export function codeLines(h: H, code: string, lang: unknown, lineNumbers = false, wrap = true): unknown {
    const lines = highlight(code.replace(/\n$/, ""), lang);
    const cls = `code${wrap ? " wrap" : ""}`;
    if (lineNumbers) {
        const width = `${String(lines.length).length + 1}ch`;
        return h(
            "pre",
            { class: `${cls} numbered`, style: { "--ln-width": width } },
            lines.map((l, i) => h("span", { class: "l" }, h("span", { class: "ln" }, String(i + 1)), h("span", { class: "lt" }, runs(h, l), "\n"))),
        );
    }
    const out: unknown[] = [];
    lines.forEach((l, i) => {
        if (i) out.push("\n");
        out.push(...runs(h, l));
    });
    return h("pre", { class: cls }, out);
}

/** A code block: an optional head (title or language), the code, a copy button. */
export function codeBlock(h: H, ctx: any, code: string, lang: unknown, o: CodeOptions = {}): unknown {
    const key = o.key ?? "code";
    const copied = ctx.state?.copied === key;
    const title = o.title === undefined || o.title === null ? (typeof lang === "string" && lang ? lang : null) : o.title === false ? null : o.title;
    const copy = o.bare
        ? null
        : h(
              "button",
              {
                  class: `copy${copied ? " done" : ""}`,
                  title: "Copy",
                  tabindex: -1,
                  onClick: () => {
                      ctx.copy(code);
                      ctx.setState({ ...ctx.state, copied: key });
                      ctx.after(1200, (_n: unknown, c: any) => c.state?.copied === key && c.setState({ ...c.state, copied: null }));
                  },
              },
              copied ? "Copied" : "Copy",
          );
    return h(
        "div",
        { class: `code-block${title ? " titled" : ""}${o.class ? ` ${o.class}` : ""}`, key },
        title ? h("div", { class: "code-head" }, h("span", { class: "code-title" }, title), copy) : copy,
        codeLines(h, code, lang, !!o.lineNumbers, o.wrap ?? true),
    );
}
