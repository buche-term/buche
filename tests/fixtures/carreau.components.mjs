// The component map for carreau.json: the scopes of demo.components.mjs
// (/files, /notes, /notes/sketch), and the root's cells.

import demo from "./demo.components.mjs";

export default {
    "/files": demo["/files"],
    "/notes": demo["/notes"],
    "/notes/sketch": demo["/notes/sketch"],
    "": {
        "carreau:text": {
            style: `.text { padding: 8px 12px; white-space: pre-wrap; font-family: var(--bu-font-sans); line-height: 1.4; }`,
            render: (node, ctx) => ctx.h("div", { class: "text" }, node.text),
        },
        "carreau:counter": {
            style: `div { padding: 8px 12px; } button { font: inherit; }`,
            render: (node, ctx) => ctx.html`<div>
                <button onClick=${() => ctx.commit({
                    patch: [{ op: "replace", path: "/count", value: node.count + 1 }],
                    message: { action: "increment" },
                })}>+1</button>
                ${" "}count: ${node.count}
            </div>`,
        },
        "carreau:big": (node, ctx) =>
            ctx.h("div", { style: "padding: 4px 8px" }, Array.from({ length: node.n }, (_, i) => ctx.h("div", null, `line ${i}`))),
    },
};
