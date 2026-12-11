// `buche:agent`: an AI agent's output. One component for the whole family (each bundled
// component carries its own copy of the parsers it uses: one copy, here), drawing a node by its
// `type`:
//
//   transcript (or no type, with `blocks`):
//            {blocks: [block...], status?: "working" | "done" | "stopped" | "errored", stats?}
//            Each block is drawn as a boundary of its own (by `buche:agent`, unless it names a
//            component): streaming into the last block redraws that block alone. Give blocks an
//            `$id`. While `working`: a pulsing bar and a stop button (`{agent: "stop"}`).
//   markdown {text}                         GFM; a link clicked opens in a webpage tab beside
//   code     {code, language?, title?, lineNumbers?}
//   thinking {text: string | string[], done?}   (a list: thoughts, ruled apart)
//   tool     {id?, name, title?, icon?, meta?, input?: string | object, language?,
//             diff?: {before, after} | string (unified), output?, outputLanguage?, outputOpen?,
//             status?: "running" | "ok" | "error" | "denied" | "pending", ask?, open?, collapsed?}
//            `input`: a command (code; shell for Bash-like names) or arguments (a table). `ask`
//            with status "pending": Allow / Deny, which send `{agent: "permission", id, allow}`
//            (`ask: {allow, deny}` relabels them).
//   user     {text}                         the user's message
//   notice   {text, detail?, level?: "error" | "warn" | "info"}   (an error, a quota, "interrupted")
//
// Languages highlighted: js, ts, jsx, tsx, python, json, css, html, rust, shell, diff (and
// their usual names and extensions).

import { codeBlock } from "./code.ts";
import { markdown } from "./markdown.ts";
import { STYLE } from "./style.ts";
import { tool } from "./tool.ts";

const STATUSES = new Set(["working", "done", "stopped", "errored"]);
const str = (v: unknown) => (typeof v === "string" ? v : v == null ? "" : String(v));

function transcript(node: any, ctx: any): unknown {
    const { h } = ctx;
    const blocks: unknown[] = Array.isArray(node.blocks) ? node.blocks : [];
    const status = STATUSES.has(node.status) ? node.status : "done";
    const live = status === "working" && !ctx.ended;
    // (Ended while working: as if stopped.)
    const shown = status === "working" && ctx.ended ? "stopped" : status;
    return h(
        "div",
        { class: `ag transcript ${shown}${shown !== "done" ? " live" : ""}` },
        node.stats ? h("span", { class: "stats" }, str(node.stats)) : null,
        blocks.map((b, i) => ctx.render("blocks", i, b && typeof b === "object" && (b as any).$component === undefined ? { component: "buche:agent" } : {})),
        shown !== "done" ? h("div", { class: "bar" }) : null,
        live ? h("button", { class: "stop", title: "Stop", onClick: () => ctx.send({ agent: "stop" }) }) : null,
    );
}

function thinking(node: any, ctx: any): unknown {
    const { h } = ctx;
    const thoughts = (Array.isArray(node.text) ? node.text : [node.text]).map(str).filter((t: string) => t.trim());
    const live = !node.done && !ctx.ended;
    const last = thoughts.length ? thoughts[thoughts.length - 1]!.trim().split("\n").filter((l: string) => l.trim()).pop() ?? "" : "";
    const body: unknown[] = [];
    thoughts.forEach((t: string, i: number) => {
        if (i) body.push(h("hr", null));
        body.push(h("pre", null, t.trim()));
    });
    return h(
        "details",
        { class: `ag thinking${live ? " live" : ""}`, "data-keep": "thinking", open: node.open ?? false },
        h("summary", null, h("span", { class: "caret" }), h("span", { class: "label" }, live ? "Thinking…" : "Thought"), last ? h("span", { class: "last-thought" }, h("bdi", null, last)) : null),
        h("div", { class: "thoughts", stick: live ? "bottom" : undefined }, body),
    );
}

export default {
    style: STYLE,
    render(node: any, ctx: any): unknown {
        const { h } = ctx;
        if (!node || typeof node !== "object") return h("div", { class: "ag md" }, markdown(h, ctx, str(node)));
        const type = node.type ?? (Array.isArray(node.blocks) ? "transcript" : "markdown");
        switch (type) {
            case "transcript":
                return transcript(node, ctx);
            case "markdown":
                return h("div", { class: "ag md" }, markdown(h, ctx, str(node.text)));
            case "code":
                return h("div", { class: "ag" }, codeBlock(h, ctx, str(node.code), node.language, { title: node.title, lineNumbers: !!node.lineNumbers }));
            case "thinking":
                return thinking(node, ctx);
            case "tool":
                return tool(h, ctx, node);
            case "user":
                return h("div", { class: "ag user" }, str(node.text));
            case "notice": {
                const level = ["warn", "info"].includes(node.level) ? node.level : "error";
                return h("div", { class: `ag notice ${level}` }, h("span", { class: "head" }, str(node.text)), node.detail ? h("span", { class: "detail" }, str(node.detail)) : null);
            }
            default:
                return h("div", { class: "ag notice warn" }, h("span", { class: "head" }, `buche:agent: unknown block type ${JSON.stringify(type)}`));
        }
    },
};
