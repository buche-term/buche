// A session's front: what a window reattaching to it needs, kept while no window (or several)
// shows it. The shell's handshake (answered here: the session is its router now), the views of
// the shell and of the processes it relays (by scope: states, with every patch applied), their
// components, and how the last window arranged them (its layout and overlay: the viewer's).
// It interprets none of it (see docs/new-protocol.md, "The router is the front").

import { type Patch } from "../core/json-patch.ts";
import { readPolicy, Retentions } from "../core/retention.ts";
import { isRecord as isObj, type Json } from "../core/types.ts";
import type { ViewState } from "../page/session.ts";

interface Proc {
    scope: string[];
    state: Json;
    anchor?: string;
}

// Retention (a process's `policy`: src/core/retention.ts) is applied here, as it comes: the
// front keeps only what's retained, and what it forwards is that (a window applying it again
// changes nothing).

export class Front {
    /** The shell's ack (replayed to each window: its session expects one). */
    ack: Json | null = null;
    private procs = new Map<string, Proc>();
    private components = new Map<string, { scope: string[]; defs: Record<string, Json> }>();
    private retentions = new Retentions();
    private policies = new Map<string, { scope: string[]; policy: Json }>();
    view: ViewState | null = null;

    /** A message from the shell: kept as it bears on what a window would be shown. Returns what
     *  to forward to the window (retention applied), or null (nothing of it is kept). */
    fromShell(m: Json): Json | null {
        if (!isObj(m)) return m;
        if (this.ack === null && m.protocol !== undefined) {
            this.ack = m;
            return m;
        }
        const scope = Array.isArray(m.scope) ? m.scope.filter((s): s is string => typeof s === "string") : [];
        const key = JSON.stringify(scope);
        const retention = () => this.retentions.of(key);
        switch (m.type) {
            case "state": {
                const old = this.procs.get(key);
                const anchor = typeof m.anchor === "string" ? m.anchor : old?.anchor;
                const state = retention().state(m.state ?? null);
                this.procs.set(key, { scope, state, ...(anchor !== undefined ? { anchor } : {}) });
                return state === m.state ? m : { ...m, state };
            }
            case "patch": {
                const p = this.procs.get(key);
                if (!p) break;
                // (A patch that doesn't apply: the window says so; the front keeps what it had.)
                const patch = retention().patch((m.patch ?? []) as Patch);
                p.state = retention().doc;
                if (!patch.length) return null;
                return patch === m.patch ? m : { ...m, patch };
            }
            case "policy": {
                this.policies.set(key, { scope, policy: m.policy ?? null });
                const pruned = retention().setPolicy(readPolicy(m.policy));
                const p = this.procs.get(key);
                if (pruned !== null && p) p.state = pruned;
                break;
            }
            case "components": {
                const entry = this.components.get(key) ?? { scope, defs: {} };
                // (Each one's code: source, a frame's document, a library's module.)
                if (isObj(m.components)) Object.assign(entry.defs, m.components);
                this.components.set(key, entry);
                break;
            }
        }
        return m;
    }

    /** What a window is told when it attaches, in order: the ack, how it was arranged, the
     *  components, then the views (relaying processes before those they relay). */
    replay(): Json[] {
        const out: Json[] = [];
        if (this.ack !== null) out.push(this.ack);
        for (const { scope, defs } of this.components.values()) {
            out.push({ type: "components", components: defs, ...(scope.length ? { scope } : {}) });
        }
        for (const { scope, policy } of this.policies.values()) {
            out.push({ type: "policy", policy, ...(scope.length ? { scope } : {}) });
        }
        const procs = [...this.procs.values()].sort((a, b) => a.scope.length - b.scope.length);
        for (const p of procs) {
            out.push({ type: "state", state: p.state, ...(p.scope.length ? { scope: p.scope } : {}), ...(p.anchor !== undefined ? { anchor: p.anchor } : {}) });
        }
        return out;
    }
}
