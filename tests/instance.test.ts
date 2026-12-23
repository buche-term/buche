// The worker's instance runtime, in Node (components evaluated with plain
// eval here; in a worker, in an SES compartment).

import assert from "node:assert/strict";
import { test } from "node:test";
import type { Definitions } from "../src/core/directory.ts";
import type { FromWorker, Rendered, VEl } from "../src/core/protocol.ts";
import { split } from "../src/core/scopes.ts";
import type { Json } from "../src/core/types.ts";
import { Instance } from "../src/worker/instance.ts";

const scope = { evaluate: (src: string) => (0, eval)(src) };

function make(state: Json, defs: Definitions, overlay = {}, opts: { ack?: boolean; limit?: number } = {}) {
    const posted: FromWorker[] = [];
    const sent = new Set<string>();
    const root = split(state)[0]!;
    // (By default, every render is drawn at once: `ack: false` to hold them.)
    const post = (m: FromWorker) => {
        posted.push(m);
        if (m.type === "render" && opts.ack !== false) {
            inst.drawn();
        }
    };
    const inst: Instance = new Instance({
        id: "",
        key: [],
        scopes: [],
        defs,
        state: root.state,
        overlay,
        ended: false,
        scope,
        env: { post, sheetSent: (k) => sent.has(k) || (sent.add(k), false) },
        ...(opts.limit !== undefined ? { limit: opts.limit } : {}),
    });
    const take = () => posted.splice(0);
    const renders = () => take().filter((m) => m.type === "render") as Extract<FromWorker, { type: "render" }>[];
    return { inst, take, renders };
}

const DEFS = {
    page: `(node, ctx) => ctx.h("div", { class: "page" }, node.title, node.items.map((_, i) => ctx.render("items", i)), ctx.render("panel"))`,
    item: { render: `(node, ctx) => ctx.h("button", { onClick: () => ctx.set("n", node.n + 1) }, node.label, ": ", String(node.n))`, style: "button { color: red }" },
    peek: `(node, ctx) => ctx.h("span", null, ctx.isHandle(node.panel) ? "handle" : "data", ":", JSON.stringify(node.panel), ":", Object.keys(node.panel).length)`,
};

const STATE = {
    $component: "page",
    title: "T",
    items: [
        { $id: "a", $component: "item", label: "A", n: 0 },
        { $id: "b", $component: "item", label: "B", n: 0 },
    ],
    panel: { $scope: "p", $component: "x", secret: 42 },
};

const byId = (rs: Rendered[]) => Object.fromEntries(rs.map((r) => [r.id, r]));

test("a first render: a boundary per node, placeholders, the nested scope as another instance's root", () => {
    const { inst, renders } = make(STATE, DEFS);
    inst.flush();
    const [r] = renders();
    const b = byId(r!.boundaries);
    assert.deepEqual(Object.keys(b).sort(), ["#", "#/items/@a", "#/items/@b"]);
    const page = b["#"]!.tree[0] as VEl;
    assert.deepEqual(page.c, ["T", { b: "#/items/@a" }, { b: "#/items/@b" }, { b: "/panel#" }]);
    const item = b["#/items/@a"]!.tree[0] as VEl;
    assert.equal(item.t, "button");
    assert.match(item.on!.click!.id, /^\d+\.0$/);
    assert.ok(b["#/items/@a"]!.sheet && r!.sheets?.[b["#/items/@a"]!.sheet!]?.includes("color: red"));
    // (The sheet goes once per worker.)
    assert.equal(Object.keys(r!.sheets!).length, 1);
});

test("a nested scope is an opaque handle", () => {
    const { inst, renders } = make({ ...STATE, $component: "peek" }, DEFS);
    inst.flush();
    const tree = renders()[0]!.boundaries[0]!.tree[0] as VEl;
    assert.deepEqual(tree.c, ["handle", ":", "{}", ":", "0"]);
});

test("an event: the handler commits, the state changes here, only that boundary is drawn again", () => {
    const { inst, take } = make(STATE, DEFS);
    inst.flush();
    take();
    inst.event("#/items/@b", inst.handlersOf("#/items/@b")[0], { type: "click" });
    inst.flush();
    const msgs = take();
    const commit = msgs.find((m) => m.type === "commit")!;
    assert.deepEqual(commit, { type: "commit", inst: "", id: 1, patch: [{ op: "replace", path: "/items/1/n", value: 1 }] });
    const render = msgs.find((m) => m.type === "render") as Extract<FromWorker, { type: "render" }>;
    // (The page re-ran, its output is the same: only the item goes.)
    assert.deepEqual(render.boundaries.map((x) => x.id), ["#/items/@b"]);
    assert.deepEqual((render.boundaries[0]!.tree[0] as VEl).c, ["B", ": ", "1"]);
});

test("a patch from the host: what it touches is drawn again, nothing else", () => {
    const { inst, renders } = make(STATE, DEFS);
    inst.flush();
    renders();
    inst.patch([{ op: "replace", path: "/items/0/label", value: "Z" }]);
    inst.flush();
    assert.deepEqual(renders()[0]!.boundaries.map((x) => x.id), ["#/items/@a"]);
    // An insertion: the page's output changes (a new placeholder), the new item is drawn, the others stand.
    inst.patch([{ op: "add", path: "/items/1", value: { $id: "c", $component: "item", label: "C", n: 5 } }]);
    inst.flush();
    const r = renders()[0]!;
    assert.deepEqual(r.boundaries.map((x) => x.id).sort(), ["#", "#/items/@c"]);
    // Removal: the boundary is gone.
    inst.patch([{ op: "remove", path: "/items/0" }]);
    inst.flush();
    assert.deepEqual(renders()[0]!.gone, ["#/items/@a"]);
});

test("an overlay entry deep down: that boundary alone", () => {
    const defs = { ...DEFS, item: `(node, ctx) => ctx.h("i", null, node.label, ctx.local ?? "-")` };
    const { inst, renders } = make(STATE, defs);
    inst.flush();
    renders();
    // (As a native in that boundary commits it: the overlay's only way in, besides `ctx.setLocal`.)
    inst.native("#/items/@b", { local: "!" });
    inst.flush();
    const r = renders()[0]!;
    assert.deepEqual(r.boundaries.map((x) => x.id), ["#/items/@b"]);
    assert.deepEqual((r.boundaries[0]!.tree[0] as VEl).c, ["B", "!"]);
});

test("errors stay in their boundary; a commit into a nested scope is refused", () => {
    const defs = {
        ...DEFS,
        item: `(node) => { if (node.label === "B") throw new Error("boom"); return node.label; }`,
        page: `(node, ctx) => ctx.h("div", { onClick: () => ctx.set(["panel", "secret"], 0) }, node.items.map((_, i) => ctx.render("items", i)))`,
    };
    const { inst, take } = make(STATE, defs);
    inst.flush();
    const msgs = take();
    const err = msgs.find((m) => m.type === "error")!;
    assert.equal(err.type === "error" && err.error, "boom");
    const b = byId((msgs.find((m) => m.type === "render") as any).boundaries);
    assert.deepEqual(b["#/items/@a"]!.tree, ["A"]);
    assert.equal((b["#/items/@b"]!.tree[0] as VEl).p!.class, "buche-error");
    inst.event("#", inst.handlersOf("#")[0], { type: "click" });
    const after = take();
    assert.ok(after.some((m) => m.type === "error" && /inside a nested scope/.test(m.error)));
    assert.ok(!after.some((m) => m.type === "commit"));
});

test("ctx.on: what to prevent, said up front", () => {
    const defs = { page: `(node, ctx) => ctx.h("input", { value: "x", onKeyDown: ctx.on((e) => ctx.send(e.key), { prevent: ["Enter"] }) })` };
    const { inst, take } = make({ $component: "page" }, defs);
    inst.flush();
    const el = (take()[0] as any).boundaries[0].tree[0] as VEl;
    assert.deepEqual(el.on!.keydown!.prevent, ["Enter"]);
    assert.deepEqual(el.p, { value: "x" });
    inst.event("#", inst.handlersOf("#")[0], { type: "keydown", key: "Enter" });
    assert.deepEqual(take()[0], { type: "commit", inst: "", id: 1, message: "Enter" });
});

test("limits: a subtree past its limit is cut, and said so; a child's limit is its own", () => {
    const defs = {
        page: `(node, ctx) => ctx.h("div", null, ctx.render("big", { limit: 50 }), ctx.render("small"))`,
        many: `(node, ctx) => ctx.h("ul", null, Array.from({ length: node.n }, (_, i) => ctx.h("li", null, String(i))))`,
    };
    const state = { $component: "page", big: { $component: "many", n: 1000 }, small: { $component: "many", n: 3 } };
    const { inst, take } = make(state, defs);
    inst.flush();
    const msgs = take();
    const r = msgs.find((m) => m.type === "render") as Extract<FromWorker, { type: "render" }>;
    const big = r.boundaries.find((b) => b.id === "#/big")!;
    const ul = big.tree[0] as VEl;
    // 50 nodes: the ul, 24 li/text pairs, a 25th li (its text didn't fit); then the marker.
    assert.equal(ul.c!.length, 25);
    assert.equal((ul.c![24] as VEl).c, undefined);
    assert.equal((big.tree[1] as VEl).p!.class, "buche-truncated");
    assert.deepEqual(msgs.filter((m) => m.type === "truncated").map((m) => (m as any).boundary), ["#/big"]);
    const small = r.boundaries.find((b) => b.id === "#/small")!;
    assert.equal((small.tree[0] as VEl).c!.length, 3);
});

test("limits: the instance's own, over all its boundaries; a nested scope's goes on its placeholder", () => {
    const defs = {
        page: `(node, ctx) => ctx.h("div", null, node.items.map((_, i) => ctx.render("items", i)), ctx.render("panel", { limit: 7 }))`,
        item: `(node, ctx) => ctx.h("p", null, node.t)`,
    };
    const state = { $component: "page", items: Array.from({ length: 10 }, (_, i) => ({ $component: "item", t: `t${i}` })), panel: { $scope: "x" } };
    const { inst, take } = make(state, defs, {}, { limit: 9 });
    inst.flush();
    const r = take().find((m) => m.type === "render") as Extract<FromWorker, { type: "render" }>;
    const page = r.boundaries.find((b) => b.id === "#")!.tree;
    // 1 (div) + 2 per item: four items fit, then it's cut (and the panel with it).
    const kids = (page[0] as VEl).c!;
    assert.equal(kids.length, 4);
    assert.equal((page[1] as VEl).p!.class, "buche-truncated");
    const { inst: inst2, take: take2 } = make(state, defs);
    inst2.flush();
    const r2 = take2().find((m) => m.type === "render") as Extract<FromWorker, { type: "render" }>;
    assert.deepEqual(((r2.boundaries.find((b) => b.id === "#")!.tree[0] as VEl).c!).at(-1), { b: "/panel#", n: 7 });
});

test("back-pressure: no render until the last one is drawn; then one, the latest", () => {
    const { inst, take } = make(STATE, DEFS, {}, { ack: false });
    inst.flush();
    assert.equal(take().filter((m) => m.type === "render").length, 1);
    for (let i = 1; i <= 5; i++) {
        inst.patch([{ op: "replace", path: "/items/0/n", value: i }]);
        inst.flush();
    }
    assert.equal(take().filter((m) => m.type === "render").length, 0, "waiting for the host");
    inst.drawn();
    inst.flush();
    const renders = take().filter((m) => m.type === "render") as Extract<FromWorker, { type: "render" }>[];
    assert.equal(renders.length, 1);
    assert.deepEqual((renders[0]!.boundaries[0]!.tree[0] as VEl).c, ["A", ": ", "5"]);
});

test("ctx.after: asks the host for a timer; runs as a handler; cancelled by hand, or when its node goes", () => {
    const defs = {
        page: `(node, ctx) => ctx.h("div", null, node.items.map((_, i) => ctx.render("items", i)))`,
        item: `(node, ctx) => ctx.h("button", { onClick: () => {
            const cancel = ctx.after(node.ms, () => ctx.set("n", node.n + 1));
            if (node.ms === 0) cancel();
        } }, node.label, String(node.n))`,
    };
    const state = {
        $component: "page",
        items: [
            { $id: "a", $component: "item", label: "A", n: 0, ms: 300 },
            { $id: "b", $component: "item", label: "B", n: 0, ms: 0 },
            { $id: "c", $component: "item", label: "C", n: 0, ms: 10 },
        ],
    };
    const { inst, take } = make(state, defs);
    inst.flush();
    take();
    inst.event("#/items/@a", inst.handlersOf("#/items/@a")[0], { type: "click" });
    const asked = take();
    assert.deepEqual(asked, [{ type: "after", inst: "", id: 1, ms: 300 }]);
    inst.timer(1);
    inst.flush();
    const done = take();
    assert.deepEqual(done.find((m) => m.type === "commit")!.patch, [{ op: "replace", path: "/items/0/n", value: 1 }]);
    // Cancelled at once; the delay has a floor.
    inst.event("#/items/@b", inst.handlersOf("#/items/@b")[0], { type: "click" });
    assert.deepEqual(take(), [{ type: "after", inst: "", id: 2, ms: 50 }, { type: "cancel", inst: "", id: 2 }]);
    inst.timer(2);
    assert.deepEqual(take(), []);
    // Its node goes: so does the timer.
    inst.event("#/items/@c", inst.handlersOf("#/items/@c")[0], { type: "click" });
    take();
    inst.patch([{ op: "remove", path: "/items/2" }]);
    inst.flush();
    assert.ok(take().some((m) => m.type === "cancel" && m.id === 3));
    inst.timer(3);
    assert.deepEqual(take(), []);
});

test("handler ids: an event for what was drawn before reaches the handler it was drawn with", () => {
    const defs = {
        page: `(node, ctx) => node.first
            ? ctx.h("div", null, ctx.h("b", { onClick: () => ctx.send("A") }), ctx.h("i", { onClick: () => ctx.send("B") }))
            : ctx.h("div", null, ctx.h("i", { onClick: () => ctx.send("B") }), ctx.h("b", { onClick: () => ctx.send("A") }))`,
    };
    const { inst, take } = make({ $component: "page", first: true }, defs);
    inst.flush();
    take();
    const [a] = inst.handlersOf("#");
    // Drawn again, in another order: the old id still means "A", not the new first handler.
    inst.patch([{ op: "replace", path: "/first", value: false }]);
    inst.flush();
    take();
    inst.event("#", a!, { type: "click" });
    assert.deepEqual(take().map((m) => (m as any).message), ["A"]);
});

test("ctx.memo: drawn once; then `{s: key}` while its deps hold; drawn again when they change", () => {
    let calls = 0;
    (globalThis as any).__memoCalls = () => calls++;
    const defs = {
        list: `(node, ctx) => ctx.h("ul", { class: String(node.cur) }, node.rows.map((row, i) =>
            ctx.memo("r" + row.$id, [row, node.cur === i], () => (globalThis.__memoCalls(),
                ctx.h("li", { class: node.cur === i ? "cur" : "", onClick: () => ctx.send(row.$id) }, row.label, ctx.memo("tag" + row.$id, [row.label], () => ctx.h("b", null, row.label)))))))`,
    };
    const rows = ["a", "b", "c"].map((id) => ({ $id: id, label: id.toUpperCase() }));
    const { inst, take, renders } = make({ $component: "list", cur: 0, rows }, defs);
    inst.flush();
    let ul = renders()[0]!.boundaries[0]!.tree[0] as VEl;
    assert.equal(calls, 3);
    assert.deepEqual((ul.c as VEl[]).map((li) => li.m), ["ra", "rb", "rc"]);
    assert.equal(((ul.c![0] as VEl).c![1] as VEl).m, "taga");

    // The cursor moves: two rows drawn again, one the same.
    inst.patch([{ op: "replace", path: "/cur", value: 1 }]);
    inst.flush();
    ul = renders()[0]!.boundaries[0]!.tree[0] as VEl;
    assert.equal(calls, 5);
    assert.equal((ul.c![0] as VEl).p!.class, "");
    assert.deepEqual(((ul.c![0] as VEl).c![1]), { s: "taga" }, "a memo inside a memo drawn again: the same");
    assert.deepEqual(ul.c![2], { s: "rc" });

    // Elsewhere in the state: every row the same.
    inst.patch([{ op: "add", path: "/x", value: 1 }]);
    inst.flush();
    ul = renders()[0]!.boundaries[0]!.tree[0] as VEl;
    assert.equal(calls, 5);
    assert.deepEqual(ul.c, [{ s: "ra" }, { s: "rb" }, { s: "rc" }]);
    // A memo's handlers outlive the render that drew it.
    const handlers = inst.handlersOf("#");
    assert.equal(handlers.length, 3);
    inst.event("#", handlers[2]!, { type: "click" });
    assert.deepEqual(take().map((m) => (m as any).message), ["c"]);

    // A row goes, one changes: the others stay the same, in their new places.
    inst.patch([{ op: "remove", path: "/rows/0" }, { op: "replace", path: "/cur", value: 0 }, { op: "replace", path: "/rows/1/label", value: "Z" }]);
    inst.flush();
    ul = renders()[0]!.boundaries[0]!.tree[0] as VEl;
    assert.deepEqual(ul.c![0], { s: "rb" });
    assert.equal((ul.c![1] as VEl).m, "rc");
    assert.equal(((ul.c![1] as VEl).c![1] as VEl).m, "tagc", "its label changed: drawn again");
});

test("ctx.memo: not one element, a duplicate key, or a render that fails: drawn, never reused", () => {
    const defs = {
        page: `(node, ctx) => ctx.h("div", null,
            ctx.memo("two", [], () => [ctx.h("i"), ctx.h("i")]),
            ctx.memo("k", [], () => ctx.h("b")),
            ctx.memo("k", [], () => ctx.h("u")),
            node.fail ? (() => { throw new Error("no") })() : null)`,
    };
    const { inst, renders } = make({ $component: "page", fail: false }, defs);
    inst.flush();
    let div = renders()[0]!.boundaries[0]!.tree[0] as VEl;
    assert.deepEqual(div.c, [{ t: "i" }, { t: "i" }, { t: "b", m: "k" }, { t: "u" }]);
    inst.patch([{ op: "add", path: "/x", value: 1 }]);
    inst.flush();
    div = renders()[0]!.boundaries[0]!.tree[0] as VEl;
    assert.deepEqual(div.c, [{ t: "i" }, { t: "i" }, { s: "k" }, { t: "u" }]);
    // A failed render draws an error: what was memoized is gone from the page, and here.
    inst.patch([{ op: "replace", path: "/fail", value: true }]);
    inst.flush();
    renders();
    inst.patch([{ op: "replace", path: "/fail", value: false }]);
    inst.flush();
    div = renders()[0]!.boundaries[0]!.tree[0] as VEl;
    assert.deepEqual(div.c![2], { t: "b", m: "k" });
});

test("ctx.memo: child boundaries in a memo are still drawn when they change", () => {
    const defs = {
        page: `(node, ctx) => ctx.h("div", null, ctx.memo("m", [], () => ctx.h("section", null, ctx.render("items", 0))))`,
        item: `(node, ctx) => ctx.h("span", null, String(node.n))`,
    };
    const { inst, renders } = make({ $component: "page", items: [{ $id: "a", $component: "item", n: 0 }] }, defs);
    inst.flush();
    renders();
    inst.patch([{ op: "replace", path: "/items/0/n", value: 1 }]);
    inst.flush();
    const [r] = renders();
    const b = byId(r!.boundaries);
    assert.deepEqual(Object.keys(b).sort(), ["#", "#/items/@a"]);
    assert.deepEqual((b["#"]!.tree[0] as VEl).c, [{ s: "m" }]);
    assert.deepEqual(r!.gone, []);
});

test("ctx.memo: a boundary in it whose address changed: drawn again (its placeholder would be wrong)", () => {
    const defs = {
        page: `(node, ctx) => ctx.h("div", null, node.items.map((it, i) => ctx.memo("m" + it.k, [it], () => ctx.h("p", null, ctx.render("items", i)))))`,
        item: `(node, ctx) => ctx.h("span", null, node.k)`,
    };
    const items = [{ $component: "item", k: "a" }, { $component: "item", k: "b" }];
    const { inst, renders } = make({ $component: "page", items }, defs);
    inst.flush();
    renders();
    inst.patch([{ op: "remove", path: "/items/0" }]);
    inst.flush();
    const div = byId(renders()[0]!.boundaries)["#"]!.tree[0] as VEl;
    assert.deepEqual(div.c, [{ t: "p", m: "mb", c: [{ b: "#/items/0" }] }]);
});

test("handoff: an instance moved to another worker keeps its ephemeral state, and events on what the old one drew", () => {
    const defs = { page: `(node, ctx) => ctx.h("button", { onClick: () => ctx.setState({ n: (ctx.state?.n ?? 0) + 1 }) }, "n=" + (ctx.state?.n ?? 0))` };
    const a = make({ $component: "page" }, defs);
    a.inst.flush();
    a.inst.event("#", a.inst.handlersOf("#")[0]!, { type: "click" });
    a.inst.flush();
    const oldId = a.inst.handlersOf("#")[0]!;
    const ephemeral = a.inst.exportEphemeral();
    const handlers = a.inst.exportHandlers();
    // The new worker's instance: same state, the old one's ephemeral state and handler ids.
    const posted: FromWorker[] = [];
    const b = new Instance({
        id: "", key: [], scopes: [], defs, state: { $component: "page" }, overlay: {}, ended: false, scope,
        env: { post: (m) => (posted.push(m), m.type === "render" && b.drawn()), sheetSent: () => false },
        ephemeral, handlers,
    });
    b.flush();
    const text = () => ((posted.filter((m) => m.type === "render").at(-1) as any).boundaries[0].tree[0] as VEl).c;
    assert.deepEqual(text(), ["n=1"]);
    assert.notEqual(b.handlersOf("#")[0], oldId);
    b.event("#", oldId, { type: "click" });
    b.flush();
    assert.deepEqual(text(), ["n=2"]);
});

test("kept state: plain ephemeral states go to the overlay (changes only); a new instance starts with them", () => {
    const defs = {
        page: `(node, ctx) => ctx.h("button", { onClick: () => ctx.setState({ n: (ctx.state?.n ?? 0) + 1 }) }, (ctx.first ? "first " : "") + "n=" + (ctx.state?.n ?? 0))`,
        cls: `(node, ctx) => { if (!ctx.state) ctx.setState(new (class X {})()); return ctx.h("i") }`,
    };
    const a = make({ $component: "page" }, defs);
    a.inst.flush();
    a.take();
    a.inst.event("#", a.inst.handlersOf("#")[0]!, { type: "click" });
    a.inst.flush();
    const kept = a.take().filter((m) => m.type === "kept");
    assert.deepEqual(kept, [{ type: "kept", inst: "", states: { "": { n: 1 } } }]);
    // A new instance, with that overlay: the state is back, and its first render says so.
    const b = make({ $component: "page" }, defs, { "": { state: { n: 1 } } });
    b.inst.flush();
    const tree = (b.renders()[0]!.boundaries[0]!.tree[0] as VEl).c;
    assert.deepEqual(tree, ["first n=1"]);
    // Not plain data (a class instance): not kept.
    const c = make({ $component: "cls" }, defs);
    c.inst.flush();
    c.inst.flush();
    assert.deepEqual(c.take().filter((m) => m.type === "kept"), []);
});

test("base: another component, specialized: default params, a sheet after its base's; a node's style after that", () => {
    const defs: Definitions = {
        tag: { render: `(node, ctx) => ctx.h("i", null, JSON.stringify(ctx.params))`, style: ".base {}" },
        red: { base: "tag", style: ".red {}", params: { color: "red", size: 1 } },
        big: { base: "red", params: { size: 2 } },
        wrap: `(node, ctx) => ctx.h("div", null, ctx.render("a"), ctx.render("b"), ctx.render("c"))`,
    };
    const state = {
        $component: "wrap",
        a: { $component: "big" },
        b: { $component: { name: "big", color: "blue", style: ".node {}" } },
        c: { $component: { name: "buche:json", style: ".json-key { color: red }" }, x: 1 },
    };
    const { inst, renders } = make(state, defs);
    inst.flush();
    const [r] = renders();
    const b = byId(r!.boundaries);
    const text = (id: string) => (b[id]!.tree[0] as VEl).c![0];
    assert.equal(text("#/a"), JSON.stringify({ color: "red", size: 2 }));
    assert.equal(text("#/b"), JSON.stringify({ color: "blue", size: 2 }));
    assert.equal(b["#/a"]!.comp, "big");
    assert.deepEqual(b["#/a"]!.bases, ["red", "tag"]);
    assert.equal(r!.sheets![b["#/a"]!.sheet!], ".base {}\n.red {}");
    assert.equal(r!.sheets![b["#/b"]!.sheet!], ".base {}\n.red {}\n.node {}");
    assert.match(r!.sheets![b["#/c"]!.sheet!]!, /json-key \{ color: red \}$/);
});

test("base: an unknown base, a cycle; a render that isn't a function: an error, drawn", () => {
    const defs: Definitions = {
        a: { base: "b" },
        b: { base: "a" },
        c: { base: "nope" },
        d: `({ render: () => null })`,
        wrap: `(node, ctx) => ctx.h("div", null, ctx.render("x"), ctx.render("y"), ctx.render("z"))`,
    };
    const { inst, take } = make({ $component: "wrap", x: { $component: "a" }, y: { $component: "c" }, z: { $component: "d" } }, defs);
    inst.flush();
    const errors = take().filter((m) => m.type === "error").map((m) => (m as { error: string }).error);
    assert.equal(errors.length, 3);
    assert.match(errors[0]!, /cycle \(a -> b -> a\)/);
    assert.match(errors[1]!, /no component "nope"/);
    assert.match(errors[2]!, /not a function/);
});

test("an inline component: `$component` without a name is a definition (render or base), drawn in place", () => {
    const defs: Definitions = { wrap: `(node, ctx) => ctx.h("div", null, ctx.render("a"), ctx.render("b"), ctx.render("c"))` };
    const state = {
        $component: "wrap",
        a: { $component: { render: `(node, ctx) => ctx.h("b", null, node.v + ":" + ctx.params.k)`, style: "b {}", k: 1 }, v: "x" },
        b: { $component: { base: "buche:json", style: ".json-key { color: red }" }, v: 2 },
        c: { $component: { style: "i {}" } },
    };
    const { inst, take } = make(state, defs);
    inst.flush();
    const posted = take();
    const r = posted.find((m) => m.type === "render") as Extract<FromWorker, { type: "render" }>;
    const b = byId(r.boundaries);
    assert.deepEqual((b["#/a"]!.tree[0] as VEl).c, ["x:1"]);
    assert.equal(r.sheets![b["#/a"]!.sheet!], "b {}");
    assert.equal(b["#/b"]!.comp, "(inline)");
    assert.deepEqual(b["#/b"]!.bases, ["buche:json"]);
    assert.match(r.sheets![b["#/b"]!.sheet!]!, /json-key \{ color: red \}$/);
    const errors = posted.filter((m) => m.type === "error").map((m) => (m as { error: string }).error);
    assert.equal(errors.length, 1);
    assert.match(errors[0]!, /an inline component: a definition says/);
});
