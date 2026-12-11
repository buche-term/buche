import assert from "node:assert/strict";
import { test } from "node:test";
import { applyPatch, type Patch, type PatchOp } from "../src/core/json-patch.ts";
import { readPolicy, Retention } from "../src/core/retention.ts";
import type { Json } from "../src/core/types.ts";

const make = (policy: unknown) => {
    const r = new Retention();
    r.setPolicy(readPolicy(policy));
    return r;
};
const add = (path: string, value: Json): PatchOp => ({ op: "add", path, value });

test("appends past `last`: the oldest go, as removes after the add", () => {
    const r = make({ "/xs": { stream: true, retention: { last: 3 } } });
    r.state({ xs: [] });
    // (Appends come out at their index here.)
    for (let i = 0; i < 3; i++) assert.deepEqual(r.patch([add("/xs/-", i)]), [add(`/xs/${i}`, i)]);
    assert.deepEqual(r.patch([add("/xs/-", 3)]), [add("/xs/3", 3), { op: "remove", path: "/xs/0" }]);
    assert.deepEqual(r.patch([add("/xs/4", 4)]), [add("/xs/3", 4), { op: "remove", path: "/xs/0" }]);
    assert.deepEqual(r.doc, { xs: [2, 3, 4] });
    // (The producer's indices: 4 is ours 2; 1 was dropped.)
    assert.deepEqual(r.patch([{ op: "replace", path: "/xs/4", value: "four" }]), [{ op: "replace", path: "/xs/2", value: "four" }]);
    assert.deepEqual(r.patch([{ op: "replace", path: "/xs/1", value: "x" }]), []);
    assert.deepEqual(r.patch([{ op: "remove", path: "/xs/0" }]), []);
    // (After that removal, the producer's 2 is ours 1.)
    assert.deepEqual(r.patch([{ op: "replace", path: "/xs/2", value: "three" }]), [{ op: "replace", path: "/xs/1", value: "three" }]);
    assert.deepEqual(r.doc, { xs: [2, "three", "four"] });
});

test("first and last: the middle goes; a state is pruned whole", () => {
    const r = make({ "/xs": { retention: { first: 2, last: 2 } } });
    assert.deepEqual(r.state({ xs: [0, 1, 2, 3, 4, 5], other: [1, 2, 3, 4, 5] }), { xs: [0, 1, 4, 5], other: [1, 2, 3, 4, 5] });
    assert.deepEqual(r.patch([add("/xs/-", 6)]), [add("/xs/4", 6), { op: "remove", path: "/xs/2" }]);
    assert.deepEqual(r.doc, { xs: [0, 1, 5, 6], other: [1, 2, 3, 4, 5] });
    // (Into the head: its last goes, into the dropped part.)
    assert.deepEqual(r.patch([add("/xs/0", "a")]), [add("/xs/0", "a"), { op: "remove", path: "/xs/2" }]);
    assert.deepEqual((r.doc as { xs: Json[] }).xs, ["a", 0, 5, 6]);
    // (A deeper op on something dropped: dropped too; on something kept: there.)
    r.state({ xs: [{ n: 0 }, { n: 1 }, { n: 2 }, { n: 3 }, { n: 4 }, { n: 5 }] });
    assert.deepEqual(r.patch([{ op: "replace", path: "/xs/3/n", value: 9 }]), []);
    assert.deepEqual(r.patch([{ op: "replace", path: "/xs/5/n", value: 9 }]), [{ op: "replace", path: "/xs/3/n", value: 9 }]);
});

test("only `first`: the head is kept, the rest only counted", () => {
    const r = make({ "/xs": { retention: { first: 2 } } });
    r.state({ xs: [] });
    const out = [0, 1, 2, 3].flatMap((i) => r.patch([add("/xs/-", i)]));
    assert.deepEqual(out, [add("/xs/0", 0), add("/xs/1", 1), add("/xs/2", 2), { op: "remove", path: "/xs/2" }, add("/xs/2", 3), { op: "remove", path: "/xs/2" }]);
    assert.deepEqual(r.doc, { xs: [0, 1] });
});

test("nested streams (`*`), a whole array replaced, and a tightened policy", () => {
    const r = make({ "/sections/*/rows": { stream: true, retention: { last: 2 } } });
    assert.deepEqual(r.state({ sections: [{ rows: [1, 2, 3] }, { rows: [4] }] }), { sections: [{ rows: [2, 3] }, { rows: [4] }] });
    assert.deepEqual(r.patch([add("/sections/0/rows/-", 9)]), [add("/sections/0/rows/2", 9), { op: "remove", path: "/sections/0/rows/0" }]);
    assert.deepEqual(r.patch([{ op: "replace", path: "/sections/1/rows", value: [5, 6, 7] }]), [{ op: "replace", path: "/sections/1/rows", value: [6, 7] }]);
    // (Its window starts over with the new array.)
    assert.deepEqual(r.patch([{ op: "replace", path: "/sections/1/rows/2", value: 70 }]), [{ op: "replace", path: "/sections/1/rows/1", value: 70 }]);
    const tighter = r.setPolicy(readPolicy({ "/sections/*/rows": { retention: { last: 1 } } }));
    assert.deepEqual(tighter, { sections: [{ rows: [9] }, { rows: [70] }] });
    assert.deepEqual(r.patch([{ op: "replace", path: "/sections/0/rows/3", value: 90 }]), [{ op: "replace", path: "/sections/0/rows/0", value: 90 }]);
    // (No policy: what was dropped stays so, and indices are still translated.)
    assert.equal(r.setPolicy({}), null);
    assert.deepEqual(r.patch([add("/sections/0/rows/-", 10)]), [add("/sections/0/rows/1", 10)]);
});

test("moves and copies: kept values move, dropped ones leave a placeholder", () => {
    const r = make({ "/xs": { retention: { last: 3 } } });
    r.state({ xs: [0, 1, 2, 3, 4], ys: [] });
    assert.deepEqual(r.patch([{ op: "copy", from: "/xs/4", path: "/ys/-" }]), [add("/ys/-", 4)]);
    assert.deepEqual(r.patch([{ op: "move", from: "/xs/0", path: "/ys/-" }]), [add("/ys/-", null)]);
    assert.deepEqual(r.doc, { xs: [2, 3, 4], ys: [4, null] });
});

test("no policy: states and patches go through as they are", () => {
    const r = new Retention();
    const s = { xs: [1, 2, 3] };
    assert.equal(r.state(s), s);
    const p: Patch = [add("/xs/-", 4)];
    assert.equal(r.patch(p), p);
    assert.deepEqual(r.doc, { xs: [1, 2, 3, 4] });
});

// Random producer ops on one array: what's kept is always the producer's head and tail (by
// unique values), within bounds; and a second transform after the first keeps the same.
test("random ops: what's kept is the producer's head and tail; applied twice, the same", () => {
    let seed = 7;
    const rand = (n: number) => {
        seed = (seed * 1103515245 + 12345) % 2 ** 31;
        return seed % n;
    };
    for (const policy of [{ last: 5 }, { first: 3 }, { first: 2, last: 4 }]) {
        const r1 = make({ "/xs": { retention: policy } });
        const r2 = make({ "/xs": { retention: policy } });
        let producer: Json = { xs: [] };
        r2.state(r1.state(producer));
        let next = 0;
        for (let step = 0; step < 400; step++) {
            const xs = (producer as { xs: Json[] }).xs;
            const k = rand(10);
            let op: PatchOp;
            if (k < 5 || xs.length === 0) op = add(`/xs/${rand(3) === 0 ? rand(xs.length + 1) : "-"}`, next++);
            else if (k < 8) op = { op: "remove", path: `/xs/${rand(xs.length)}` };
            else op = { op: "replace", path: `/xs/${rand(xs.length)}`, value: next++ };
            producer = applyPatch(producer, [op]);
            const out1 = r1.patch([op]);
            r2.patch(out1);
            const kept = (r1.doc as { xs: Json[] }).xs;
            const all = (producer as { xs: Json[] }).xs;
            const w = (r1 as unknown as { wins: Map<string, { F: number; D: number }> }).wins.get("/xs")!;
            assert.equal(all.length, kept.length + w.D, `lengths at step ${step}`);
            assert.deepEqual(kept, [...all.slice(0, w.F), ...all.slice(w.F + w.D)], `head and tail at step ${step}`);
            assert.ok(w.F <= (policy.first ?? 0) && kept.length - w.F <= (policy.last ?? 0), `bounds at step ${step}`);
            assert.deepEqual(r2.doc, r1.doc, `twice at step ${step}`);
        }
    }
});

test("a session's front keeps what's retained, forwards that, and replays the policy first", async () => {
    const { Front } = await import("../src/server/front.ts");
    const front = new Front();
    front.fromShell({ protocol: 1 });
    const policy = { "/xs": { retention: { last: 2 } } };
    front.fromShell({ type: "policy", policy });
    assert.deepEqual(front.fromShell({ type: "state", state: { xs: [1, 2, 3] } }), { type: "state", state: { xs: [2, 3] } });
    assert.deepEqual(front.fromShell({ type: "patch", patch: [add("/xs/-", 4)] }), {
        type: "patch",
        patch: [add("/xs/2", 4), { op: "remove", path: "/xs/0" }],
    });
    // (On something dropped: nothing to forward.)
    assert.equal(front.fromShell({ type: "patch", patch: [{ op: "replace", path: "/xs/0", value: 0 }] }), null);
    const replay = front.replay();
    assert.deepEqual(replay.slice(1), [{ type: "policy", policy }, { type: "state", state: { xs: [3, 4] } }]);
});
