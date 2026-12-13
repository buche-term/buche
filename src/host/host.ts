// The host: the page's main thread, the trusted part that sees everything.
// It keeps the full state, the directory and every instance's overlay; cuts
// the state into instances (core/scopes.ts) and has workers render them
// (pool.ts); draws what they render (dom.ts) and sends events back to them;
// checks and applies what they commit; routes changes from the process to the
// instances they concern; and tells the process what happens, as events.
//
// The page drives it (src/page: the session, speaking to the shell), and hears
// what happens (`toProcess`).

import { type Directory, normalizeScope, visible } from "../core/directory.ts";
import { applyPatch, formatPointer, type Patch, prefixPatch } from "../core/json-patch.ts";
import { boundaryId, COPY_WINDOW_MS, DEFAULT_LIMIT, type FromWorker, type Overlay, type OverlayEntry, type Rendered } from "../core/protocol.ts";
import { type Instance, instanceId, refuse, route, scopeName, split } from "../core/scopes.ts";
import type { Json } from "../core/types.ts";
import { NATIVES } from "../natives/index.ts";
import { Dom, type FrameSource, type NativeFactory } from "./dom.ts";
import type { ActionBinding } from "./gestures.ts";
import { type Handoff, Pool, type PoolOptions, type PoolStats } from "./pool.ts";

/** What the host tells the process. */
export type Event =
    | {
          event: "commit";
          instance: string;
          scope: string;
          id: number;
          /** Relative to the instance's root. */
          patch?: Patch;
          message?: Json;
          local?: Overlay;
      }
    | { event: "overlay"; instance: string; overlay: Overlay }
    | { event: "refused"; instance: string; reason: string; patch?: Patch }
    | { event: "error"; instance: string; component?: string; path?: string; error: string }
    | { event: "ready"; instance: string; scope: string }
    | { event: "truncated"; instance: string; boundary: string; limit: number }
    | { event: "stopped"; instance: string; reason: string };

export interface Snapshot {
    state: Json;
    /** By instance id (the instance key joined with "|"; "" for the root). */
    overlay: Record<string, Overlay>;
}

export interface HostOptions {
    container: HTMLElement;
    toProcess: (e: Event) => void;
    pool: Omit<PoolOptions, "message" | "restart" | "stopped">;
    /** Native components (trusted, on the page), by kind. */
    natives?: Record<string, NativeFactory>;
    /** A scope's root (its libraries are served there: docs/libraries.md), for what refers to
     *  their files (`<img src="/<id>/x.png">`); none: not served. */
    libRoot?: (scopes: string[]) => Promise<string | null>;
}

export function createHost(opts: HostOptions) {
    const { toProcess } = opts;
    let full: Json = null;
    let directory: Directory = {};
    /** Frame components' documents: scope -> name -> html (their definitions in `directory`
     *  draw them, as `buche-native` frames: natives/frame.ts). */
    let frames: Record<string, Record<string, FrameSource>> = {};
    /** Scopes' roots, as known (see `libRoot`). */
    const roots = new Map<string, string | null | Promise<string | null>>();
    let overlays: Record<string, Overlay> = {};
    let instances: Instance[] = [];
    let ended = false;
    /** Instances that rendered once since their (re)start: "ready" was said. */
    const ready = new Set<string>();
    /** Size limits given to nested instances by their parents (`n` on their placeholder). */
    const limits = new Map<string, number>();
    /** Timers instances asked for (`ctx.after`), by instance, then id. */
    const timers = new Map<string, Map<number, ReturnType<typeof setTimeout>>>();

    /** A timer, a little late at random (up to a tenth, plus up to 16 ms): a
     *  timer is a clock, and a precise one would be a better one. */
    function after(inst: string, id: number, ms: number): void {
        const delay = ms * (1 + 0.1 * Math.random()) + 16 * Math.random();
        let mine = timers.get(inst);
        if (!mine) {
            mine = new Map();
            timers.set(inst, mine);
        }
        mine.set(
            id,
            setTimeout(() => {
                mine.delete(id);
                pool.send(inst, { type: "timer", inst, id });
            }, delay),
        );
    }

    function cancelTimers(inst: string, id?: number): void {
        const mine = timers.get(inst);
        if (!mine) {
            return;
        }
        for (const [tid, handle] of mine) {
            if (id === undefined || tid === id) {
                clearTimeout(handle);
                mine.delete(tid);
            }
        }
    }

    /** When the user last did something in each instance (for `copy`). */
    const lastUser = new Map<string, number>();
    const byId = (id: string) => instances.find((i) => instanceId(i.key) === id);

    const dom = new Dom(opts.container, {
        event(inst, boundary, handler, data) {
            if (data.type !== "resize") {
                lastUser.set(inst, performance.now());
            }
            pool.send(inst, { type: "event", inst, boundary, handler, event: data });
        },
        keep(inst, address, entry: OverlayEntry) {
            overlays[inst] = { ...overlays[inst], [address]: entry };
            toProcess({ event: "overlay", instance: inst, overlay: { [address]: entry } });
        },
        overlayOf: (inst) => overlays[inst] ?? {},
        nativeCommit(inst, boundary, change) {
            pool.send(inst, { type: "native", inst, boundary, change });
        },
        frameSource(inst, name) {
            const i = byId(inst);
            return i ? frames[scopeName(i.scopes)]?.[name] : undefined;
        },
        libUrl(inst, path) {
            const i = byId(inst);
            if (!i || !opts.libRoot) return null;
            const key = i.scopes.join("/");
            const known = roots.get(key);
            if (typeof known === "string") return known + path;
            if (known === null) return null;
            const pending = known ?? opts.libRoot(i.scopes).then((r) => (roots.set(key, r), r), () => (roots.set(key, null), null));
            if (!known) roots.set(key, pending);
            return pending.then((r) => (r ? r + path : null));
        },
        nestedLimit(rootBoundary, limit) {
            // (A root boundary's id is its instance's, then "#".)
            const id = rootBoundary.slice(0, -1);
            if (limits.get(id) !== limit) {
                limits.set(id, limit);
                if (byId(id)) {
                    pool.send(id, { type: "limit", inst: id, limit });
                }
            }
        },
    }, { ...NATIVES, ...opts.natives });

    // ── Drawing, in slices ──────────────────────────────────────────────────
    //
    // What workers render is queued, by instance, and drawn a slice at a time
    // (a frame's worth, then the page breathes): a boundary's newer output
    // replaces an older one not drawn yet. Once all of an instance's output
    // is drawn, it is told ("drawn"): until then it renders nothing more.

    interface Pending {
        boundaries: Map<string, Rendered>;
        gone: Set<string>;
        sheets: Record<string, string>;
        ms: number;
    }
    const pending = new Map<string, Pending>();
    const SLICE_MS = 8;
    let scheduled = false;
    const channel = new MessageChannel();
    channel.port1.onmessage = () => drain();

    function queue(msg: Extract<FromWorker, { type: "render" }>): void {
        let p = pending.get(msg.inst);
        if (!p) {
            p = { boundaries: new Map(), gone: new Set(), sheets: {}, ms: 0 };
            pending.set(msg.inst, p);
        }
        for (const b of msg.boundaries) {
            p.boundaries.set(b.id, b);
            p.gone.delete(b.id);
        }
        for (const id of msg.gone) {
            p.boundaries.delete(id);
            p.gone.add(id);
        }
        Object.assign(p.sheets, msg.sheets);
        if (!scheduled) {
            scheduled = true;
            channel.port2.postMessage(null);
        }
    }

    function drain(): void {
        scheduled = false;
        const t0 = performance.now();
        for (const [inst, p] of pending) {
            dom.begin();
            for (const [id, b] of p.boundaries) {
                const t = performance.now();
                dom.update(inst, [b], p.sheets);
                p.ms += performance.now() - t;
                p.boundaries.delete(id);
                if (performance.now() - t0 > SLICE_MS && p.boundaries.size) {
                    break;
                }
            }
            if (p.boundaries.size) {
                // (Its moves span slices: what it took out stays until it's all drawn.)
                break;
            }
            dom.remove([...p.gone]);
            dom.end();
            pending.delete(inst);
            pool.drew(inst, p.ms);
            pool.send(inst, { type: "drawn", inst });
            if (!ready.has(inst)) {
                ready.add(inst);
                const i = byId(inst);
                toProcess({ event: "ready", instance: inst, scope: i ? scopeName(i.scopes) : "?" });
            }
            if (performance.now() - t0 > SLICE_MS) {
                break;
            }
        }
        if (pending.size && !scheduled) {
            scheduled = true;
            channel.port2.postMessage(null);
        }
    }

    const pool: Pool = new Pool({
        ...opts.pool,
        message: fromWorker,
        restart(id, handoff) {
            ready.delete(id);
            // (Its new worker starts afresh: what the old one sent and we haven't
            // drawn is stale, and its timers were the old one's.)
            pending.delete(id);
            cancelTimers(id);
            const inst = byId(id);
            if (inst) {
                init(inst, handoff);
            }
        },
        stopped(id, reason) {
            cancelTimers(id);
            dom.update(id, [
                {
                    id: boundaryId(id, ""),
                    comp: "(stopped)",
                    tree: [{ t: "div", p: { class: "buche-error" }, c: [`stopped: ${reason}`] }],
                },
            ]);
            toProcess({ event: "stopped", instance: id, reason });
        },
    });

    function init(inst: Instance, handoff?: Handoff): void {
        const id = instanceId(inst.key);
        pool.send(id, {
            type: "init",
            inst: id,
            key: inst.key,
            scopes: inst.scopes,
            defs: visible(directory, inst.scopes),
            state: inst.state,
            overlay: overlays[id] ?? {},
            ended: ended || !!inst.ended,
            limit: limits.get(id) ?? DEFAULT_LIMIT,
            ...(handoff?.ephemeral.length ? { ephemeral: handoff.ephemeral } : {}),
            ...(handoff?.handlers.length ? { handlers: handoff.handlers } : {}),
        });
    }

    /** What each instance was told of its end (see `syncEnded`). */
    const endedSent = new Map<string, string>();

    /** Instances whose process ended (or came back: rerun) are told; those whose contents don't
     *  show it themselves are veiled. */
    function syncEnded(): void {
        for (const inst of instances) {
            const id = instanceId(inst.key);
            const now = `${!!inst.ended}:${!!inst.veiled}`;
            const was = endedSent.get(id);
            if (was === now) continue;
            endedSent.set(id, now);
            dom.setVeiled(id, !!inst.veiled);
            if (was !== undefined) pool.send(id, { type: "ended", inst: id, ended: ended || !!inst.ended });
        }
    }

    /** Cut the state again; start the instances that are new, drop those that went. */
    function resplit(): Instance[] {
        const before = instances;
        instances = split(full);
        const was = new Set(before.map((i) => instanceId(i.key)));
        const now = new Set(instances.map((i) => instanceId(i.key)));
        for (const id of was) {
            if (!now.has(id)) {
                pool.drop(id);
                pending.delete(id);
                cancelTimers(id);
                dom.removeInstance(id);
                ready.delete(id);
                limits.delete(id);
                endedSent.delete(id);
            }
        }
        for (const inst of instances) {
            const id = instanceId(inst.key);
            if (!was.has(id)) {
                pool.assign(id);
                init(inst);
            }
        }
        syncEnded();
        return before;
    }

    /** Tell the instances concerned by a change of the full state. */
    function dispatch(before: Instance[], patch: Patch, except?: string, start?: Json): void {
        const known = new Set(before.map((i) => instanceId(i.key)));
        const { patches, resend } = route(before, instances, patch, start);
        for (const [id, p] of patches) {
            if (id !== except && known.has(id) && byId(id)) {
                pool.send(id, { type: "patch", inst: id, patch: p });
            }
        }
        for (const id of resend) {
            const inst = byId(id);
            // (New instances got their state with `init`.)
            if (inst && id !== except && known.has(id)) {
                pool.send(id, { type: "state", inst: id, state: inst.state });
            }
        }
    }

    function fromWorker(msg: FromWorker): void {
        switch (msg.type) {
            case "render":
                queue(msg);
                break;
            case "after":
                after(msg.inst, msg.id, msg.ms);
                break;
            case "cancel":
                cancelTimers(msg.inst, msg.id);
                break;
            case "copy":
                if (performance.now() - (lastUser.get(msg.inst) ?? -Infinity) < COPY_WINDOW_MS) {
                    void copyText(msg.text);
                }
                break;
            case "kept": {
                const mine: Overlay = { ...overlays[msg.inst] };
                const changed: Overlay = {};
                for (const [address, state] of Object.entries(msg.states)) {
                    const entry: OverlayEntry = { ...mine[address] };
                    if (state === null) delete entry.state;
                    else entry.state = state;
                    mine[address] = entry;
                    changed[address] = entry;
                }
                overlays[msg.inst] = mine;
                toProcess({ event: "overlay", instance: msg.inst, overlay: changed });
                break;
            }
            case "truncated":
                toProcess({ event: "truncated", instance: msg.inst, boundary: msg.boundary, limit: msg.limit });
                break;
            case "commit": {
                const id = msg.inst;
                const inst = byId(id);
                if (!inst) {
                    return;
                }
                if (msg.patch) {
                    const reason = refuse(inst.state, msg.patch);
                    const absolute = prefixPatch(formatPointer(inst.pointer), msg.patch);
                    let next: Json | undefined;
                    try {
                        next = reason ? undefined : applyPatch(full, absolute);
                    } catch {
                        next = undefined;
                    }
                    if (next === undefined) {
                        // (The worker applied it already: put it back as it was.)
                        pool.send(id, { type: "state", inst: id, state: inst.state });
                        toProcess({ event: "refused", instance: id, reason: reason ?? "does not apply", patch: msg.patch });
                        return;
                    }
                    const start = full;
                    full = next;
                    dispatch(resplit(), absolute, id, start);
                }
                if (msg.local) {
                    const mine: Overlay = { ...overlays[id] };
                    for (const [address, entry] of Object.entries(msg.local)) {
                        mine[address] = { ...mine[address], ...entry };
                    }
                    overlays[id] = mine;
                }
                toProcess({
                    event: "commit",
                    instance: id,
                    scope: scopeName(inst.scopes),
                    id: msg.id,
                    ...(msg.patch ? { patch: msg.patch } : {}),
                    ...(msg.message !== undefined ? { message: msg.message } : {}),
                    ...(msg.local ? { local: msg.local } : {}),
                });
                break;
            }
            case "error":
                toProcess({ event: "error", instance: msg.inst, ...(msg.component ? { component: msg.component } : {}), ...(msg.path ? { path: msg.path } : {}), error: msg.error });
                break;
        }
    }

    return {
        /** Draw (everything again, if drawn already: a repaint). */
        boot(config: { state: Json; directory: Directory; frames?: Record<string, Record<string, FrameSource>>; overlay?: Record<string, Overlay> }): void {
            pool.clear();
            dom.reset();
            ready.clear();
            pending.clear();
            limits.clear();
            for (const inst of [...timers.keys()]) {
                cancelTimers(inst);
            }
            full = config.state;
            directory = config.directory;
            frames = {};
            if (config.frames) this.frames(config.frames);
            overlays = structuredClone(config.overlay ?? {});
            instances = [];
            resplit();
            dom.setRoot(boundaryId("", ""));
        },
        /** A change of the state from the process. */
        patch(patch: Patch): void {
            const start = full;
            full = applyPatch(full, patch);
            dispatch(resplit(), patch, undefined, start);
        },
        /** New or changed definitions, from the process. */
        components(dir: Directory): void {
            directory = { ...directory };
            for (const [scope, defs] of Object.entries(dir)) {
                directory[scope] = { ...directory[scope], ...defs };
            }
            for (const inst of instances) {
                const id = instanceId(inst.key);
                pool.send(id, { type: "defs", inst: id, defs: visible(directory, inst.scopes) });
            }
        },
        /** Frame components' documents (by scope, then name). */
        frames(dir: Record<string, Record<string, FrameSource>>): void {
            frames = { ...frames };
            for (const [scope, defs] of Object.entries(dir)) {
                const key = normalizeScope(scope);
                frames[key] = { ...frames[key], ...defs };
            }
        },
        /** Key bindings for components (the user's configuration: `when: component == NAME`):
         *  with the focus in a boundary one draws, its chord runs its action there (gestures.ts). */
        bindings(list: ActionBinding[]): void {
            dom.setActions(list);
        },
        ended(value: boolean): void {
            ended = value;
            for (const inst of instances) {
                const id = instanceId(inst.key);
                pool.send(id, { type: "ended", inst: id, ended: value || !!inst.ended });
            }
        },
        snapshot(): Snapshot {
            // (Overlays of instances that are gone are dropped.)
            const live = new Set(instances.map((i) => instanceId(i.key)));
            const overlay = Object.fromEntries(Object.entries(overlays).filter(([id]) => live.has(id)));
            return { state: full, overlay };
        },
        /** Workers and instances (where they run, how long they take to
         *  render and to draw), style sheets, and what moves. */
        stats(): PoolStats & ReturnType<Dom["stats"]> {
            return { ...pool.snapshot(), ...dom.stats() };
        },
        /** Whether a state is drawn, as far as it goes for now: one came, and no render is pending. */
        drawn(): boolean {
            return full !== null && pool.idle();
        },
        /** (Tests.) As if frames had gone long. */
        throttle(ms?: number): void {
            dom.throttle(ms);
        },
        /** (Tests.) A boundary's drawn content. */
        boundary(id: string): HTMLElement | undefined {
            return dom.shadowOf(id);
        },
    };
}

export type Host = ReturnType<typeof createHost>;

/** Text to the clipboard; through a selected textarea where the API is refused (sandboxed frames). */
async function copyText(text: string): Promise<void> {
    try {
        await navigator.clipboard.writeText(text);
        return;
    } catch {
        // (below)
    }
    const active = document.activeElement as HTMLElement | null;
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.cssText = "position:fixed;top:0;left:0;opacity:0;pointer-events:none";
    document.body.append(ta);
    ta.select();
    try {
        document.execCommand("copy");
    } catch {
        // (nothing to do)
    }
    ta.remove();
    active?.focus?.({ preventScroll: true });
}
