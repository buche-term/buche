// A process's policy (`{"type": "policy", "policy": {...}}`: docs/protocol.md), and the
// retention it asks for: arrays kept to their first and last items, the rest dropped where the
// state is kept (the page, a session's front), not by the producer, which goes on addressing
// its whole array. So the producer's patches are translated here, onto what's kept.
//
// `Retention` is a transform: the producer's states and patches in, states and patches on the
// pruned copy out (with the evictions they cause, as `remove`s). Applied twice (a session's
// front, then its window), the second is the identity: what comes is within bounds already.
//
// Each retained array is `head ++ dropped ++ tail` for the producer and `head ++ tail` here:
// `F` items kept at the head (at most `first`), `D` dropped after them, then the tail (at most
// `last`). A producer index `i` is ours as `i` (in the head), nothing (dropped: an op on it is
// dropped too), or `i - D` (in the tail). What goes into the dropped part is only counted.
// Retained arrays are known by their producer pointer: one nested in another retained array
// keeps its key when items are inserted before it (a limit).

import { applyPatch, formatPointer, getAt, type Patch, type PatchOp, parsePointer } from "./json-patch.ts";
import { isRecord as isObj, type Json } from "./types.ts";

export interface PolicyEntry {
    /** A principal stream: what grep and the like go through. */
    stream?: boolean;
    /** The searchable fields of the node (its items', for an array): pointers relative to it. */
    search?: string[];
    retention?: { first?: number; last?: number };
}

/** By JSON Pointer (`*`: any one segment); `""`: the state itself. */
export type Policy = Record<string, PolicyEntry>;

interface Rule {
    tokens: string[];
    first: number;
    last: number;
}

interface Win {
    first: number;
    last: number;
    /** Items kept at the head. */
    F: number;
    /** Items dropped after them. */
    D: number;
}

/** The well-formed entries of a policy (others ignored). */
export function readPolicy(p: unknown): Policy {
    const out: Policy = {};
    if (!isObj(p)) return out;
    for (const [path, e] of Object.entries(p)) {
        if (!isObj(e) || (path !== "" && !path.startsWith("/"))) continue;
        const entry: PolicyEntry = {};
        if (e.stream === true) entry.stream = true;
        if (Array.isArray(e.search)) entry.search = e.search.filter((s): s is string => typeof s === "string");
        const r = e.retention;
        if (isObj(r)) {
            const n = (v: Json | undefined) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : undefined);
            const first = n(r.first);
            const last = n(r.last);
            if (first !== undefined || last !== undefined) entry.retention = { ...(first !== undefined ? { first } : {}), ...(last !== undefined ? { last } : {}) };
        }
        out[path] = entry;
    }
    return out;
}

export class Retention {
    /** What's kept (the pruned state). */
    doc: Json = null;
    private rules: Rule[] = [];
    private wins = new Map<string, Win>();

    /** Whether anything is retained (else states and patches go through as they are). */
    get active(): boolean {
        return this.rules.length > 0 || this.wins.size > 0;
    }

    /** A new policy: the state kept is pruned to it now; returns it if that changed it (to be
     *  sent whole), else null. Arrays pruned already stay so (what was dropped is gone). */
    setPolicy(policy: Policy): Json | null {
        this.rules = [];
        for (const [path, e] of Object.entries(policy)) {
            const r = e.retention;
            if (!r) continue;
            // (Only `first`: none of the tail; only `last`: none of the head.)
            const first = r.first ?? (r.last !== undefined ? 0 : Infinity);
            const last = r.last ?? (r.first !== undefined ? 0 : Infinity);
            this.rules.push({ tokens: parsePointer(path), first, last });
        }
        // (Arrays no longer retained keep their window, to translate indices, with no limit.)
        for (const [key, w] of this.wins) {
            const rule = this.ruleFor(parsePointer(key));
            w.first = rule?.first ?? Infinity;
            w.last = rule?.last ?? Infinity;
        }
        const before = this.doc;
        this.doc = this.prune(this.doc, [], true);
        return this.doc === before ? null : this.doc;
    }

    /** The producer's whole state: what's kept of it. */
    state(state: Json): Json {
        this.wins.clear();
        this.doc = this.rules.length ? this.prune(state, [], false) : state;
        return this.doc;
    }

    /** The producer's patch: the patch on what's kept (empty: nothing of it is kept). */
    patch(patch: Patch): Patch {
        // (An op that doesn't apply goes on as it is: where it's applied next says so.)
        const apply = (o: PatchOp) => {
            try {
                this.doc = applyPatch(this.doc, [o]);
            } catch {}
        };
        if (!this.active) {
            patch.forEach(apply);
            return patch;
        }
        const out: Patch = [];
        for (const op of patch) {
            let ops: PatchOp[];
            try {
                ops = this.op(op);
            } catch {
                ops = [op];
            }
            for (const o of ops) {
                apply(o);
                out.push(o);
            }
        }
        return out;
    }

    // ── Rules and windows ───────────────────────────────────────────────────

    private ruleFor(tokens: readonly string[]): Rule | null {
        for (const r of this.rules) {
            if (r.tokens.length === tokens.length && r.tokens.every((t, i) => t === "*" || t === tokens[i])) return r;
        }
        return null;
    }

    /** The window of the array at (producer) `tokens`, if it's retained (made if new). */
    private winAt(tokens: readonly string[], length: number): Win | null {
        const key = formatPointer(tokens);
        const w = this.wins.get(key);
        if (w) return w;
        const rule = this.ruleFor(tokens);
        if (!rule) return null;
        const made = { first: rule.first, last: rule.last, F: Math.min(rule.first, length), D: 0 };
        this.wins.set(key, made);
        return made;
    }

    /** Windows at or under (producer) `tokens` are gone (what they were for was replaced). */
    private forget(tokens: readonly string[]): void {
        const key = formatPointer(tokens);
        for (const k of [...this.wins.keys()]) {
            if (k === key || k.startsWith(`${key}/`)) this.wins.delete(k);
        }
    }

    /** `value` (at producer `tokens`) with its retained arrays pruned (and their windows made).
     *  `again`: it's ours already (a new policy): windows there are kept, and tightened. */
    private prune(value: Json, tokens: string[], again: boolean): Json {
        if (Array.isArray(value)) {
            const key = formatPointer(tokens);
            let items = value;
            const rule = this.ruleFor(tokens);
            const old = again ? this.wins.get(key) : undefined;
            if (rule || old) {
                const first = rule?.first ?? Infinity;
                const last = rule?.last ?? Infinity;
                const F0 = old ? Math.min(old.F, items.length) : Math.min(items.length, first);
                const T0 = items.length - F0;
                const F = Math.min(F0, first);
                const T = Math.min(T0, last);
                const D = (old?.D ?? 0) + (F0 - F) + (T0 - T);
                if (F !== F0 || T !== T0) items = [...items.slice(0, F), ...items.slice(items.length - T)];
                this.wins.set(key, { first, last, F: D === 0 ? Math.min(first, items.length) : F, D });
                // (Their items, by their producer indices.)
                const w = this.wins.get(key)!;
                let changed = items !== value;
                const next = items.map((item, j) => {
                    const p = this.prune(item, [...tokens, String(j < w.F ? j : j + w.D)], again);
                    changed ||= p !== item;
                    return p;
                });
                return changed ? next : value;
            }
            let changed = false;
            const next = items.map((item, j) => {
                const p = this.prune(item, [...tokens, String(j)], again);
                changed ||= p !== item;
                return p;
            });
            return changed ? next : value;
        }
        if (isObj(value)) {
            let changed = false;
            const next: { [k: string]: Json } = {};
            for (const [k, v] of Object.entries(value)) {
                const p = this.prune(v, [...tokens, k], again);
                changed ||= p !== v;
                next[k] = p;
            }
            return changed ? next : value;
        }
        return value;
    }

    // ── Translating an operation ────────────────────────────────────────────

    /** Producer index `i` in `w`: ours, or null (dropped). */
    private static map(w: Win, i: number): number | null {
        if (i < w.F) return i;
        if (i < w.F + w.D) return null;
        return i - w.D;
    }

    /** Where (producer) `pointer` is ours: our pointer and its producer tokens, or null (it's in
     *  something dropped). `lastIsIndex`: the last token is left as is (an array op's index). */
    private locate(pointer: string, lastIsIndex: boolean): { ours: string[]; tokens: string[] } | null {
        const tokens = parsePointer(pointer);
        const ours: string[] = [];
        let node: Json | undefined = this.doc;
        for (let k = 0; k < tokens.length; k++) {
            let tok = tokens[k]!;
            if (Array.isArray(node) && !(lastIsIndex && k === tokens.length - 1)) {
                const w = this.winAt(tokens.slice(0, k), node.length);
                if (w && tok !== "-") {
                    const m = Retention.map(w, Number(tok));
                    if (m === null) return null;
                    tok = String(m);
                }
            }
            ours.push(tok);
            node = node === null || typeof node !== "object" ? undefined : getAt(node, [tok]);
        }
        return { ours, tokens };
    }

    /** One producer op: the ops on what's kept. */
    private op(op: PatchOp): PatchOp[] {
        if (op.op === "move" || op.op === "copy") {
            // (As a removal and an addition: the value from what's kept, a placeholder if it was
            // dropped, so that indices stay in step.)
            const from = this.locate(op.from, false);
            const value = from ? getAt(this.doc, from.ours) ?? null : null;
            const out = op.op === "move" ? this.op({ op: "remove", path: op.from }) : [];
            return [...out, ...this.op({ op: "add", path: op.path, value })];
        }
        const tokens = parsePointer(op.path);
        const parentTokens = tokens.slice(0, -1);
        const parent = tokens.length ? this.locate(formatPointer(parentTokens), false) : { ours: [], tokens: [] };
        if (!parent) {
            // (In something dropped.)
            return [];
        }
        const container = getAt(this.doc, parent.ours);
        const last = tokens[tokens.length - 1];
        const w = Array.isArray(container) && last !== undefined ? this.winAt(parentTokens, container.length) : null;
        const pruned = (v: Json, at: string[]) => this.prune(v, at, false);
        if (!w || !Array.isArray(container)) {
            // (Not an item of a retained array: as it is, its value pruned, windows under it reset.)
            const ours = [...parent.ours, ...(last !== undefined ? [last] : [])];
            if (op.op === "remove" || op.op === "add" || op.op === "replace") this.forget(tokens);
            if (op.op === "remove") return [{ op: "remove", path: formatPointer(ours) }];
            if (op.op === "test") return [{ ...op, path: formatPointer(ours) }];
            const at = Array.isArray(container) && op.op === "add" && last === "-" ? [...parentTokens, String(container.length)] : tokens;
            return [{ op: op.op, path: formatPointer(ours), value: pruned(op.value, at) } as PatchOp];
        }
        // An item of a retained array.
        const base = parent.ours;
        const at = (i: number) => formatPointer([...base, String(i)]);
        const L = container.length;
        if (op.op === "add") {
            const n = L + w.D;
            const i = last === "-" ? n : Number(last);
            const out: PatchOp[] = [];
            let len = L;
            if (i < w.F) {
                out.push({ op: "add", path: at(i), value: pruned(op.value, [...parentTokens, String(i)]) });
                w.F++;
                len++;
            } else if (w.D > 0 && i < w.F + w.D) {
                w.D++;
                return [];
            } else {
                out.push({ op: "add", path: at(i - w.D), value: pruned(op.value, [...parentTokens, String(i)]) });
                len++;
            }
            if (w.D === 0) w.F = Math.min(w.first, len);
            // The head overflowed: its last item goes (to the tail if there's room and nothing was
            // dropped yet; else dropped).
            if (w.F > w.first) {
                w.F--;
                if (w.D > 0 || len - w.F > w.last) {
                    out.push({ op: "remove", path: at(w.F) });
                    w.D++;
                    len--;
                }
            }
            // The tail overflowed: its first items go.
            while (len - w.F > w.last) {
                out.push({ op: "remove", path: at(w.F) });
                w.D++;
                len--;
            }
            return out;
        }
        const i = Number(last);
        const m = Retention.map(w, i);
        if (op.op === "remove") {
            if (m === null) {
                w.D--;
                return [];
            }
            if (i < w.F) w.F--;
            this.forget(tokens);
            if (w.D === 0) w.F = Math.min(w.first, L - 1);
            return [{ op: "remove", path: at(m) }];
        }
        if (m === null) return [];
        if (op.op === "replace") {
            this.forget(tokens);
            return [{ op: "replace", path: at(m), value: pruned(op.value, tokens) }];
        }
        return [{ ...op, path: at(m) }];
    }
}

/** Each producer's retention, by a key of its scope (made as needed). */
export class Retentions extends Map<string, Retention> {
    of(key: string): Retention {
        let r = this.get(key);
        if (!r) this.set(key, (r = new Retention()));
        return r;
    }
}
