// Cutting the state into scopes.
//
// Any object node (but the root) with a `$scope` field starts a new scope: its
// subtree is drawn by components from that scope's directory, in that scope's
// compartment, and none of it is visible to the enclosing scope, which holds
// only a stub in its place (`{"$scope": name, "$id"?: id}`; its components
// see an opaque handle: see src/worker/instance.ts).
//
// Vocabulary:
//
// - a **scope** is a name in the component directory (and, eventually, a
//   trust domain: a process). Its full name is the chain of `$scope` names
//   from the root: ["notes", "sketch"].
// - an **instance** is one rendered subtree. Several instances may
//   belong to the same scope (one process showing two disjoint parts of the
//   state). An instance is identified by its **key**: the address of its stub
//   in each enclosing instance, from the root (the root instance's key: []).
// - an **address** is a path relative to the instance's root, where array
//   members that have an `$id` are named by it: `/items/@17`. It is what
//   overlay entries and instance keys are tied to, so they follow a node that
//   moves among its siblings.

import { applyPatch, formatPointer, getAt, type Patch, type PatchOp, parsePointer } from "./json-patch.ts";
import { isRecord, type Json } from "./types.ts";

export interface Instance {
    /** The address of the instance's stub in each enclosing instance. */
    key: string[];
    /** The chain of `$scope` names (the directory lookup path). */
    scopes: string[];
    /** Where the instance's root is in the full state (JSON Pointer tokens). */
    pointer: string[];
    /** What the instance sees: its subtree, nested scopes cut off as stubs. */
    state: Json;
    /** Its process is done: its scope's node (or an enclosing scope's) says `"$ended": true`.
     *  Its components see `ctx.ended`, and nothing they say reaches the process. */
    ended?: boolean;
    /** Ended, and its contents don't show it themselves (its node doesn't say
     *  `"$statusAware": true`): it's veiled, and inert. (Only the outermost: what's in it is
     *  under the same veil.) */
    veiled?: boolean;
}

export function instanceId(key: readonly string[]): string {
    return key.join("|");
}

export function scopeName(scopes: readonly string[]): string {
    return scopes.length === 0 ? "" : `/${scopes.join("/")}`;
}

export function isScopeNode(node: unknown): node is { $scope: string } {
    return isRecord(node) && typeof node.$scope === "string";
}

export function stubOf(node: { $scope: string; $id?: Json }): Json {
    return node.$id === undefined ? { $scope: node.$scope } : { $scope: node.$scope, $id: node.$id };
}

// (By identity: patches keep what they do not touch, so a subtree that did
// not change is cut the same, to the same object, and views drawn from it can
// skip redrawing.)
const cut = new WeakMap<object, Json>();
const cutRoot = new WeakMap<object, Json>();

/** The node as its own instance sees it: nested scopes replaced by stubs. */
export function localize(node: Json, isRoot = true): Json {
    if (node === null || typeof node !== "object") {
        return node;
    }
    if (!isRoot && isScopeNode(node)) {
        return stubOf(node as { $scope: string; $id?: Json });
    }
    if (isRoot && isScopeNode(node)) {
        // (Memoized apart: the same object is a stub as a child.)
        const known = cutRoot.get(node);
        if (known !== undefined) {
            return known;
        }
        const result = localizeChildren(node);
        cutRoot.set(node, result);
        return result;
    }
    const known = cut.get(node);
    if (known !== undefined) {
        return known;
    }
    const result = localizeChildren(node);
    cut.set(node, result);
    return result;
}

function localizeChildren(node: Json[] | { [k: string]: Json }): Json {
    let changed = false;
    if (Array.isArray(node)) {
        const out = node.map((child) => {
            const c = localize(child, false);
            changed ||= c !== child;
            return c;
        });
        return changed ? out : node;
    }
    const out: { [k: string]: Json } = {};
    for (const [k, child] of Object.entries(node)) {
        const c = localize(child, false);
        changed ||= c !== child;
        out[k] = c;
    }
    return changed ? out : node;
}

/** The address of the node at `tokens` under `root`. */
export function addressOf(root: Json, tokens: readonly string[]): string {
    const segments: string[] = [];
    let current: Json | undefined = root;
    for (const token of tokens) {
        const next: Json | undefined =
            current === undefined || current === null ? undefined : getAt(current, [token]);
        const id = isRecord(next) ? next.$id : undefined;
        if (Array.isArray(current) && (typeof id === "string" || typeof id === "number")) {
            segments.push(`@${id}`);
        } else {
            segments.push(token);
        }
        current = next;
    }
    return formatPointer(segments);
}

/** Every instance in the state (the root first, then depth first). */
export function split(full: Json): Instance[] {
    const out: Instance[] = [];
    // (`underVeil`: in a veiled scope, whose veil covers what's in it.)
    const visit = (node: Json, inst: Omit<Instance, "state">, rel: string[], underVeil: boolean): void => {
        if (node === null || typeof node !== "object") {
            return;
        }
        const entries: [string, Json][] = Array.isArray(node)
            ? node.map((v, i) => [String(i), v])
            : Object.entries(node);
        for (const [k, child] of entries) {
            const childRel = [...rel, k];
            if (isScopeNode(child)) {
                const instRoot = getAt(full, inst.pointer) ?? null;
                const node = child as Record<string, Json>;
                const ended = !!inst.ended || node.$ended === true;
                const veiled = ended && !underVeil && node.$statusAware !== true;
                const nested = {
                    key: [...inst.key, addressOf(instRoot, childRel)],
                    scopes: [...inst.scopes, child.$scope],
                    pointer: [...inst.pointer, ...childRel],
                    ...(ended ? { ended } : {}),
                    ...(veiled ? { veiled } : {}),
                };
                out.push({ ...nested, state: localize(child) });
                visit(child, nested, [], underVeil || veiled);
            } else {
                visit(child, inst, childRel, underVeil);
            }
        }
    };
    const root = { key: [], scopes: [], pointer: [] };
    out.push({ ...root, state: localize(full) });
    visit(full, root, [], false);
    return out;
}

/** Why a patch from an instance may not apply to the full state (null: it
 *  may). An instance can change anything it sees, and remove or replace the
 *  stubs of nested scopes, but not reach into them. */
export function refuse(local: Json, patch: Patch): string | null {
    for (const op of patch) {
        for (const p of "from" in op ? [op.path, op.from] : [op.path]) {
            const tokens = parsePointer(p);
            let node: Json | undefined = local;
            for (let i = 0; i < tokens.length; i++) {
                if (i > 0 && isScopeNode(node)) {
                    return `${op.op} ${p}: inside a nested scope`;
                }
                node =
                    node === null || node === undefined || typeof node !== "object"
                        ? undefined
                        : getAt(node, [tokens[i]!]);
            }
        }
    }
    return null;
}

function isPrefix(prefix: readonly string[], tokens: readonly string[]): boolean {
    return prefix.length <= tokens.length && prefix.every((t, i) => tokens[i] === t);
}

/** What each instance must be told after `patch` (a change from outside,
 *  e.g. the process) changed the full state from `before` to `after`:
 *  a patch of its own, relative to its root, or its whole state again (when
 *  the change replaced or moved what it sits in). Instances not listed are
 *  untouched: a change only goes where it applies.
 *
 *  Given the state before (`start`), scopes are followed op by op: an op inside a scope an
 *  earlier op of the same patch made (even if a later one removes it) is for no one (that
 *  instance starts with its state as it ends up, or never starts), and ops find their scope
 *  where the patch has moved it (array members added or removed before it). */
export function route(
    before: Instance[],
    after: Instance[],
    patch: Patch,
    start?: Json,
): { patches: Map<string, Patch>; resend: Set<string> } {
    const patches = new Map<string, Patch>();
    const resend = new Set<string>();
    const rootId = instanceId(before[0]?.key ?? []);
    // The scopes there are as the patch goes: where they are (tokens), and their instance's id
    // (null: made by this patch).
    let live: { ptr: string[]; id: string | null }[] = before.slice(1).map((i) => ({ ptr: i.pointer, id: instanceId(i.key) }));
    let doc: Json | undefined = start;
    const ownerOf = (tokens: string[]) => {
        let best: { ptr: string[]; id: string | null } = { ptr: [], id: rootId };
        for (const l of live) {
            if (l.ptr.length > best.ptr.length && l.ptr.length < tokens.length && isPrefix(l.ptr, tokens)) best = l;
        }
        return best;
    };
    /** Scopes in the node at `tokens` (of the state as it is now): made by this patch. */
    const scan = (tokens: string[]) => {
        const node = doc === undefined ? undefined : getAt(doc, tokens);
        const walk = (n: Json | undefined, at: string[]): void => {
            if (n === null || typeof n !== "object") return;
            if (isScopeNode(n) && at.length) live.push({ ptr: at, id: null });
            const entries: [string, Json][] = Array.isArray(n) ? n.map((v, i) => [String(i), v]) : Object.entries(n);
            for (const [k, v] of entries) walk(v, [...at, k]);
        };
        if (node !== undefined && isScopeNode(node)) live.push({ ptr: tokens, id: null });
        const entries: [string, Json][] = node && typeof node === "object" ? (Array.isArray(node) ? node.map((v, i) => [String(i), v]) : Object.entries(node)) : [];
        for (const [k, v] of entries) walk(v, [...tokens, k]);
    };
    const drop = (tokens: string[]) => {
        live = live.filter((l) => !isPrefix(tokens, l.ptr));
    };
    /** Array members after `index` under `parent` moved by `by` (an insertion or a removal). */
    const shift = (parent: string[], index: number, by: number) => {
        for (const l of live) {
            if (l.ptr.length > parent.length && isPrefix(parent, l.ptr)) {
                const i = Number(l.ptr[parent.length]);
                if (Number.isInteger(i) && i >= index) l.ptr = [...l.ptr.slice(0, parent.length), String(i + by), ...l.ptr.slice(parent.length + 1)];
            }
        }
    };
    const isArrayAt = (tokens: string[]) => doc !== undefined && Array.isArray(getAt(doc, tokens));

    for (const op of patch) {
        let tokens = parsePointer(op.path);
        const own = ownerOf(tokens);
        // Instances at or under the target are replaced, removed or moved.
        for (const inst of after) {
            if (inst.pointer.length >= tokens.length && isPrefix(tokens, inst.pointer)) {
                resend.add(instanceId(inst.key));
            }
        }
        let skip = own.id === null;
        if ("from" in op) {
            const fromOwner = ownerOf(parsePointer(op.from));
            if (fromOwner.id !== own.id) {
                if (own.id) resend.add(own.id);
                if (fromOwner.id) resend.add(fromOwner.id);
                skip = true;
            }
        }
        // (The scopes there are, after this op.)
        if (start !== undefined) {
            const parent = tokens.slice(0, -1);
            const last = tokens[tokens.length - 1];
            const inArray = tokens.length > 0 && isArrayAt(parent);
            if (op.op === "remove" || op.op === "replace" || op.op === "move") {
                if (op.op === "move") {
                    const from = parsePointer(op.from);
                    drop(from);
                    if (isArrayAt(from.slice(0, -1))) shift(from.slice(0, -1), Number(from[from.length - 1]) + 1, -1);
                }
                drop(tokens);
                if (op.op === "remove" && inArray) shift(parent, Number(last) + 1, -1);
            }
            try {
                doc = applyPatch(doc as Json, [op]);
            } catch {
                doc = undefined;
            }
            if (op.op === "add" || op.op === "copy" || op.op === "move") {
                if (inArray && last !== undefined) {
                    const index = last === "-" ? ((getAt(doc as Json, parent) as Json[] | undefined)?.length ?? 1) - 1 : Number(last);
                    tokens = [...parent, String(index)];
                    shift(parent, index, 1);
                    // (The one just added: not shifted.)
                    drop(tokens);
                } else {
                    drop(tokens);
                }
            }
            if (op.op === "add" || op.op === "replace" || op.op === "copy" || op.op === "move") scan(tokens);
        }
        if (skip || tokens.length === 0) {
            continue;
        }
        const id = own.id!;
        const rel = (p: string) => formatPointer(parsePointer(p).slice(own.ptr.length));
        const relOp = {
            ...op,
            path: formatPointer(parsePointer(op.path).slice(own.ptr.length)),
            ...("from" in op ? { from: rel(op.from) } : {}),
            ...("value" in op ? { value: localize(op.value, false) } : {}),
        } as PatchOp;
        if (!patches.has(id)) {
            patches.set(id, []);
        }
        patches.get(id)!.push(relOp);
    }
    for (const id of resend) {
        patches.delete(id);
    }
    return { patches, resend };
}
