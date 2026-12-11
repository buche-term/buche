// A worker: where components run. It locks the realm down (SES: shared
// built-ins frozen), keeps one compartment per scope (a scope's components
// see only what they are handed: their node, their ctx), and renders the
// instances the host gives it, one job at a time. Every job ends with "done"
// (and how long it took): the host kills a worker whose job takes too long.

import "ses";
import type { FromWorker, ToWorker } from "../core/protocol.ts";
import { scopeName } from "../core/scopes.ts";
import { h, html, Instance, type Scope } from "./instance.ts";

lockdown({ errorTaming: "unsafe", consoleTaming: "unsafe", reporting: "none" });
harden(h);
harden(html);

const post = (msg: FromWorker) => (self as unknown as Worker).postMessage(msg);

/** One compartment per scope (its trust domain): nothing in its globals. */
const compartments = new Map<string, Scope>();
function scopeFor(scopes: string[]): Scope {
    const name = scopeName(scopes);
    let scope = compartments.get(name);
    if (!scope) {
        // (What plain JavaScript lacks, given: copying plain data, and random
        // numbers (`Math.random` is disabled in compartments; carreau's ids need
        // some). Not a clock: no timers, no `Date.now`.)
        // (Library modules: compiled by the node side, each with what its specifiers resolve
        // to; linked here, once per scope (a module's instance is its scope's). A URL names one
        // content (an id is bound to its files), so what's known stays.)
        const records = new Map<string, { source: unknown; imports: Record<string, string> }>();
        const c = new Compartment({
            globals: ENDOWMENTS,
            __options__: true,
            resolveHook: (spec: string, referrer: string) => {
                const url = records.get(referrer)?.imports[spec];
                if (url === undefined) throw new Error(`${JSON.stringify(spec)} (in ${referrer}): not resolved`);
                return url;
            },
            importNowHook: (url: string) => {
                const r = records.get(url);
                return r ? { source: r.source } : undefined;
            },
        } as never);
        // (The same source evaluates once per scope.)
        const cache = new Map<string, unknown>();
        scope = {
            evaluate(source) {
                if (!cache.has(source)) {
                    cache.set(source, c.evaluate(source));
                }
                return cache.get(source);
            },
            importNow(url, modules) {
                for (const [u, r] of Object.entries(modules)) if (!records.has(u)) records.set(u, r);
                return c.importNow(url);
            },
        };
        compartments.set(name, scope);
    }
    return scope;
}

const ENDOWMENTS = harden({
    structuredClone: (v: unknown) => structuredClone(v),
    crypto: { getRandomValues: <T extends ArrayBufferView>(a: T) => crypto.getRandomValues(a as never) as T },
});

const sent = new Set<string>();
const env = {
    post,
    sheetSent: (key: string) => sent.has(key) || (sent.add(key), false),
};

const instances = new Map<string, Instance>();

function handle(msg: ToWorker): void {
    if (msg.type === "init") {
        const inst = new Instance({
            id: msg.inst,
            key: msg.key,
            scopes: msg.scopes,
            defs: msg.defs,
            state: msg.state,
            overlay: msg.overlay,
            ended: msg.ended,
            limit: msg.limit,
            ...(msg.ephemeral ? { ephemeral: msg.ephemeral } : {}),
            ...(msg.handlers ? { handlers: msg.handlers } : {}),
            scope: scopeFor(msg.scopes),
            env,
        });
        instances.set(msg.inst, inst);
        inst.flush();
        return;
    }
    const inst = instances.get(msg.inst);
    if (!inst) {
        return;
    }
    switch (msg.type) {
        case "state":
            inst.setState(msg.state);
            break;
        case "patch":
            inst.patch(msg.patch);
            break;
        case "defs":
            inst.load(msg.defs);
            break;
        case "event":
            inst.event(msg.boundary, msg.handler, msg.event);
            break;
        case "ended":
            inst.setEnded(msg.ended);
            break;
        case "limit":
            inst.setLimit(msg.limit);
            break;
        case "drawn":
            inst.drawn();
            break;
        case "timer":
            inst.timer(msg.id);
            break;
        case "native":
            inst.native(msg.boundary, msg.change);
            break;
        case "drop":
            instances.delete(msg.inst);
            return;
        case "handoff":
            post({ type: "handoff", inst: msg.inst, ephemeral: inst.exportEphemeral(), handlers: inst.exportHandlers() });
            instances.delete(msg.inst);
            return;
    }
    inst.flush();
}

self.addEventListener("message", (e: MessageEvent<ToWorker>) => {
    const t0 = performance.now();
    try {
        handle(e.data);
    } catch (err) {
        post({ type: "error", inst: (e.data as { inst?: string }).inst ?? "", error: `worker: ${String(err)}` });
    }
    post({ type: "done", job: e.data.job, ms: performance.now() - t0 });
});
