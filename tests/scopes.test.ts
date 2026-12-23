import assert from "node:assert/strict";
import { test } from "node:test";
import { applyPatch, type Patch } from "../src/core/json-patch.ts";
import { refuse, route, split } from "../src/core/scopes.ts";
import type { Json } from "../src/core/types.ts";
import { visible } from "../src/core/directory.ts";
import { loadComponents } from "../src/server/components.ts";

const state: Json = {
    $component: "page",
    secret: 42,
    panels: [
        { $id: "a", $scope: "files", rows: [1, 2], inner: { $scope: "deep", x: 1 } },
        { $scope: "notes", text: "hi" },
    ],
};

test("split cuts scopes into instances with stubs", () => {
    const insts = split(state);
    assert.deepEqual(insts.map((i) => i.key), [[], ["/panels/@a"], ["/panels/@a", "/inner"], ["/panels/1"]]);
    assert.deepEqual(insts[0]!.state, {
        $component: "page",
        secret: 42,
        panels: [{ $scope: "files", $id: "a" }, { $scope: "notes" }],
    });
    assert.deepEqual(insts[1]!.state, { $id: "a", $scope: "files", rows: [1, 2], inner: { $scope: "deep" } });
    assert.deepEqual(insts[2]!.scopes, ["files", "deep"]);
    assert.ok(!JSON.stringify(insts[1]!.state).includes("secret"));
});

test("unchanged subtrees keep their identity", () => {
    const a = split(state);
    const next = applyPatch(state, [{ op: "replace", path: "/secret", value: 1 }]);
    const b = split(next);
    assert.equal(a[1]!.state, b[1]!.state);
    assert.notEqual(a[0]!.state, b[0]!.state);
});

test("instances may not reach into nested scopes", () => {
    const root = split(state)[0]!.state;
    assert.equal(refuse(root, [{ op: "replace", path: "/secret", value: 0 }]), null);
    assert.equal(refuse(root, [{ op: "remove", path: "/panels/0" }]), null);
    assert.match(refuse(root, [{ op: "replace", path: "/panels/0/rows", value: [] }])!, /nested scope/);
});

test("route sends changes only where they apply", () => {
    const before = split(state);
    const patch = [{ op: "add" as const, path: "/panels/0/rows/-", value: 3 }];
    const after = split(applyPatch(state, patch));
    const { patches, resend } = route(before, after, patch);
    assert.deepEqual([...patches.keys()], ["/panels/@a"]);
    assert.deepEqual(patches.get("/panels/@a"), [{ op: "add", path: "/rows/-", value: 3 }]);
    assert.equal(resend.size, 0);

    const replace = [{ op: "replace" as const, path: "/panels/0", value: { $id: "a", $scope: "files", rows: [] } }];
    const r = route(before, split(applyPatch(state, replace)), replace);
    assert.ok(r.resend.has("/panels/@a"));
    assert.deepEqual(r.patches.get(""), [{ op: "replace", path: "/panels/0", value: { $scope: "files", $id: "a" } }]);
});

test("route: ops inside a scope the same patch made go to no one (it starts with its final state)", () => {
    const start: Json = { items: [] };
    const before = split(start);
    const patch: Patch = [
        { op: "add" as const, path: "/items/-", value: { $id: "x" } },
        { op: "add" as const, path: "/items/0/term", value: { $scope: "t", lines: [] } },
        { op: "add" as const, path: "/items/0/term/lines/-", value: 1 },
    ];
    const after = split(applyPatch(start, patch));
    const { patches } = route(before, after, patch, start);
    assert.deepEqual(patches.get(""), [
        { op: "add", path: "/items/-", value: { $id: "x" } },
        { op: "add", path: "/items/0/term", value: { $scope: "t" } },
    ]);
    assert.equal(patches.size, 1);
});

test("route: followed op by op: a scope made and removed by the same patch; members shifted before a scope", () => {
    const start: Json = { cells: { a: { $scope: "s", n: 0 } }, list: [{ $scope: "t", n: 0 }] };
    const before = split(start);
    const patch: Patch = [
        { op: "add", path: "/cells/b", value: { $scope: "s", n: 0 } },
        { op: "add", path: "/cells/b/n", value: 1 },
        { op: "remove", path: "/cells/b" },
        { op: "add", path: "/list/0", value: { x: 1 } },
        { op: "replace", path: "/list/1/n", value: 2 },
    ];
    const after = split(applyPatch(start, patch));
    const { patches } = route(before, after, patch, start);
    assert.deepEqual(patches.get("")?.map((o) => o.path), ["/cells/b", "/cells/b", "/list/0"]);
    assert.deepEqual(patches.get("/list/0"), [{ op: "replace", path: "/n", value: 2 }]);
});

test("directory lookup: a scope sees its own definitions only (no inheritance)", () => {
    const dir = { "": { a: "1", b: "1" }, "/files": { b: "2" }, "files/deep": { c: "3" }, "/files/deep": { d: "4" } };
    assert.deepEqual(visible(dir, ["files", "deep"]), { c: "3", d: "4" });
    assert.deepEqual(visible(dir, ["files"]), { b: "2" });
    assert.deepEqual(visible(dir, ["notes"]), {});
    assert.deepEqual(visible(dir, []), { a: "1", b: "1" });
});

test("the demo component map loads into definitions whose render is a function", async () => {
    const dir = await loadComponents(new URL("fixtures/demo.components.mjs", import.meta.url).pathname);
    for (const defs of Object.values(dir)) {
        for (const [name, def] of Object.entries(defs)) {
            const src = typeof def === "string" ? def : def.render;
            assert.equal(typeof (0, eval)(`(${src})`), "function", name);
        }
    }
});

test("split: a scope whose node says `$ended` is ended, and the scopes in it; veiled unless status-aware, once", () => {
    const full: Json = {
        a: { $scope: "p", $ended: true, inner: { $scope: "q" } },
        b: { $scope: "r" },
        c: { $scope: "s", $ended: true, $statusAware: true, inner: { $scope: "t" }, own: { $scope: "u", $statusAware: true } },
    };
    const by = Object.fromEntries(split(full).map((i) => [i.scopes.join("/"), [!!i.ended, !!i.veiled]]));
    assert.deepEqual(by, {
        "": [false, false],
        p: [true, true],
        "p/q": [true, false], // (under p's veil)
        r: [false, false],
        s: [true, false], // (it shows its end itself)
        "s/t": [true, true], // (what's in it doesn't: veiled)
        "s/u": [true, false],
    });
});
