// Directional cell operations from a cell in a prompt column measure from the whole column.
import * as M from "../../src/components/carreau/core/model.ts";
import { promptColumn } from "../../src/components/carreau/core/prompt.ts";
import { check, wsOf } from "./lib.mjs";

const { column, row, pane, groupPane, panes } = M;

const show = (n) =>
    n.type === "prompt"
        ? "q"
        : n.type === "pane"
          ? n.tabs.map((t) => (t.group ? `${t.title}{${show(t.group.children[0])}}` : t.title)).join("+")
          : `${n.type}(${n.children.map(show).join(", ")})`;
// T above a prompt column (c1, c2, then its prompt), R beside both.
const build = () => wsOf(row([column([pane(["T"]), groupPane("P", promptColumn([pane(["c1"]), pane(["c2"])]), 1)]), pane(["R"])]));
const at = (ws, title) => {
    ws.select({ id: panes(ws.root).find((p) => p.tabs.some((t) => t.title === title)).id });
    return ws;
};

{
    const ws = at(build(), "c2");
    ws.moveTab({ split: "tab", base: "up", force: true });
    check(`move up: into the cell above the column, not c1: ${show(ws.root)}`, show(ws.root) === "row(column(T+c2, P{prompt-column(c1, q)}), R)");
}
{
    const ws = at(build(), "c2");
    ws.moveTab({ split: "top" });
    check(`move shift-up: above the column: ${show(ws.root)}`, show(ws.root) === "row(column(T, c2, P{prompt-column(c1, q)}), R)");
}
{
    const ws = at(build(), "c1");
    ws.place({ split: "left" }, { id: "tN", title: "N" });
    check(`insert left: beside the column: ${show(ws.root)}`, show(ws.root) === "row(column(T, row(N, P{prompt-column(c1, c2, q)})), R)");
}
{
    const ws = at(build(), "c1");
    ws.swap("top");
    check(`swap up: with the cell above the column: ${show(ws.root)}`, show(ws.root) === "row(column(c1, P{prompt-column(T, c2, q)}), R)");
}
{
    // (Outside a prompt column: as before.)
    const ws = at(build(), "T");
    ws.moveTab({ split: "tab", base: "right", force: true });
    check(`move right from T: into R: ${show(ws.root)}`, show(ws.root).includes("R+T"));
}

// From a prompt with no cells: insertions go beside the column (or into the pane next to it).
{
    const empty = () => wsOf(row([column([pane(["T"]), groupPane("P", promptColumn([]), 1)]), pane(["R"])]));
    const atPrompt = (ws) => {
        const q = (function find(n) {
            if (n.type === "prompt") return n;
            for (const c of n.children ?? n.tabs?.flatMap((t) => (t.group ? [t.group] : [])) ?? []) {
                const r = find(c);
                if (r) return r;
            }
            return null;
        })(ws.root);
        ws.select({ id: q.id });
        return q;
    };
    let ws = empty();
    let q = atPrompt(ws);
    ws.spawn({ split: "left" });
    check(`insert left from an empty prompt: beside the column: ${show(ws.root)}`, show(ws.root) === "row(column(T, row(New tab, P{prompt-column(q)})), R)" && ws.selection.id === q.id);
    ws = empty();
    atPrompt(ws);
    ws.spawn({ split: "tab", base: "up", force: true });
    check(`insert into the pane above, from an empty prompt: ${show(ws.root)}`, show(ws.root) === "row(column(T+New tab, P{prompt-column(q)}), R)");
}
