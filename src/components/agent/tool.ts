// A tool call and its result: a card with a head (status, icon, name, title) and, collapsible,
// its input (a command as code, or arguments as a table), a diff, its output, and a permission
// request (Allow / Deny: `{agent: "permission", id, allow}` to the program).

import { codeBlock, codeLines, type H } from "./code.ts";

export const STATUSES = ["running", "ok", "error", "denied", "pending"] as const;
type Status = (typeof STATUSES)[number];

/** The glyph of a status (running: a spinner, drawn by CSS). */
export function statusMark(h: H, status: Status, ended: boolean): unknown {
    const title = { running: ended ? "Interrupted" : "Running", ok: "Done", error: "Failed", denied: "Denied", pending: "Waiting for permission" }[status];
    return h("span", { class: `st st-${status}${status === "running" && ended ? " st-stalled" : ""}`, title }, { ok: "✓", error: "✗", denied: "⊘", pending: "?", running: "" }[status]);
}

/** A line diff of `before` and `after`, changed lines with one line of context around each. */
export function diffView(h: H, before: string, after: string): unknown {
    const A = before ? before.split("\n") : [];
    const B = after ? after.split("\n") : [];
    // (Common head and tail first: the LCS runs on what's between.)
    let head = 0;
    while (head < A.length && head < B.length && A[head] === B[head]) head++;
    let tail = 0;
    while (tail < A.length - head && tail < B.length - head && A[A.length - 1 - tail] === B[B.length - 1 - tail]) tail++;
    const a = A.slice(head, A.length - tail);
    const b = B.slice(head, B.length - tail);
    const ops: [string, string][] = A.slice(0, head).map((l) => [" ", l]);
    const n = a.length;
    const m = b.length;
    if (n * m > 4_000_000) {
        // (Too big to align: all out, all in.)
        for (const l of a) ops.push(["-", l]);
        for (const l of b) ops.push(["+", l]);
    } else {
        const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
        for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i]![j] = a[i] === b[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
        for (let i = 0, j = 0; i < n || j < m; ) {
            if (i < n && j < m && a[i] === b[j]) {
                ops.push([" ", a[i++]!]);
                j++;
            } else if (j < m && (i === n || dp[i]![j + 1]! > dp[i + 1]![j]!)) ops.push(["+", b[j++]!]);
            else ops.push(["-", a[i++]!]);
        }
    }
    for (const l of A.slice(A.length - tail)) ops.push([" ", l]);
    const keep = ops.map(([t], i) => t !== " " || ops[i - 1]?.[0] === "-" || ops[i - 1]?.[0] === "+" || ops[i + 1]?.[0] === "-" || ops[i + 1]?.[0] === "+");
    const out: unknown[] = [];
    let hidden = 0;
    const gap = () => {
        if (hidden) out.push(h("span", { class: "gap" }, `⋯ ${hidden} unchanged line${hidden > 1 ? "s" : ""}`));
        hidden = 0;
    };
    ops.forEach(([t, l], i) => {
        if (!keep[i]) return void hidden++;
        gap();
        out.push(h("span", { class: t === "-" ? "del" : t === "+" ? "ins" : "ctx" }, h("span", { class: "sign" }, t), l || " "));
    });
    gap();
    if (!out.length) out.push(h("span", { class: "gap" }, "(no changes)"));
    return h("pre", { class: "diff" }, out);
}

const SHELLS = /^(bash|shell|sh|zsh|exec|run|command|terminal)$/i;

function inputView(h: H, ctx: any, node: any): unknown {
    const input = node.input;
    if (input === undefined || input === null) return null;
    if (typeof input === "string") {
        const lang = node.language ?? (SHELLS.test(String(node.name ?? "")) ? "shell" : null);
        return codeBlock(h, ctx, input, lang, { key: "input", class: "input", title: false });
    }
    if (typeof input !== "object") return h("div", { class: "input-value" }, JSON.stringify(input));
    const entries = Object.entries(input).filter(([k]) => !k.startsWith("$"));
    if (!entries.length) return null;
    return h(
        "table",
        { class: "args" },
        entries.map(([k, v]) => h("tr", { key: k }, h("td", { class: "ak" }, k), h("td", { class: `av${typeof v === "string" ? "" : " json"}` }, typeof v === "string" ? v : JSON.stringify(v, null, 2)))),
    );
}

function outputView(h: H, node: any, status: Status): unknown {
    const output = node.output;
    if (output === undefined || output === null) return null;
    const text = typeof output === "string" ? output : JSON.stringify(output, null, 2);
    const failed = status === "error";
    const body = text.replace(/\n+$/, "");
    if (!body) return h("div", { class: "out empty" }, "(no output)");
    const lines = body.split("\n");
    if (lines.length === 1 && body.length <= 200) return h("div", { class: `out${failed ? " err" : ""}` }, body);
    const label = `Output · ${lines.length} line${lines.length > 1 ? "s" : ""}`;
    return h(
        "details",
        { class: `out-long${failed ? " err" : ""}`, "data-keep": "out", open: node.outputOpen ?? failed },
        h("summary", null, h("span", { class: "caret" }), label),
        node.outputLanguage ? codeLines(h, body, node.outputLanguage) : h("pre", { class: "out-text" }, body),
    );
}

export function tool(h: H, ctx: any, node: any): unknown {
    const ended = !!ctx.ended;
    const status: Status = STATUSES.includes(node.status) ? node.status : node.output !== undefined ? "ok" : "running";
    const asking = node.ask && status === "pending" && !ended;
    const diff = node.diff;
    const body = [
        inputView(h, ctx, node),
        diff == null
            ? null
            : typeof diff === "string"
              ? codeLines(h, diff, "diff")
              : diffView(h, typeof diff.before === "string" ? diff.before : "", typeof diff.after === "string" ? diff.after : ""),
        outputView(h, node, status),
        asking
            ? h(
                  "div",
                  { class: "ask" },
                  h("button", { class: "allow", onClick: () => ctx.send({ agent: "permission", id: node.id ?? null, allow: true }) }, node.ask?.allow ?? "Allow"),
                  h("button", { class: "deny", onClick: () => ctx.send({ agent: "permission", id: node.id ?? null, allow: false }) }, node.ask?.deny ?? "Deny"),
              )
            : null,
    ].filter(Boolean);
    const head = [
        body.length ? h("span", { class: "caret" }) : null,
        statusMark(h, status, ended),
        node.icon ? h("span", { class: "icon" }, String(node.icon)) : null,
        h("span", { class: "name" }, String(node.name ?? "tool")),
        node.title ? h("span", { class: "title", title: String(node.title) }, String(node.title)) : null,
        node.meta ? h("span", { class: "meta" }, String(node.meta)) : null,
    ];
    const cls = `ag tool tool-${status}${asking ? " asking" : ""}`;
    if (!body.length) return h("div", { class: cls }, h("div", { class: "head" }, head));
    return h(
        "details",
        { class: cls, "data-keep": "tool", open: node.open ?? (asking || status === "error" || !node.collapsed) },
        h("summary", { class: "head" }, head),
        h("div", { class: "body" }, body),
    );
}
