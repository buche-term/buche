// JSON Patch (RFC 6902), applied without mutating: what a patch does not
// touch keeps its identity (structural sharing), so that views drawn from an
// unchanged subtree can skip redrawing it (core/scopes.ts cuts the state by
// identity too).
//
// Paths are JSON Pointers (RFC 6901): "/rows/0/name", "~1" for "/" and "~0"
// for "~"; "-" past the end of an array, for `add`.

import type { Json } from "./types.ts";

export type PatchOp =
    | { op: "add"; path: string; value: Json }
    | { op: "remove"; path: string }
    | { op: "replace"; path: string; value: Json }
    | { op: "move"; from: string; path: string }
    | { op: "copy"; from: string; path: string }
    | { op: "test"; path: string; value: Json };

export type Patch = PatchOp[];

/** A patch that does not apply (a path that is not there, a failed `test`). */
export class PatchError extends Error {
    /** The index of the operation that failed. */
    readonly index: number;

    constructor(message: string, index: number) {
        super(message);
        this.name = "PatchError";
        this.index = index;
    }
}

/** The tokens of a JSON Pointer ("" is the whole document). */
export function parsePointer(pointer: string): string[] {
    if (pointer === "") {
        return [];
    }
    if (!pointer.startsWith("/")) {
        throw new Error(`not a JSON Pointer: ${JSON.stringify(pointer)}`);
    }
    return pointer
        .slice(1)
        .split("/")
        .map((t) => t.replace(/~1/g, "/").replace(/~0/g, "~"));
}

/** The JSON Pointer of these tokens. */
export function formatPointer(tokens: readonly (string | number)[]): string {
    return tokens.map((t) => `/${String(t).replace(/~/g, "~0").replace(/\//g, "~1")}`).join("");
}

type Container = Json[] | { [key: string]: Json };

function isContainer(value: Json | undefined): value is Container {
    return typeof value === "object" && value !== null;
}

function arrayIndex(token: string, length: number, forAdd: boolean): number {
    if (forAdd && token === "-") {
        return length;
    }
    if (!/^(0|[1-9][0-9]*)$/.test(token)) {
        throw new Error(`bad array index ${JSON.stringify(token)}`);
    }
    const index = Number(token);
    if (index > length || (!forAdd && index === length)) {
        throw new Error(`array index ${index} out of bounds`);
    }
    return index;
}

/** The value at `tokens`, or undefined if there is none. */
export function getAt(doc: Json, tokens: readonly string[]): Json | undefined {
    let node: Json | undefined = doc;
    for (const token of tokens) {
        if (!isContainer(node)) {
            return undefined;
        }
        if (Array.isArray(node)) {
            if (!/^(0|[1-9][0-9]*)$/.test(token)) {
                return undefined;
            }
            node = node[Number(token)];
        } else {
            node = Object.hasOwn(node, token) ? node[token] : undefined;
        }
    }
    return node;
}

/** A copy of `doc` where the container at `tokens` (minus the last one) is
 *  replaced by what `edit` makes of a shallow copy of it: only the containers
 *  on the way are copied. */
function editAt(
    doc: Json,
    tokens: readonly string[],
    edit: (parent: Container, last: string) => void,
): Json {
    const walk = (node: Json, depth: number): Json => {
        if (!isContainer(node)) {
            throw new Error(`no container at ${formatPointer(tokens.slice(0, depth))}`);
        }
        const copy: Container = Array.isArray(node) ? node.slice() : { ...node };
        const token = tokens[depth]!;
        if (depth === tokens.length - 1) {
            edit(copy, token);
            return copy;
        }
        let child: Json | undefined;
        let key: string | number = token;
        if (Array.isArray(copy)) {
            key = arrayIndex(token, copy.length, false);
            child = copy[key];
        } else {
            child = Object.hasOwn(copy, token) ? copy[token] : undefined;
        }
        if (child === undefined) {
            throw new Error(`nothing at ${formatPointer(tokens.slice(0, depth + 1))}`);
        }
        (copy as Record<string | number, Json>)[key] = walk(child, depth + 1);
        return copy;
    };
    return walk(doc, 0);
}

function add(doc: Json, tokens: string[], value: Json): Json {
    if (tokens.length === 0) {
        return value;
    }
    return editAt(doc, tokens, (parent, last) => {
        if (Array.isArray(parent)) {
            parent.splice(arrayIndex(last, parent.length, true), 0, value);
        } else {
            parent[last] = value;
        }
    });
}

function remove(doc: Json, tokens: string[]): Json {
    if (tokens.length === 0) {
        throw new Error("cannot remove the whole document");
    }
    return editAt(doc, tokens, (parent, last) => {
        if (Array.isArray(parent)) {
            parent.splice(arrayIndex(last, parent.length, false), 1);
        } else {
            if (!Object.hasOwn(parent, last)) {
                throw new Error(`nothing at ${formatPointer(tokens)}`);
            }
            delete parent[last];
        }
    });
}

function replace(doc: Json, tokens: string[], value: Json): Json {
    if (tokens.length === 0) {
        return value;
    }
    return editAt(doc, tokens, (parent, last) => {
        if (Array.isArray(parent)) {
            parent[arrayIndex(last, parent.length, false)] = value;
        } else {
            if (!Object.hasOwn(parent, last)) {
                throw new Error(`nothing at ${formatPointer(tokens)}`);
            }
            parent[last] = value;
        }
    });
}

function deepEqual(a: Json | undefined, b: Json | undefined): boolean {
    if (a === b) {
        return true;
    }
    if (!isContainer(a) || !isContainer(b) || Array.isArray(a) !== Array.isArray(b)) {
        return false;
    }
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    return (
        ka.length === kb.length &&
        ka.every((k) => deepEqual((a as Record<string, Json>)[k], (b as Record<string, Json>)[k]))
    );
}

function applyOp(doc: Json, op: PatchOp): Json {
    const tokens = parsePointer(op.path);
    switch (op.op) {
        case "add":
            return add(doc, tokens, op.value);
        case "remove":
            return remove(doc, tokens);
        case "replace":
            return replace(doc, tokens, op.value);
        case "move": {
            const from = parsePointer(op.from);
            if (tokens.length > from.length && from.every((t, i) => t === tokens[i])) {
                throw new Error("cannot move a value into itself");
            }
            const value = getAt(doc, from);
            if (value === undefined) {
                throw new Error(`nothing at ${op.from}`);
            }
            return add(remove(doc, from), tokens, value);
        }
        case "copy": {
            const value = getAt(doc, parsePointer(op.from));
            if (value === undefined) {
                throw new Error(`nothing at ${op.from}`);
            }
            return add(doc, tokens, value);
        }
        case "test":
            if (!deepEqual(getAt(doc, tokens), op.value)) {
                throw new Error(`test failed at ${op.path}`);
            }
            return doc;
        default:
            throw new Error(`unknown operation ${JSON.stringify((op as { op: unknown }).op)}`);
    }
}

/** `doc` with `patch` applied, all or nothing: throws a PatchError (and
 *  `doc` is left as it was) if an operation does not apply. */
export function applyPatch(doc: Json, patch: Patch): Json {
    if (!Array.isArray(patch)) {
        throw new PatchError("a patch is an array of operations", 0);
    }
    let result = doc;
    patch.forEach((op, index) => {
        try {
            result = applyOp(result, op);
        } catch (err) {
            throw new PatchError(
                `operation ${index} (${op?.op} ${op?.path}): ${(err as Error).message}`,
                index,
            );
        }
    });
    return result;
}

/** `patch` with its paths (and `from`s) under `prefix` (a JSON Pointer): what
 *  a patch relative to the node at `prefix` is for the whole document. */
export function prefixPatch(prefix: string, patch: Patch): Patch {
    if (prefix === "") {
        return patch;
    }
    return patch.map((op) =>
        "from" in op
            ? { ...op, from: prefix + op.from, path: prefix + op.path }
            : { ...op, path: prefix + op.path },
    );
}
