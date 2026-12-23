// One instance, rendered in a worker: its state (nested scopes cut off as
// stubs), its overlay, its components (evaluated in its scope's
// compartment), and what it rendered last.
//
// Components see their node as frozen data, where a nested scope is an opaque
// handle: they can draw it (`ctx.render(handle)`, or by path), never read it.
// They return trees made with `ctx.h` / `ctx.html` (see core/protocol.ts),
// with handler functions in `on*` props: those stay here, by id, and the host
// sends events back by id.
//
// Rendering is by boundary: one per rendered node. A boundary is drawn again
// when its node (by identity: patches copy only what they change), its
// overlay entry, its component or `ended` changed; otherwise its last output
// stands. Only boundaries whose output changed go to the host.
//
// Within a boundary, `ctx.memo(key, deps, fn)` draws `fn()` (one element) once, and again only
// when its `deps` change: until then the host is sent `{s: key}`, "as drawn last time", and
// neither side goes through it (a row of a table, while the cursor moves elsewhere).

import htm from "htm";
import { type CompiledModule, type Definition, type Definitions, definitionOf } from "../core/directory.ts";
import {
    applyPatch,
    formatPointer,
    getAt,
    type Patch,
    parsePointer,
    prefixPatch,
} from "../core/json-patch.ts";
import {
    boundaryId,
    DEFAULT_LIMIT,
    TIMER_MAX_PENDING,
    TIMER_MIN_MS,
    type EventData,
    type FromWorker,
    type Overlay,
    type Rendered,
    type VEl,
    type VHandler,
    type VNode,
    type VSame,
} from "../core/protocol.ts";
import { addressOf, instanceId, isScopeNode, refuse, scopeName } from "../core/scopes.ts";
import { INLINE, isRecord, type Json, type JsonObject, type Spec, specOf } from "../core/types.ts";
import { BUILTINS } from "./builtins.ts";

/** A compartment (or, in tests, plain `eval`). */
export interface Scope {
    evaluate(source: string): unknown;
    /** A library module's namespace (docs/libraries.md), `modules` (it and what it imports,
     *  compiled) linked in first. */
    importNow?(url: string, modules: CompiledModule["modules"]): unknown;
}

/** What the worker shares between its instances. */
export interface WorkerEnv {
    post(msg: FromWorker): void;
    /** Whether this worker sent the style sheet with that key already (and,
     *  if not, that it will now). */
    sheetSent(key: string): boolean;
}

interface Def {
    render: (node: unknown, ctx: unknown) => unknown;
    style?: string;
    sheet?: string;
    /** Default params (a `$base` definition's, its base's under them). */
    params?: JsonObject;
    /** The components it specializes (`$base`), nearest first. */
    bases?: string[];
}

type Handler = { fn: (event: EventData) => void; prevent?: boolean | string[]; except?: string[]; stop?: boolean; rects?: boolean };

interface Child {
    address: string;
    tokens: string[];
    node: Json;
    override?: Json;
    /** How many nodes its subtree may have (its own, and its children's). */
    limit: number;
}

/** A memoized subtree (`ctx.memo`), as drawn: enough to say "the same" again. */
interface MemoEntry {
    deps: unknown[];
    /** Nodes it holds (its own; child boundaries count for themselves). */
    own: number;
    /** The handlers in it, and the child boundaries drawn in it (all, nested memos' too). */
    handlers: [string, Handler][];
    kids: MemoRef[];
    /** The memos directly in it. */
    inner: Map<string, MemoEntry>;
}

/** A boundary drawn in a memo (a nested scope's root, if no `kid`): where it is from the memo's
 *  boundary, and its address then (if that changed, the placeholder drawn would be wrong). */
interface MemoRef {
    rel: string[];
    address: string;
    kid?: Child;
}

/** What a memo being drawn gathers. */
type Frame = Omit<MemoEntry, "deps" | "own">;

interface Memo {
    /** Its ephemeral state (`ctx.state`) when drawn. */
    state: unknown;
    node: Json;
    spec: string;
    local: Json | undefined;
    gen: number;
    ended: boolean;
    out: string;
    /** Its handlers, by id (`<render>.<n>`); and those of its last few renders, for events
     *  on what was drawn before (an event can be on its way while the boundary draws again). */
    handlers: Map<string, Handler>;
    older: Map<string, Handler>[];
    kids: Child[];
    limit: number;
    /** Nodes it drew itself (its children's are theirs). */
    own: number;
    /** What it was drawn from (a timer's callback gets it as it is now). */
    child: Child;
    /** Its memos (`ctx.memo`), by key, as last drawn. */
    memos: Map<string, MemoEntry>;
}

/** What a render of one boundary carries along. */
interface Pass {
    id: string;
    child: Child;
    handlers: Map<string, Handler>;
    kids: Child[];
    changed: Rendered[];
    visited: Set<string>;
    sheets: Record<string, string>;
    /** Nodes left in its limit; whether it had to cut. */
    left: number;
    own: number;
    cut: boolean;
    /** This render's number (in its handlers' ids). */
    seq: number;
    /** Memos: of the last render (to reuse), of this one; those being drawn, innermost last. */
    prev: Map<string, MemoEntry>;
    next: Map<string, MemoEntry>;
    frames: Frame[];
}

type Marker = { tokens?: string[]; handle?: object; override?: Json; limit?: number };



// ── Trees, as components make them ──────────────────────────────────────────

/** What `ctx.render` returns: a child to draw there. */
const markers = new WeakMap<object, Marker>();
/** Handler descriptors, made by `ctx.on`. */
const descriptors = new WeakMap<object, Handler>();
/** Memos, made by `ctx.memo`. */
const memoMarks = new WeakMap<object, { key: string; deps: unknown[]; fn: () => unknown }>();

export const Fragment = "";

interface El {
    tag: string;
    props: Record<string, unknown> | null;
    children: unknown[];
}

const elData = new WeakMap<object, El>();

export function h(tag: string, props: Record<string, unknown> | null, ...children: unknown[]): unknown {
    if (tag === Fragment) {
        return Object.freeze(children);
    }
    const el = Object.freeze({});
    elData.set(el, { tag: String(tag), props, children });
    return el;
}

export const html = htm.bind(h as never) as (strings: TemplateStringsArray, ...values: unknown[]) => unknown;

/** A style sheet's key: by content (the same sheet anywhere is one sheet). */
function sheetKey(css: string): string {
    let x = 5381;
    for (let i = 0; i < css.length; i++) {
        x = ((x * 33) ^ css.charCodeAt(i)) >>> 0;
    }
    return `s${x.toString(36)}${css.length.toString(36)}`;
}

/** Plain JSON from what a component gives (patches, messages, locals). */
function plain(value: unknown, what: string): Json {
    if (value === undefined) {
        return null;
    }
    return JSON.parse(
        JSON.stringify(value, (_k, v) => {
            if (typeof v === "function" || (typeof v === "object" && v !== null && handleOf.has(v))) {
                throw new Error(`${what}: only plain data (not functions, nor handles)`);
            }
            return v;
        }),
    );
}

/** Handle -> the stub it stands for (internal). */
const handleOf = new WeakMap<object, object>();

export class Instance {
    readonly id: string;
    readonly key: string[];
    readonly scopes: string[];
    private env: WorkerEnv;
    private scope: Scope;
    private state: Json;
    private overlay: Overlay;
    private ended: boolean;
    /** Definitions' sources, and those evaluated (lazily: a definition is evaluated on its first use). */
    private sources = new Map<string, Definition>();
    private defs = new Map<string, Def>();
    /** `$base` definitions being evaluated (a cycle is an error). */
    private deriving = new Set<string>();
    private gen = 0;
    private memo = new Map<string, Memo>();
    /** internal node -> what components see of it */
    private exposed = new WeakMap<object, unknown>();
    private nextCommit = 1;
    /** Renders so far (handler ids carry theirs: an id never means another handler). */
    private renders = 0;
    private flushQueued = false;
    private rendering = false;
    private dirty = true;
    private limit: number;
    /** A render sent, not drawn yet: renders wait (see `drawn`). */
    private awaiting = false;
    /** Timers pending (`ctx.after`), by id: what to run, and whose they are. */
    private timers = new Map<number, { fn: (node: unknown, ctx: unknown) => void; boundary: string }>();
    /** Each boundary's ephemeral state (`ctx.state`): here only, never committed. */
    private ephemeral = new Map<string, unknown>();
    /** Handler ids its previous worker drew, by boundary (it moved here): an event on what that
     *  worker drew reaches the handler at the same place in what this one drew. */
    private aliases = new Map<string, string[]>();
    /** Boundaries whose ephemeral state changed since the host was last told (for the overlay);
     *  those drawn at least once here (`ctx.first`). */
    private keptDirty = new Set<string>();
    /** What the host was last told of each (JSON; absent: nothing kept). */
    private keptSent = new Map<string, string>();
    private drawnHere = new Set<string>();
    /** The handlers of each aliased boundary's first render here (what the aliases map to). */
    private firstDrawn = new Map<string, Map<string, Handler>>();
    /** Commits made while rendering: made once the render is done. */
    private deferred: { child: Child; change: { patch?: unknown; message?: unknown; local?: unknown } }[] = [];
    private nextTimer = 1;

    constructor(opts: {
        id: string;
        key: string[];
        scopes: string[];
        defs: Definitions;
        state: Json;
        overlay: Overlay;
        ended: boolean;
        scope: Scope;
        env: WorkerEnv;
        limit?: number;
        ephemeral?: [string, unknown][];
        handlers?: [string, string[]][];
    }) {
        this.limit = opts.limit ?? DEFAULT_LIMIT;
        this.id = opts.id;
        this.key = opts.key;
        this.scopes = opts.scopes;
        this.env = opts.env;
        this.scope = opts.scope;
        this.state = opts.state;
        this.overlay = opts.overlay;
        this.ended = opts.ended;
        this.ephemeral = new Map(opts.ephemeral ?? []);
        // (What the overlay kept of its boundaries' ephemeral states: a window reattaching.)
        for (const [address, entry] of Object.entries(opts.overlay)) {
            const bid = boundaryId(opts.id, address);
            if (entry?.state !== undefined && !this.ephemeral.has(bid)) {
                this.ephemeral.set(bid, entry.state);
                this.keptSent.set(bid, JSON.stringify(entry.state));
            }
        }
        this.aliases = new Map(opts.handlers ?? []);
        this.load(opts.defs);
    }

    /** Its boundaries' handler ids, in render order (for the worker it moves to). */
    exportHandlers(): [string, string[]][] {
        return [...this.memo].map(([id, m]) => [id, [...m.handlers.keys()]]);
    }

    /** Its boundaries' ephemeral state, what of it can be sent to another worker (structured
     *  clones: functions, and what holds them, stay behind). */
    exportEphemeral(): [string, unknown][] {
        const out: [string, unknown][] = [];
        for (const [id, value] of this.ephemeral) {
            // (A clone of a class instance would be a plain object, without its methods: only
            // plain data goes; the rest starts afresh.)
            if (!plainData(value, new Set())) {
                continue;
            }
            try {
                out.push([id, structuredClone(value)]);
            } catch {
                // (not cloneable: that boundary starts afresh)
            }
        }
        return out;
    }

    // ── What the host says ──────────────────────────────────────────────────

    load(defs: Definitions): void {
        this.defs.clear();
        this.sources = new Map(Object.entries({ ...BUILTINS, ...defs }).map(([k, d]) => [k, typeof d === "string" ? { render: d } : d]));
        this.gen++;
        this.dirty = true;
    }

    /** A component by name (evaluated the first time); unknown: `buche:json`. */
    private def(name: string): Def {
        const known = this.defs.get(name);
        if (known) {
            return known;
        }
        const source = this.sources.get(name);
        if (source === undefined) {
            return name === "buche:json" ? { render: () => null } : this.def("buche:json");
        }
        const def = this.define(name, source);
        this.defs.set(name, def);
        return def;
    }

    /** A node's component: by name, or its definition, inline (evaluated each time: a shortcut,
     *  for one-off views; nothing is kept). */
    private defFor(spec: Spec): Def {
        if (!spec.inline) return this.def(spec.name);
        let d: Definition;
        try {
            d = definitionOf(spec.inline);
        } catch (err) {
            const message = `an inline component: ${errorText(err)}`;
            return {
                render: () => {
                    throw new Error(message);
                },
            };
        }
        return this.define(INLINE, d);
    }

    setState(state: Json): void {
        this.state = state;
        this.dirty = true;
    }

    patch(patch: Patch): void {
        try {
            this.state = applyPatch(this.state, patch);
        } catch (err) {
            this.env.post({ type: "error", inst: this.id, error: `patch: ${String(err)}` });
        }
        this.dirty = true;
    }

    setEnded(ended: boolean): void {
        this.ended = ended;
        this.dirty = true;
    }

    setLimit(limit: number): void {
        this.limit = limit;
        this.dirty = true;
    }

    /** (Tests.) A boundary's current handler ids, in render order. */
    handlersOf(boundary: string): string[] {
        return [...(this.memo.get(boundary)?.handlers.keys() ?? [])];
    }

    /** A native component's commit, for its boundary's node. */
    native(boundary: string, change: { patch?: unknown; message?: unknown; local?: unknown }): void {
        const m = this.memo.get(boundary);
        if (!m) {
            return;
        }
        try {
            this.commit(m.child, change);
        } catch (err) {
            this.env.post({ type: "error", inst: this.id, error: `native: ${errorText(err)}` });
        }
    }

    /** A timer is due: run it (as a handler is run). */
    timer(id: number): void {
        const t = this.timers.get(id);
        if (!t) {
            return; // (cancelled since)
        }
        this.timers.delete(id);
        const m = this.memo.get(t.boundary);
        if (!m) {
            return;
        }
        // (Called as the component is: with its node and ctx as they are now,
        // not as they were when the timer was set.)
        const spec = specOf(m.child.node, m.child.override);
        try {
            const { params } = this.paramsFor(this.defFor(spec), spec);
            t.fn(this.expose(m.child.node, m.child.address === ""), this.ctxFor(m.child, { name: spec.name, params }, this.overlay[m.child.address]?.local));
        } catch (err) {
            this.env.post({ type: "error", inst: this.id, error: `timer: ${errorText(err)}` });
        }
    }

    /** The host drew the last render: render again if anything changed meanwhile. */
    drawn(): void {
        this.awaiting = false;
    }

    event(boundary: string, handler: string, event: EventData): void {
        const m = this.memo.get(boundary);
        let fn = (m?.handlers.get(handler) ?? m?.older.find((h) => h.has(handler))?.get(handler))?.fn;
        const alias = this.aliases.get(boundary)?.indexOf(handler) ?? -1;
        if (!fn && m && alias >= 0) {
            fn = [...(this.firstDrawn.get(boundary)?.values() ?? [])][alias]?.fn;
        }
        if (!fn) {
            return; // (drawn again since: that handler is gone)
        }
        try {
            fn(Object.freeze({ ...event }));
        } catch (err) {
            this.env.post({ type: "error", inst: this.id, error: `handler: ${errorText(err)}` });
        }
    }

    /** Render what changed, and tell the host. */
    flush(): void {
        // (One render at a time: the next, the latest, once the host has drawn this one.)
        if (!this.dirty || this.awaiting) {
            return;
        }
        this.dirty = false;
        const changed: Rendered[] = [];
        const visited = new Set<string>();
        const sheets: Record<string, string> = {};
        this.rendering = true;
        try {
            this.boundary({ address: "", tokens: [], node: this.state, limit: this.limit }, changed, visited, sheets);
        } finally {
            this.rendering = false;
        }
        const gone = [...this.memo.keys()].filter((id) => !visited.has(id));
        for (const id of gone) {
            this.memo.delete(id);
            if (this.ephemeral.delete(id)) this.keptDirty.add(id);
            this.drawnHere.delete(id);
        }
        this.tellKept();
        // (A boundary's timers go with it.)
        if (gone.length && this.timers.size) {
            const goneSet = new Set(gone);
            for (const [tid, t] of this.timers) {
                if (goneSet.has(t.boundary)) {
                    this.timers.delete(tid);
                    this.env.post({ type: "cancel", inst: this.id, id: tid });
                }
            }
        }
        // (Commits a render made: now, as if from a handler; they draw again, next time.)
        for (const { child, change } of this.deferred.splice(0)) {
            try {
                this.commit(child, change);
            } catch (err) {
                this.env.post({ type: "error", inst: this.id, error: `commit: ${errorText(err)}` });
            }
        }
        if (changed.length || gone.length) {
            this.awaiting = true;
            this.env.post({
                type: "render",
                inst: this.id,
                boundaries: changed,
                gone,
                ...(Object.keys(sheets).length ? { sheets } : {}),
            });
        }
    }

    /** Tell the host the ephemeral states that changed, what of them is plain data (and not too
     *  big): it keeps them in the overlay. */
    private tellKept(): void {
        if (!this.keptDirty.size) return;
        const states: Record<string, Json | null> = {};
        for (const bid of this.keptDirty) {
            const address = bid.slice(this.id.length + 1);
            const value = this.ephemeral.get(bid);
            let kept: Json | null = null;
            if (value !== undefined && plainData(value, new Set())) {
                try {
                    const text = JSON.stringify(value);
                    if (text !== undefined && text.length <= KEPT_MAX) kept = JSON.parse(text);
                } catch {
                    // (not JSON: not kept)
                }
            }
            const text = kept === null ? undefined : JSON.stringify(kept);
            if (text === this.keptSent.get(bid)) continue;
            if (text === undefined) this.keptSent.delete(bid);
            else this.keptSent.set(bid, text);
            states[address] = kept;
        }
        this.keptDirty.clear();
        if (Object.keys(states).length) this.env.post({ type: "kept", inst: this.id, states });
    }

    // ── Components ──────────────────────────────────────────────────────────

    private define(name: string, d: Definition): Def {
        try {
            if (d.base !== undefined) return this.derive(name, d.base, d);
            let render: unknown;
            if (d.render !== undefined) {
                render = this.scope.evaluate(`(${d.render})`);
            } else if (d.module !== undefined) {
                if (!this.scope.importNow) throw new Error("modules aren't supported here");
                const ns = this.scope.importNow(d.module.url, d.module.modules) as Record<string, unknown>;
                render = ns[d.module.export];
                if (render === undefined) throw new Error(`${d.module.url} has no export ${JSON.stringify(d.module.export)}`);
            } else {
                throw new Error("it says neither `render`, `base` nor `module`");
            }
            if (typeof render !== "function") throw new Error("its render is not a function");
            return {
                render: render as Def["render"],
                ...(d.style ? { style: d.style, sheet: sheetKey(d.style) } : {}),
                ...(d.params && Object.keys(d.params).length ? { params: d.params } : {}),
            };
        } catch (err) {
            const message = `component ${name} does not load: ${errorText(err)}`;
            return {
                render: () => {
                    throw new Error(message);
                },
            };
        }
    }

    /** A component specialized: its base's render, its params over the base's, its style sheet
     *  after the base's. */
    private derive(name: string, baseName: string, d: Definition): Def {
        if (this.deriving.has(name)) throw new Error(`base: a cycle (${[...this.deriving, name].join(" -> ")})`);
        if (!this.sources.has(baseName)) throw new Error(`base: no component ${JSON.stringify(baseName)}`);
        this.deriving.add(name);
        let base: Def;
        try {
            base = this.def(baseName);
        } finally {
            this.deriving.delete(name);
        }
        const style = [base.style, d.style].filter((x) => x).join("\n") || undefined;
        return {
            render: base.render,
            ...(style ? { style, sheet: style === base.style ? base.sheet : sheetKey(style) } : {}),
            params: { ...base.params, ...d.params },
            bases: [baseName, ...(base.bases ?? [])],
        };
    }

    /** A node's params (its definition's defaults, then its `$component`'s), and its style
     *  sheet (`$component`'s `style`: after its component's). */
    private paramsFor(def: Def, spec: Spec): { params: JsonObject; css?: string } {
        const { style, ...params } = spec.params;
        return { params: { ...def.params, ...params }, ...(typeof style === "string" && style ? { css: style } : {}) };
    }

    /** What a component sees of a node: frozen, nested scopes as handles. */
    private expose(node: Json, isRoot = false): unknown {
        if (node === null || typeof node !== "object") {
            return node;
        }
        const known = this.exposed.get(node);
        if (known !== undefined && !isRoot) {
            return known;
        }
        if (!isRoot && isScopeNode(node)) {
            const handle = Object.freeze({});
            handleOf.set(handle, node);
            this.exposed.set(node, handle);
            return handle;
        }
        const out = Array.isArray(node)
            ? Object.freeze(node.map((c) => this.expose(c)))
            : Object.freeze(Object.fromEntries(Object.entries(node).map(([k, c]) => [k, this.expose(c)])));
        if (!isRoot) {
            this.exposed.set(node, out);
        }
        return out;
    }

    /** Render a boundary if it must; its id, and how many nodes its subtree has. */
    private boundary(child: Child, changed: Rendered[], visited: Set<string>, sheets: Record<string, string>): { id: string; size: number } {
        const id = boundaryId(this.id, child.address);
        visited.add(id);
        const spec = specOf(child.node, child.override);
        const specKey = JSON.stringify(spec);
        const local = this.overlay[child.address]?.local;
        const old = this.memo.get(id);
        if (
            old &&
            old.state === this.ephemeral.get(id) &&
            old.node === child.node &&
            old.spec === specKey &&
            old.local === local &&
            old.gen === this.gen &&
            old.ended === this.ended &&
            old.limit === child.limit
        ) {
            // (Its output stands; what it holds may not: an overlay entry.)
            let size = old.own;
            for (const kid of old.kids) {
                size += this.boundary(kid, changed, visited, sheets).size;
            }
            return { id, size };
        }
        const def = this.defFor(spec);
        const { params, css: nodeCss } = this.paramsFor(def, spec);
        const r: Pass = {
            id, child, handlers: new Map(), kids: [], changed, visited, sheets, left: child.limit, own: 0, cut: false, seq: ++this.renders,
            prev: old && old.gen === this.gen && old.limit === child.limit ? old.memos : new Map(), next: new Map(), frames: [],
        };
        const ctx = this.ctxFor(child, { name: spec.name, params }, local);
        let tree: VNode[];
        try {
            const result = def.render(this.expose(child.node, child.address === ""), ctx);
            tree = this.toNodes(result, r);
        } catch (err) {
            this.env.post({ type: "error", inst: this.id, component: spec.name, path: formatPointer(child.tokens), error: errorText(err) });
            tree = [{ t: "div", p: { class: "buche-error" }, c: [`${spec.name} at ${formatPointer(child.tokens) || "/"}: ${errorText(err)}`] }];
            r.next.clear();
        }
        if (r.cut) {
            tree.push({ t: "div", p: { class: "buche-truncated" }, c: [`… cut here: more than ${child.limit} nodes`] });
            this.env.post({ type: "truncated", inst: this.id, boundary: id, limit: child.limit });
        }
        // (Its sheet: its component's, then its node's.)
        const css = [def.style, nodeCss].filter((x) => x).join("\n") || undefined;
        const sheet = css === def.style ? def.sheet : sheetKey(css!);
        const out = `${sheet ?? ""}|${JSON.stringify(tree)}`;
        if (!old || old.out !== out || old.gen !== this.gen) {
            if (sheet && !this.env.sheetSent(sheet)) {
                sheets[sheet] = css!;
            }
            changed.push({ id, comp: spec.name, ...(def.bases ? { bases: def.bases } : {}), ...(sheet ? { sheet } : {}), tree });
        }
        if (!old && this.aliases.has(id)) {
            this.firstDrawn.set(id, r.handlers);
        }
        this.drawnHere.add(id);
        this.memo.set(id, {
            state: this.ephemeral.get(id),
            node: child.node,
            spec: specKey,
            local,
            gen: this.gen,
            ended: this.ended,
            out,
            handlers: r.handlers,
            older: old ? [old.handlers, ...old.older].slice(0, 4) : [],
            kids: r.kids,
            limit: child.limit,
            own: r.own,
            child,
            memos: r.next,
        });
        return { id, size: child.limit - r.left };
    }

    /** Count a node against the limit: false if there is no room left (it's cut). */
    private room(r: Pass): boolean {
        if (r.left <= 0) {
            r.cut = true;
            return false;
        }
        r.left--;
        r.own++;
        return true;
    }

    private toNodes(value: unknown, r: Pass): VNode[] {
        if (value === null || value === undefined || typeof value === "boolean") {
            return [];
        }
        if (typeof value === "string" || typeof value === "number" || typeof value === "bigint") {
            return this.room(r) ? [String(value)] : [];
        }
        if (Array.isArray(value)) {
            const out: VNode[] = [];
            for (const v of value) {
                if (r.cut) {
                    break;
                }
                out.push(...this.toNodes(v, r));
            }
            return out;
        }
        if (typeof value !== "object") {
            return [];
        }
        const memo = memoMarks.get(value);
        if (memo) {
            return this.memoNodes(memo, r);
        }
        const marker = markers.get(value) ?? (handleOf.has(value) ? { handle: value } : undefined);
        if (marker) {
            const drawn = this.drawChild(marker, r);
            return drawn ? [drawn] : [];
        }
        const el = elData.get(value);
        if (!el) {
            return this.room(r) ? [JSON.stringify(value)] : [];
        }
        if (!this.room(r)) {
            return [];
        }
        const out: VEl = { t: el.tag };
        const props: Record<string, Json> = {};
        const on: Record<string, VHandler> = {};
        for (const [k, v] of Object.entries(el.props ?? {})) {
            if (k === "key") {
                if (typeof v === "string" || typeof v === "number") {
                    out.k = v;
                }
            } else if (/^on[A-Za-z]/.test(k) && (typeof v === "function" || (isObject(v) && descriptors.has(v)))) {
                const handler = typeof v === "function" ? { fn: v as Handler["fn"] } : descriptors.get(v as object)!;
                const hid = `${r.seq}.${r.handlers.size}`;
                r.handlers.set(hid, handler);
                for (const f of r.frames) {
                    f.handlers.push([hid, handler]);
                }
                on[k.slice(2).toLowerCase()] = {
                    id: hid,
                    ...(handler.prevent ? { prevent: handler.prevent } : {}),
                    ...(handler.except ? { except: handler.except } : {}),
                    ...(handler.stop ? { stop: true } : {}),
                    ...(handler.rects ? { rects: true } : {}),
                };
            } else if (v === null || typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
                props[k] = v;
            } else if (v !== undefined && typeof v !== "function") {
                props[k] = plain(v, `prop ${k}`);
            }
        }
        if (Object.keys(props).length) {
            out.p = props;
        }
        if (Object.keys(on).length) {
            out.on = on;
        }
        const c = this.toNodes(el.children, r);
        if (c.length) {
            out.c = c;
        }
        return [out];
    }

    /** A memo: `{s: key}` if its deps are those it was last drawn with, else drawn (and
     *  tagged with its key, if it's one element). */
    private memoNodes(mk: { key: string; deps: unknown[]; fn: () => unknown }, r: Pass): VNode[] {
        const { key } = mk;
        const outer = r.frames[r.frames.length - 1];
        const old = r.next.has(key) ? undefined : r.prev.get(key);
        const kids = old && sameDeps(old.deps, mk.deps) && r.left >= old.own ? this.memoKids(old, r.child) : null;
        if (old && kids) {
            r.left -= old.own;
            r.own += old.own;
            for (const [hid, h] of old.handlers) {
                r.handlers.set(hid, h);
            }
            for (const f of r.frames) {
                f.handlers.push(...old.handlers);
                f.kids.push(...kids);
            }
            // (What it holds may have changed: its child boundaries are drawn as ever.)
            for (const { kid } of kids) {
                if (kid) {
                    r.kids.push(kid);
                    r.left -= this.boundary(kid, r.changed, r.visited, r.sheets).size;
                }
            }
            const entry: MemoEntry = { ...old, kids };
            const keep = (k: string, e: MemoEntry) => {
                r.next.set(k, e);
                for (const [ik, ie] of e.inner) {
                    keep(ik, ie);
                }
            };
            keep(key, entry);
            outer?.inner.set(key, entry);
            return [{ s: key } satisfies VSame];
        }
        const frame: Frame = { handlers: [], kids: [], inner: new Map() };
        const own0 = r.own;
        r.frames.push(frame);
        let nodes: VNode[];
        try {
            nodes = this.toNodes(mk.fn(), r);
        } finally {
            r.frames.pop();
        }
        const one = nodes.length === 1 ? nodes[0] : null;
        if (one && typeof one === "object" && "t" in one && !r.cut && !r.next.has(key)) {
            one.m = key;
            const entry: MemoEntry = { deps: mk.deps, own: r.own - own0, handlers: frame.handlers, kids: frame.kids, inner: frame.inner };
            r.next.set(key, entry);
            outer?.inner.set(key, entry);
        } else {
            for (const [ik, ie] of frame.inner) {
                outer?.inner.set(ik, ie);
            }
        }
        return nodes;
    }

    /** A memo's boundaries, from the node as it is now; null if one is no longer where it was. */
    private memoKids(entry: MemoEntry, base: Child): MemoRef[] | null {
        const out: MemoRef[] = [];
        for (const ref of entry.kids) {
            const node = ref.rel.length === 0 ? base.node : getAt(base.node, ref.rel);
            const tokens = [...base.tokens, ...ref.rel];
            const address = ref.rel.length === 0 ? `${addressOf(this.state, tokens)}/@as` : addressOf(this.state, tokens);
            if (node === undefined || address !== ref.address || isScopeNode(node) !== !ref.kid) {
                return null;
            }
            out.push(ref.kid ? { ...ref, kid: { ...ref.kid, tokens, node } } : ref);
        }
        return out;
    }

    /** A child, drawn: a boundary of this instance, or a nested instance's root. */
    private drawChild(marker: Marker, r: Pass): VNode {
        const base = r.child;
        const rel = marker.handle ? this.find(base.node, handleOf.get(marker.handle)!) : marker.tokens!;
        if (!rel) {
            return null;
        }
        const node = rel.length === 0 ? base.node : (getAt(base.node, rel) ?? null);
        const tokens = [...base.tokens, ...rel];
        const address = addressOf(this.state, tokens);
        if (rel.length > 0 && isScopeNode(node)) {
            // (Its size is its own instance's: the limit goes to the host, which tells it.)
            const nested = instanceId([...this.key, address]);
            const relToBoundary = tokens.slice(r.child.tokens.length);
            for (const f of r.frames) {
                f.kids.push({ rel: relToBoundary, address });
            }
            return { b: boundaryId(nested, ""), ...(marker.limit !== undefined ? { n: marker.limit } : {}) };
        }
        if (r.left <= 0) {
            r.cut = true;
            return null;
        }
        if (rel.length === 0 && marker.override === undefined) {
            throw new Error("ctx.render() of the node itself: give a path, or another component");
        }
        // (The node itself with another component: a boundary of its own.)
        const childAddress = rel.length === 0 ? `${address}/@as` : address;
        // (Its limit: the one given, or ours. Not what we have left: then a
        // sibling growing would draw all the ones after it again.)
        const kid: Child = {
            address: childAddress,
            tokens,
            node,
            limit: Math.min(marker.limit ?? r.child.limit, r.child.limit),
            ...(marker.override !== undefined ? { override: marker.override } : {}),
        };
        r.kids.push(kid);
        for (const f of r.frames) {
            f.kids.push({ rel: tokens.slice(r.child.tokens.length), address: childAddress, kid });
        }
        const { id, size } = this.boundary(kid, r.changed, r.visited, r.sheets);
        r.left -= size;
        return { b: id };
    }

    /** Where `target` (a stub) is under `node`, as tokens. */
    private find(node: Json, target: object): string[] | null {
        if (node === target) {
            return [];
        }
        if (node === null || typeof node !== "object") {
            return null;
        }
        const entries: [string, Json][] = Array.isArray(node) ? node.map((v, i) => [String(i), v]) : Object.entries(node);
        for (const [k, v] of entries) {
            const found = this.find(v, target);
            if (found) {
                return [k, ...found];
            }
        }
        return null;
    }

    private ctxFor(child: Child, spec: Spec, local: Json | undefined): unknown {
        /** `render`'s arguments: a path (or a handle), then options: `{component, limit}`. */
        const markerOf = (args: unknown[]): Marker => {
            const last = args[args.length - 1];
            const options: Partial<Marker> = {};
            if (isObject(last) && !handleOf.has(last) && !Array.isArray(last)) {
                args = args.slice(0, -1);
                const o = last as { component?: unknown; limit?: unknown };
                if (o.component !== undefined) {
                    options.override = plain(o.component, "render's component");
                }
                if (typeof o.limit === "number" && o.limit >= 0) {
                    options.limit = Math.floor(o.limit);
                }
            }
            if (args.length === 1 && isObject(args[0]) && handleOf.has(args[0] as object)) {
                return { handle: args[0] as object, ...options };
            }
            const tokens = args.flatMap((a) =>
                Array.isArray(a) ? a.map(String) : typeof a === "string" && a.startsWith("/") ? parsePointer(a) : [String(a)],
            );
            return { tokens, ...options };
        };
        const self = this;
        const commit = (change: { patch?: unknown; message?: unknown; local?: unknown }) => {
            self.commit(child, change);
        };
        // (Frozen, its methods too: made for this render, shared with nothing,
        // but nothing to hang things on either.)
        return freezeAll({
            h,
            html,
            Fragment,
            path: formatPointer(child.tokens),
            address: child.address,
            scope: scopeName(this.scopes),
            params: this.expose(spec.params as Json),
            local: this.expose(local ?? null),
            ended: this.ended,
            /** This boundary's id: unique on the page, stable while it's drawn. */
            boundary: boundaryId(this.id, child.address),
            /** Its ephemeral state: kept here (in the worker) while it's drawn, never committed.
             *  Any value (a class instance too); what of it is plain data is kept with the overlay
             *  too (a window reattaching to a session gets it back). */
            state: this.ephemeral.get(boundaryId(this.id, child.address)),
            /** Whether this is the boundary's first render here (its state, if any, came back
             *  from the overlay, or from another worker). */
            first: !this.drawnHere.has(boundaryId(this.id, child.address)),
            /** Set it: the boundary is drawn again (while rendering: kept, no redraw). */
            setState(value: unknown) {
                const bid = boundaryId(self.id, child.address);
                self.ephemeral.set(bid, value);
                self.keptDirty.add(bid);
                if (!self.rendering) {
                    self.dirty = true;
                    self.later();
                }
            },
            /** Whether a value is a handle (a nested scope: drawable, unreadable). */
            isHandle(value: unknown) {
                return isObject(value) && handleOf.has(value);
            },
            /** Run `fn(node, ctx)` in about `ms` (at least 50, and a bit more,
             *  at random), with the node and ctx as they are then; as a handler,
             *  so it may commit. Returns a function to cancel it. Cancelled too
             *  if this node is no longer drawn. */
            after(ms: unknown, fn: unknown) {
                if (typeof fn !== "function") {
                    throw new Error("ctx.after: a delay, then a function");
                }
                if (self.timers.size >= TIMER_MAX_PENDING) {
                    throw new Error(`ctx.after: more than ${TIMER_MAX_PENDING} timers pending`);
                }
                const id = self.nextTimer++;
                const delay = Math.max(TIMER_MIN_MS, Number(ms) || 0);
                self.timers.set(id, { fn: fn as (node: unknown, ctx: unknown) => void, boundary: boundaryId(self.id, child.address) });
                self.env.post({ type: "after", inst: self.id, id, ms: delay });
                return Object.freeze(() => {
                    if (self.timers.delete(id)) {
                        self.env.post({ type: "cancel", inst: self.id, id });
                    }
                });
            },
            render(...args: unknown[]) {
                const m = Object.freeze({});
                markers.set(m, markerOf(args));
                return m;
            },
            /** `fn()` (one element, best), drawn again only when `deps` (compared one by one,
             *  by identity) differ from last time; until then, neither the worker nor the page
             *  goes through it. `key`: unique in the boundary. What `fn` draws must depend on
             *  `deps` alone (its handlers too: those of the first drawing stay). */
            memo(key: unknown, deps: unknown, fn: unknown) {
                if (typeof fn !== "function") {
                    throw new Error("ctx.memo: a key, deps, then a function");
                }
                const m = Object.freeze({});
                memoMarks.set(m, { key: String(key), deps: Array.isArray(deps) ? [...deps] : [deps], fn: fn as () => unknown });
                return m;
            },
            on(fn: unknown, opts: { prevent?: unknown; except?: unknown; stop?: unknown; rects?: unknown } = {}) {
                if (typeof fn !== "function") {
                    throw new Error("ctx.on: a function");
                }
                const d = Object.freeze({});
                const prevent = opts.prevent === true ? true : Array.isArray(opts.prevent) ? opts.prevent.map(String) : undefined;
                descriptors.set(d, {
                    fn: fn as Handler["fn"],
                    ...(prevent ? { prevent } : {}),
                    ...(Array.isArray(opts.except) ? { except: opts.except.map(String) } : {}),
                    ...(opts.stop ? { stop: true } : {}),
                    ...(opts.rects ? { rects: true } : {}),
                });
                return d;
            },
            commit,
            update(patch: unknown) {
                commit({ patch });
            },
            set(path: unknown, value: unknown) {
                const tokens = Array.isArray(path) ? path.map(String) : typeof path === "string" && path.startsWith("/") ? parsePointer(path) : [String(path)];
                const there = getAt(child.node, tokens) !== undefined;
                commit({ patch: [{ op: there ? "replace" : "add", path: formatPointer(tokens), value }] });
            },
            send(message: unknown) {
                commit({ message });
            },
            /** Put text on the clipboard (honoured shortly after a user event, only). */
            copy(text: unknown) {
                self.env.post({ type: "copy", inst: self.id, text: String(text) });
            },
            setLocal(value: unknown) {
                commit({ local: value });
            },
        });
    }

    private commit(child: Child, change: { patch?: unknown; message?: unknown; local?: unknown }): void {
        if (this.rendering) {
            // (Made once the render is done: a render reads, then commits.)
            this.deferred.push({ child, change });
            return;
        }
        // (Its process is done: nothing reaches it any more. What the instance changes of its own
        // (a sort, a section opened: status-aware contents stay usable) still goes.)
        if (this.ended && change.message !== undefined) {
            const { message: _, ...rest } = change;
            if (rest.patch === undefined && rest.local === undefined) return;
            change = rest;
        }
        const msg: Extract<FromWorker, { type: "commit" }> = { type: "commit", inst: this.id, id: this.nextCommit++ };
        if (change.patch !== undefined) {
            const patch = prefixPatch(formatPointer(child.tokens), plain(change.patch, "patch") as Patch);
            const reason = refuse(this.state, patch);
            if (reason) {
                throw new Error(`commit: ${reason}`);
            }
            this.state = applyPatch(this.state, patch);
            msg.patch = patch;
        }
        if (change.message !== undefined) {
            msg.message = plain(change.message, "message");
        }
        if (change.local !== undefined) {
            const local = plain(change.local, "local");
            this.overlay = { ...this.overlay, [child.address]: { ...this.overlay[child.address], local } };
            msg.local = { [child.address]: { local } };
        }
        this.dirty = true;
        this.env.post(msg);
        this.later();
    }

    /** Changes made outside a job (after an `await`, say): render them soon all the same. */
    private later(): void {
        if (this.flushQueued) {
            return;
        }
        this.flushQueued = true;
        queueMicrotask(() => {
            this.flushQueued = false;
            this.flush();
        });
    }
}

/** Whether a value is plain data (what a structured clone gives back as it was). */
function plainData(v: unknown, seen: Set<object>): boolean {
    if (v === null || typeof v !== "object") {
        return typeof v !== "function" && typeof v !== "symbol";
    }
    if (seen.has(v)) {
        return true;
    }
    seen.add(v);
    const proto = Object.getPrototypeOf(v);
    if (Array.isArray(v)) {
        return v.every((x) => plainData(x, seen));
    }
    if (v instanceof Map) {
        return [...v].every(([k, x]) => plainData(k, seen) && plainData(x, seen));
    }
    if (v instanceof Set) {
        return [...v].every((x) => plainData(x, seen));
    }
    if (v instanceof Date) {
        return true;
    }
    return (proto === Object.prototype || proto === null) && Object.values(v).every((x) => plainData(x, seen));
}

/** The largest ephemeral state kept with the overlay (JSON characters). */
const KEPT_MAX = 64 * 1024;

function sameDeps(a: unknown[], b: unknown[]): boolean {
    return a.length === b.length && a.every((x, i) => Object.is(x, b[i]));
}

function freezeAll<T extends object>(o: T): T {
    for (const v of Object.values(o)) {
        if (typeof v === "function") {
            Object.freeze(v);
        }
    }
    return Object.freeze(o);
}

function isObject(v: unknown): v is Record<string, unknown> {
    return typeof v === "object" && v !== null;
}

function errorText(err: unknown): string {
    return err instanceof Error ? err.message : String(err);
}

export type { JsonObject };
export { isRecord };
