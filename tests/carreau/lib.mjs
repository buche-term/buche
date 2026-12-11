// Shared by the carreau tests (ported from ~/bu/carreau/tests): each check is a
// node:test test; a workspace works on a store of its own, whose documents are
// frozen, as buche's are (a change in place, not in a transaction, throws).

import assert from "node:assert/strict";
import { test } from "node:test";
import { docFor, Workspace } from "../../src/components/carreau/core/workspace.ts";

export function check(name, ok) {
    test(name, () => assert.ok(ok));
}

function deepFreeze(x) {
    if (x && typeof x === "object" && !Object.isFrozen(x)) {
        Object.freeze(x);
        for (const v of Object.values(x)) deepFreeze(v);
    }
    return x;
}

/** A workspace on `root` (a layout tree), its documents frozen. */
export function wsOf(root) {
    let doc = deepFreeze(docFor({ root, floating: [] }));
    const ws = new Workspace({ get: () => doc, set: (d) => (doc = deepFreeze(d)) });
    ws.validateNav();
    return ws;
}
