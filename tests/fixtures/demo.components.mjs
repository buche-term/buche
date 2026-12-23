// The component map for demo.json: scope -> component name -> definition.
// Functions are sent as source, and run confined (in a worker, in their
// scope's compartment): they see their node and their ctx, nothing else, so
// they must not close over anything here.
//
// A definition is `(node, ctx) => tree`, or `{render, style?, ...params}`: the style sheet
// applies to the component's own output only.

export default {
    // The root scope: it sees the whole state, but a nested scope is an
    // opaque handle (it can draw it, not read it).
    "": {
        "demo:page": {
            style: `
                .page { padding: 4px 8px; }
                h3 { font-family: var(--bu-font-sans); margin: 4px 0; }
                ul { padding-left: 1.2em; margin: 4px 0; }
                .panel { border: 1px solid var(--bu-border); border-radius: 4px; margin: 6px 0; padding: 4px; }
                .log { max-height: 4.5em; overflow: auto; border: 1px solid var(--bu-border); }
                button { font: inherit; }
            `,
            render: (node, ctx) => ctx.html`
                <div class="page">
                    <h3>${node.title}</h3>
                    <p>
                        <button onClick=${() => ctx.commit({
                            patch: [{ op: "replace", path: "/count", value: node.count + 1 }],
                            message: { action: "increment" },
                        })}>+1</button>
                        ${" "}count: ${node.count}
                        ${" "}<button onClick=${() => ctx.send({ action: "ping", at: node.count })}>message only</button>
                    </p>
                    <ul>${node.todos.map((_, i) => ctx.render("todos", i))}</ul>
                    ${ctx.render("draft", { component: "demo:draft" })}
                    <details data-keep="more">
                        <summary>A scrolled box (its scroll is kept in the overlay)</summary>
                        <div class="log" data-keep="log">${node.log.map((line) => ctx.html`<div>${line}</div>`)}</div>
                    </details>
                    <p>The panels below are scopes: this page holds them as handles${" "}
                       (${node.panels.map((p) => (ctx.isHandle(p) ? "handle" : "data")).join(", ")}).</p>
                    ${node.panels.map((_, i) => ctx.html`<div class="panel" key=${i}>${ctx.render("panels", i)}</div>`)}
                </div>`,
        },

        "demo:todo": {
            style: `:host { display: list-item; } s { color: var(--bu-muted); }`,
            render: (item, ctx) => ctx.html`
                <label>
                    <input type="checkbox" checked=${item.done} onChange=${(e) => ctx.set("done", e.checked)} />
                    ${" "}${item.done ? ctx.html`<s>${item.text}</s>` : item.text}
                </label>
                ${" "}<button onClick=${() => ctx.send({ action: "delete", id: item.$id })}>ask to delete</button>`,
        },

        // A draft lives in the overlay (ctx.local) until it is submitted: the
        // process never sees keystrokes, only the message.
        "demo:draft": (_node, ctx) => {
            const draft = typeof ctx.local === "string" ? ctx.local : "";
            const add = () => draft && ctx.commit({ message: { action: "add", text: draft }, local: "" });
            return ctx.html`<p>
                <input data-keep="draft" placeholder="new todo (a draft, kept in the overlay)" value=${draft}
                    onInput=${(e) => ctx.setLocal(e.value)}
                    onKeyDown=${ctx.on((e) => e.key === "Enter" && add(), { prevent: ["Enter"] })} />
                ${" "}<button onClick=${add}>add</button>
            </p>`;
        },
    },

    "/files": {
        "files:list": {
            style: `table { border-collapse: collapse; } td, th { padding: 1px 8px; text-align: left; } th { color: var(--bu-muted); cursor: pointer; }`,
            render: (node, ctx) => {
                const sort = ctx.local?.sort ?? null;
                const rows = [...node.rows];
                if (sort) rows.sort((a, b) => (a[sort] < b[sort] ? -1 : a[sort] > b[sort] ? 1 : 0));
                const th = (key) => ctx.html`<th onClick=${() => ctx.setLocal({ sort: sort === key ? null : key })}>${key}${sort === key ? " ▴" : ""}</th>`;
                return ctx.html`<div>scope ${ctx.scope} (sorting is overlay)
                    <table><tr>${th("name")}${th("size")}</tr>
                    ${rows.map((r) => ctx.html`<tr key=${r.$id}><td>${r.name}</td><td>${r.size}</td></tr>`)}</table></div>`;
            },
        },
    },

    // Its own compartment: sees only its subtree.
    "/notes": {
        "notes:pad": {
            style: `.who { color: var(--bu-muted); font-family: var(--bu-font-sans); } textarea { width: 100%; box-sizing: border-box; font: inherit; }`,
            render: (node, ctx) => ctx.html`
                <div>
                    <div class="who">scope ${ctx.scope} · I can see: ${Object.keys(node).join(", ")} ·
                        globals: ${typeof window}/${typeof document}/${typeof fetch}</div>
                    <textarea rows="3" value=${node.text} onInput=${(e) => ctx.set("text", e.value)}></textarea>
                    ${ctx.render("sketch")}
                </div>`,
        },
    },

    // Nested in /notes: sees its own components only (and the stdlib's).
    "/notes/sketch": {
        "sketch:dots": {
            style: `svg { border: 1px dashed var(--bu-border-strong); cursor: crosshair; } circle { fill: var(--bu-accent); }`,
            render: (node, ctx) => ctx.html`
                <div>click to add a dot (scope ${ctx.scope})</div>
                <svg width="240" height="60" onClick=${(e) => ctx.update([{ op: "add", path: "/dots/-", value: [e.x, e.y] }])}>
                    ${node.dots.map(([x, y], i) => ctx.html`<circle key=${i} cx=${x} cy=${y} r="4" />`)}
                </svg>`,
        },
    },
};
