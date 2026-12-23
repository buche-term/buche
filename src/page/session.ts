// A session: one process (the shell) speaking buche's protocol on its channel (fd 3, as its greeting, $BUCHE_CHANNEL, says), and
// the page drawing it. The bridge (src/server/bridge.ts: a web server, or Electron's main
// process) only spawns the process and relays its lines; the protocol is handled here.
//
// The protocol (JSON, one message per line; see docs/protocol.md):
//
//   process → buche   {"protocol": 1, "pid": …, "nonce"?: …}       the ack: the first line
//                     {"type": "state", "state": …, "scope"?, "anchor"?}
//                         its view, whole: its cells, `{"cells": {id: node}}`; with `scope`,
//                         the view of a process it relays (a shell run in the shell), whose
//                         cells go by default where its cell `anchor` is
//                     {"type": "patch", "patch": [...], "scope"?}  a JSON Patch on it
//                     {"type": "components", "components": {name: code}, "scope"?: [...]}
//                         code: source, or `{render | base | module | frame, style?, ...params}`
//                         (core/directory.ts)
//   buche → process   {"type": "welcome", "nonce", "address"}
//                     {"type": "message", "data": …, "scope"?: [...]}
//                         what one of its components said; `scope`: from which of its nested
//                         scopes (absent: its own)
//                     {"type": "close", "stream": "feedback"}      nothing more will come
//
// The window is one carreau workspace (`buche:carreau`), buche's: every process's cells are
// its cells, wherever they come from, so the user can drag them anywhere. A process's cell is
// drawn in the process's scope (an instance of it per cell: it reads nothing else), and says
// what its tab shows (`$tab`) and where it would like to go (`$place`), which the session copies
// into the workspace's `tabs`, `places` and `closing` (the workspace can't read the cells). The layout is
// the user's: it starts as one pane, unnamed (id "main": where cells go when nothing says).

import { frameOf, frameStub, LIB_FILE, type ModuleCode, moduleOf, ROOT_TOKEN } from "../core/frames.ts";
import { type Definition, type Definitions, definitionOf, paramsOf } from "../core/directory.ts";
import { readPolicy, Retentions } from "../core/retention.ts";
import { applyPatch, formatPointer, type Patch, type PatchOp, parsePointer } from "../core/json-patch.ts";
import type { Overlay } from "../core/protocol.ts";
import { isRecord as isObj, type Json, type JsonObject as Obj } from "../core/types.ts";
import type { ActionBinding } from "../host/gestures.ts";
import type { Event, Host } from "../host/host.ts";
import { canonicalChord } from "../core/chords.ts";

/** What the bridge says, and is told. A session's (`buche --session`) also says, before the
 *  shell's replayed state, how the window was arranged (`restore`); and is told how it is
 *  arranged as that changes (`view`): the window's layout and overlay are the viewer's, kept
 *  by the session for the next window. */
export type FromBridge =
    | { t: "line"; m: Json }
    | { t: "bad"; text: string }
    | { t: "exit"; code: number | null; signal: string | null }
    | { t: "restore"; view: ViewState }
    /** The session is shown in another window now (it was taken from this one). */
    | { t: "stolen" }
    /** Back to this window: start over (the replay follows). */
    | { t: "reset" }
    /** Something to say (a library refused, say): shown, nothing ended. */
    | { t: "problem"; text: string }
    /** The configuration (the window's, from the node side: src/server/config.ts): the
     *  workspace's keys (null: its own defaults), the components' (`Mod` unresolved), and what's
     *  wrong in it. */
    | { t: "config"; keys: Json | null; actions?: ActionBinding[]; errors: string[] }
    /** A library request answered (see `ToBridge`'s): a file (`text`, or `base64`), or a module
     *  and all it imports, compiled (`entry`, `modules`: src/server/libraries.ts); or `error`. */
    | { t: "lib"; req: number | string; error?: string; text?: string; base64?: string; mimetype?: string; entry?: string; modules?: Json; token?: string; importMap?: Record<string, string>; offset?: number; size?: number; blob?: string };
export type ToBridge =
    | { t: "line"; m: Json }
    | { t: "kill" }
    | { t: "view"; view: ViewState }
    | { t: "steal" }
    /** (A session's: a window connecting shows it, taking it from the window that did. Other
     *  connections, `buche --sessions` probing it say, leave it where it is.) */
    | { t: "attach" }
    /** (A session's: end it, its shell and its server; `buche --shutdown NAME`.) */
    | { t: "shutdown" }
    /** A file of a library declared to `scope` (`/<id>/<file>`), or a module and what it
     *  imports, compiled (`op: "module"`), or the scope's token (`root`: its libraries are served
     *  under it); or (the server's own, to serve a URL: `serve`) a file by token and path. Answered
     *  by the node side (src/server/libraries.ts). `serve` also serves blobs (`/blob/<ref>`), by
     *  `range` ([start, end): end excluded, null: as much as one answer carries). */
    | { t: "lib"; req: number | string; op: "file" | "module" | "root" | "serve"; scope?: string[]; token?: string; path: string; range?: [number, number | null] };

/** How the window is arranged: its workspace's layout, and the overlay (by instance). */
export interface ViewState {
    layout: Json;
    overlay: Record<string, unknown>;
}

/** Where the session's messages go: the bridge. */
export interface Outbox {
    send(msg: ToBridge): void;
}

/** What of the host the session drives. */
export type HostApi = Pick<Host, "boot" | "snapshot" | "patch" | "components" | "frames" | "ended" | "bindings">;

/** What `Mod` is in chords: Cmd on macOS, Ctrl elsewhere. */
const MOD: "Meta" | "Ctrl" = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform) ? "Meta" : "Ctrl";

const SCOPE = "cq";
/** The window's own cells (webpages opened from links): keys `web/<n>`, drawn in the root scope. */
const WEB = "web";

/** buche's answer to a process's ack (`{"protocol": 1, "pid"?, "nonce"?}`). */
export function welcome(ack: Json): Json {
    const a = isObj(ack) ? ack : {};
    const pid = typeof a.pid === "number" ? a.pid : null;
    return { type: "welcome", nonce: a.nonce ?? pid, address: [SCOPE] };
}

/** A cell's closing state, for the workspace: whether it's closing (`$closing`), and how many
 *  closes it refused (`$refused`). */
function closingOf(node: Json | undefined): Json | undefined {
    if (!isObj(node) || (node.$closing === undefined && node.$refused === undefined)) return undefined;
    return { closing: node.$closing === true, refused: typeof node.$refused === "number" ? node.$refused : 0 };
}

/** A scope's root, from its token (see `libRoot`). */
function rootFor(token: string): string {
    // (Electron's window: buche://app (electron/main.ts), or a file; the web server's: http(s).)
    if (typeof location === "undefined" || !/^https?:$/.test(location.protocol)) return `lib://${token}`;
    return `${location.protocol}//${token}.localhost${location.port ? `:${location.port}` : ""}`;
}

/** A URL's host, for a tab until its page has a title. */
function hostOf(url: string): string {
    try {
        return new URL(url).host || url;
    } catch {
        return url;
    }
}

/** What a webpage's tab says: where it is, its title, its icon; as last sent (JSON). */
interface WebTab {
    url: string;
    title: string | null;
    icon: Json;
    shown: string;
}

/** A webpage's tab: its title (until it has one, its host), sans-serif; its favicon. */
function webTab(web: WebTab): Obj {
    const tab: Obj = { label: { parts: [{ text: web.title ?? hostOf(web.url), style: "sans" }] } };
    if (web.icon) tab.icon = web.icon;
    return tab;
}

/** A process the window shows: the shell, or one it relays. */
interface Proc {
    /** Its scope names, from the window's (the shell's: ["cq"]). */
    path: string[];
    /** Its view: `{cells: {id: node}}`. */
    doc: Obj;
    /** Where its cells go when they don't say (a cell of the process relaying it). */
    anchor?: string;
}

export class Session {
    private host: HostApi;
    private link: Outbox;
    private acked = false;
    private booted = false;
    private procs = new Map<string, Proc>();
    /** Each component's latest definition, by scope and name (a module's, loading, gives way to a
     *  newer one). */
    private defGens = new Map<string, number>();
    /** What's kept of each process's arrays (its policy: src/core/retention.ts), by path. */
    private retentions = new Retentions();
    /** The workspace's cells, tabs and places, as sent (which keys there are). */
    private shown = { cells: new Set<string>(), tabs: new Set<string>(), places: new Set<string>(), closing: new Set<string>() };
    /** The window's own webpage cells, by key: their URL as they go, their title. */
    private webs = new Map<string, WebTab>();
    private webN = 0;
    /** The last tab opened behind from each cell: the next goes after it (in the order clicked). */
    private behind = new Map<string, string>();
    /** How the window was arranged, from the session it reattaches to. */
    private restored: ViewState | null = null;
    /** The workspace's keys, from the configuration (undefined: its own defaults). */
    private keys: Json | undefined;
    private viewTimer: ReturnType<typeof setTimeout> | null = null;
    /** What went wrong, shown in the window. */
    onProblem: (text: string) => void = () => {};
    /** The session went to another window (true), or came back (false). */
    onStolen: (stolen: boolean) => void = () => {};

    constructor(host: HostApi, link: Outbox) {
        this.host = host;
        this.link = link;
    }

    private problem(text: string): void {
        console.error(`buche: ${text}`);
        this.onProblem(text);
    }

    /** A message from the bridge. */
    receive(msg: FromBridge): void {
        if (msg.t === "exit") {
            this.host.ended(true);
            if (!this.acked) this.problem(`the shell exited (${msg.signal ?? msg.code}) without speaking on its channel`);
            return;
        }
        if (msg.t === "stolen") {
            // (Shown elsewhere now: frozen here, until taken back.)
            this.host.ended(true);
            this.onStolen(true);
            return;
        }
        if (msg.t === "reset") {
            this.acked = false;
            this.booted = false;
            this.procs.clear();
            this.retentions.clear();
            this.shown = { cells: new Set(), tabs: new Set(), places: new Set(), closing: new Set() };
            this.webs.clear();
            this.behind.clear();
            this.restored = null;
            this.host.ended(false);
            this.onStolen(false);
            return;
        }
        if (msg.t === "restore") {
            this.restored = msg.view;
            return;
        }
        if (msg.t === "config") {
            for (const error of msg.errors) this.problem(error);
            this.host.bindings((msg.actions ?? []).map((b) => ({ ...b, chord: canonicalChord(b.chord, MOD) })));
            if (msg.keys === null) return;
            this.keys = msg.keys;
            if (this.booted) this.host.patch([{ op: "add", path: "/keys", value: msg.keys }]);
            return;
        }
        if (msg.t === "problem") {
            this.problem(msg.text);
            return;
        }
        if (msg.t === "lib") {
            if (typeof msg.req !== "number") return;
            const wait = this.libWaits.get(msg.req);
            this.libWaits.delete(msg.req);
            wait?.(msg);
            return;
        }
        if (msg.t === "bad") {
            this.violation(`not JSON: ${msg.text.slice(0, 200)}`);
            return;
        }
        const m = msg.m as Obj;
        if (!this.acked) {
            if (isObj(m) && m.protocol === 1) {
                this.acked = true;
                this.link.send({ t: "line", m: welcome(m) });
            } else {
                this.violation(`the first line must be the ack ({"protocol": 1}), got ${JSON.stringify(m).slice(0, 200)}`);
            }
            return;
        }
        if (!isObj(m)) return;
        const path = this.pathOf(m.scope);
        const name = path.join("/");
        const retention = () => this.retentions.of(name);
        switch (m.type) {
            case "state":
                this.setState(path, retention().state(m.state ?? null), typeof m.anchor === "string" ? m.anchor : undefined);
                break;
            case "patch": {
                const proc = this.procs.get(name);
                if (!proc) {
                    this.problem(`a patch before any state (${name})`);
                    break;
                }
                const patch = retention().patch((m.patch ?? []) as Patch);
                if (patch.length) this.patch(proc, patch);
                break;
            }
            case "policy": {
                // (Its arrays pruned to it now, if it says so: the view again, whole.)
                const pruned = retention().setPolicy(readPolicy(m.policy));
                if (pruned !== null && this.procs.has(name)) this.setState(path, pruned);
                break;
            }
            case "components":
                if (isObj(m.components)) this.define(path, m.components);
                break;
            default:
                // (Unknown messages are ignored: newer processes may say more.)
                break;
        }
    }

    /** Components for a scope (core/directory.ts): source, `{render}` and `{base}` as they are;
     *  a frame's document (`{frame: html}`: the host keeps it, and a confined component draws it:
     *  core/frames.ts); a library's module, once loaded. */
    private define(path: string[], defs: Obj): void {
        // (The workspace first: started, it starts with no components. A session's replay sends
        // the components before any state.)
        this.boot();
        const scope = `/${path.join("/")}`;
        const code: Definitions = {};
        const frames: Record<string, string | { src: string }> = {};
        for (const [name, c] of Object.entries(defs)) {
            const frame = frameOf(c);
            const mod = moduleOf(c);
            const key = `${scope}\u0000${name}`;
            const gen = (this.defGens.get(key) ?? 0) + 1;
            this.defGens.set(key, gen);
            // (What a frame or a module has besides: its style sheet, its params.)
            const extra = (): Pick<Definition, "style" | "params"> => {
                const o = c as Obj;
                return { ...(typeof o.style === "string" && o.style ? { style: o.style } : {}), params: paramsOf(o) };
            };
            if (frame !== undefined && LIB_FILE.test(frame)) {
                // (A library's document: loaded from the scope's root, once that's known.)
                code[name] = { render: frameStub(name), ...extra() };
                void this.libRoot(path).then((root) => {
                    if (this.defGens.get(key) !== gen) return;
                    this.host.frames({ [scope]: { [name]: root ? { src: root + frame } : `<p style="color: var(--bu-err)">${name}: libraries aren't served here</p>` } });
                    // (Drawn again, now that its document is known.)
                    this.host.components({ [scope]: { [name]: { render: frameStub(name), ...extra() } } });
                });
            } else if (frame !== undefined) {
                frames[name] = frame;
                code[name] = { render: frameStub(name), ...extra() };
            } else if (mod) {
                // (Nothing drawn until its modules are here.)
                code[name] = "() => null";
                void this.loadModule(path, name, mod, { params: paramsOf(c as Obj) }, () => this.defGens.get(key) === gen);
            } else {
                try {
                    code[name] = definitionOf(c);
                } catch (e) {
                    code[name] = failing(name, (e as Error).message);
                }
            }
        }
        // (The documents first: the stubs draw them as they come.)
        if (Object.keys(frames).length) this.host.frames({ [scope]: frames });

        if (Object.keys(code).length) this.host.components({ [scope]: code });
    }

    /** A component in a library's module: its module and all it imports (compiled, by the node
     *  side), and its style sheet, then defined (if it wasn't since: `current`). */
    private async loadModule(path: string[], name: string, mod: ModuleCode, extra: Pick<Definition, "params">, current: () => boolean): Promise<void> {
        const scope = path.slice(1);
        const styleFile = typeof mod.style === "object" ? mod.style.file : undefined;
        const [graph, style] = await Promise.all([
            this.lib("module", scope, mod.module),
            styleFile !== undefined ? this.lib("file", scope, styleFile) : Promise.resolve(typeof mod.style === "string" ? { text: mod.style, error: undefined } : null),
        ]);
        if (!current()) return;
        const error = graph.error ?? style?.error;
        const at = `/${path.join("/")}`;
        if (error !== undefined || !graph.entry) {
            this.host.components({ [at]: { [name]: failing(name, error ?? "no module") } });
            return;
        }
        // (What its style sheet's file refers to (`url(...)`: images, fonts), from the scope's root.)
        let css = style?.text;
        if (css !== undefined && styleFile !== undefined && /url\(/i.test(css)) {
            const root = await this.libRoot(path);
            if (!current()) return;
            const base = styleFile;
            css = css.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (whole, _q, ref: string) => {
                if (/^(data|blob):/i.test(ref) || !root) return whole;
                if (/^[a-z][a-z0-9+.-]*:/i.test(ref)) return "none";
                const p = new URL(ref, `http://x${base}`).pathname;
                return LIB_FILE.test(p) ? `url("${root}${p}")` : "none";
            });
        }
        this.host.components({
            [at]: {
                [name]: {
                    module: { url: graph.entry, export: mod.export ?? "default", modules: graph.modules as never },
                    ...(css ? { style: css } : {}),
                    ...extra,
                },
            },
        });
    }

    /** Scopes' roots (their libraries are served there), by scope path. */
    private roots = new Map<string, Promise<string | null>>();

    /** A scope's root (by its path, `["cq", ...]`): `lib://<token>` in Electron (the page is a
     *  file), `http://<token>.localhost:<port>` on the web; null where libraries aren't served. */
    libRoot(path: string[]): Promise<string | null> {
        const key = path.join("/");
        let root = this.roots.get(key);
        if (!root) {
            root = this.lib("root", path.slice(1), "").then((a) => (a.token && ROOT_TOKEN.test(a.token) ? rootFor(a.token) : null));
            this.roots.set(key, root);
        }
        return root;
    }

    private libReq = 0;
    private libWaits = new Map<number, (m: Extract<FromBridge, { t: "lib" }>) => void>();

    /** A library request, to the node side (answered with an error without one: no bridge
     *  answers in time). */
    private lib(op: "file" | "module" | "root", scope: string[], path: string): Promise<Extract<FromBridge, { t: "lib" }>> {
        const req = ++this.libReq;
        return new Promise((ok) => {
            const timer = setTimeout(() => {
                this.libWaits.delete(req);
                ok({ t: "lib", req, error: "no answer (libraries aren't served here?)" });
            }, 30_000);
            this.libWaits.set(req, (m) => {
                clearTimeout(timer);
                ok(m);
            });
            this.link.send({ t: "lib", req, op, scope, path });
        });
    }

    /** A process's scope path, from a message's `scope` (relative to the shell's). */
    private pathOf(scope: Json | undefined): string[] {
        const parts = Array.isArray(scope) ? scope.filter((s): s is string => typeof s === "string" && s !== "" && !s.includes("/")) : [];
        return [SCOPE, ...parts];
    }

    private violation(text: string): void {
        this.problem(`protocol violation: ${text}`);
        this.link.send({ t: "kill" });
    }

    // ── The workspace ───────────────────────────────────────────────────────

    private boot(): void {
        if (this.booted) return;
        this.booted = true;
        this.host.boot({
            state: {
                $component: "buche:carreau",
                height: "100%",
                // (What `Mod` is in its keys: Cmd on macOS, Ctrl elsewhere.)
                mod: MOD,
                ...(this.keys !== undefined ? { keys: this.keys } : {}),
                layout: this.restored?.layout ?? { root: { type: "pane", id: "main", weight: 1, active: 0, keep: true, tabs: [] }, floating: [] },
                cells: {},
                tabs: {},
                places: {},
                closing: {},
            },
            directory: {},
            ...(this.restored ? { overlay: this.restored.overlay as Record<string, Overlay> } : {}),
        });
    }

    /** A cell's key in the workspace: its process's path, then its id. */
    private key(path: string[], id: string): string {
        return [...path, id].join("/");
    }

    /** A process's cell, as the workspace holds it: in the process's scope (in those of the
     *  processes relaying it, around it: `buche:nest` draws what it holds). */
    private wrap(path: string[], node: Json): Json {
        const inner = (i: number): Json =>
            i === path.length - 1
                ? { ...(isObj(node) ? node : { $component: "buche:json", value: node }), $scope: path[i]! }
                : { $scope: path[i]!, $component: "buche:nest", n: inner(i + 1) };
        return inner(0);
    }

    /** Where a cell would like to go, its anchor made a workspace key. */
    private placeOf(proc: Proc, place: Json | undefined): Json | null {
        const p: Obj = isObj(place) ? { ...place } : {};
        if (typeof p.anchor === "string") p.anchor = this.key(proc.path, p.anchor);
        else if (proc.anchor) p.anchor = proc.anchor;
        return Object.keys(p).length ? p : null;
    }

    private setState(path: string[], state: Json, anchor?: string): void {
        this.boot();
        const name = path.join("/");
        const doc: Obj = isObj(state) && isObj(state.cells) ? state : { cells: { main: state } };
        const old = this.procs.get(name);
        const proc: Proc = { path, doc };
        if (anchor !== undefined) {
            // (Its relayer's cell; "../" climbs a scope further up: a process's own extra view, by
            // its command's cell.)
            let base = path.slice(0, -1);
            let a = anchor;
            while (a.startsWith("../") && base.length > 1) {
                base = base.slice(0, -1);
                a = a.slice(3);
            }
            proc.anchor = this.key(base, a);
        }
        else if (old?.anchor) proc.anchor = old.anchor;
        this.procs.set(name, proc);
        const ops: PatchOp[] = [];
        const cells = doc.cells as Obj;
        for (const id of Object.keys(old && isObj(old.doc.cells) ? old.doc.cells : {})) {
            if (!(id in cells)) ops.push(...this.removeCell(path, id));
        }
        for (const [id, node] of Object.entries(cells)) ops.push(...this.addCell(proc, id, node));
        if (ops.length) this.host.patch(ops);
    }

    private addCell(proc: Proc, id: string, node: Json): PatchOp[] {
        const key = this.key(proc.path, id);
        const k = formatPointer([key]);
        const ops: PatchOp[] = [{ op: "add", path: `/cells${k}`, value: this.wrap(proc.path, node) }];
        this.shown.cells.add(key);
        const tab = isObj(node) ? node.$tab : undefined;
        if (tab !== undefined) {
            ops.push({ op: "add", path: `/tabs${k}`, value: tab });
            this.shown.tabs.add(key);
        }
        // (Whether it's closing, and how many closes it refused (its producer's word): for the
        // workspace's closes.)
        const closing = closingOf(node);
        if (closing !== undefined) {
            ops.push({ op: "add", path: `/closing${k}`, value: closing });
            this.shown.closing.add(key);
        }
        // (Where it goes: only when it first comes; then the user decides.)
        const place = this.placeOf(proc, isObj(node) ? node.$place : undefined);
        if (place && !this.shown.places.has(key)) {
            ops.push({ op: "add", path: `/places${k}`, value: place });
            this.shown.places.add(key);
        }
        return ops;
    }

    private removeCell(path: string[], id: string): PatchOp[] {
        const key = this.key(path, id);
        const k = formatPointer([key]);
        const ops: PatchOp[] = [];
        for (const what of ["cells", "tabs", "places", "closing"] as const) {
            if (this.shown[what].delete(key)) ops.push({ op: "remove", path: `/${what}${k}` });
        }
        return ops;
    }

    /** A patch on a process's view: on the workspace's cells (tabs, places) it concerns. */
    private patch(proc: Proc, patch: Patch): void {
        const out: PatchOp[] = [];
        for (const op of patch) {
            const before = proc.doc;
            try {
                proc.doc = applyPatch(proc.doc, [op]) as Obj;
            } catch (err) {
                this.problem(`patch (${proc.path.join("/")}): ${String(err)}`);
                continue;
            }
            const tokens = parsePointer(op.path);
            if (tokens[0] !== "cells") continue;
            const cells = (isObj(proc.doc.cells) ? proc.doc.cells : {}) as Obj;
            if (tokens.length === 1) {
                // (All the cells: again.)
                for (const id of Object.keys(isObj(before.cells) ? before.cells : {})) out.push(...this.removeCell(proc.path, id));
                for (const [id, node] of Object.entries(cells)) out.push(...this.addCell(proc, id, node));
                continue;
            }
            const id = tokens[1]!;
            const key = this.key(proc.path, id);
            const k = formatPointer([key]);
            if (tokens.length === 2) {
                out.push(...(id in cells ? this.addCell(proc, id, cells[id]!) : this.removeCell(proc.path, id)));
                continue;
            }
            const rest = tokens.slice(2);
            if (rest[0] === "$place" || "from" in op) continue;
            const inner = "/n".repeat(proc.path.length - 1);
            out.push({ ...op, path: `/cells${k}${inner}${formatPointer(rest)}` } as PatchOp);
            if (rest[0] === "$closing" || rest[0] === "$refused") {
                const closing = closingOf(cells[id]);
                if (closing !== undefined) {
                    out.push({ op: "add", path: `/closing${k}`, value: closing });
                    this.shown.closing.add(key);
                } else if (this.shown.closing.delete(key)) {
                    out.push({ op: "remove", path: `/closing${k}` });
                }
            }
            if (rest[0] === "$tab") {
                const tab = isObj(cells[id]) ? (cells[id] as Obj).$tab : undefined;
                if (tab !== undefined) {
                    out.push({ op: "add", path: `/tabs${k}`, value: tab });
                    this.shown.tabs.add(key);
                } else if (this.shown.tabs.delete(key)) {
                    out.push({ op: "remove", path: `/tabs${k}` });
                }
            }
        }
        if (out.length) this.host.patch(out);
    }

    // ── What the page says ──────────────────────────────────────────────────

    /** Tell the bridge how the window is arranged (a session keeps it), once things settle. */
    private viewChanged(): void {
        if (!this.booted || this.viewTimer) return;
        this.viewTimer = setTimeout(() => {
            this.viewTimer = null;
            const snap = this.host.snapshot();
            const layout = snap.state && typeof snap.state === "object" && !Array.isArray(snap.state) ? (snap.state as Obj).layout ?? null : null;
            this.link.send({ t: "view", view: { layout, overlay: snap.overlay } });
        }, 300);
    }

    /** What the page's host says: messages from the processes' components go back to them. */
    event(e: Event): void {
        // (The arrangement: the workspace's layout, committed as its state; the overlay.)
        if (e.event === "overlay" || (e.event === "commit" && (e.local !== undefined || (e.scope === "" && e.patch !== undefined)))) {
            this.viewChanged();
        }
        if (e.event === "commit" && e.message !== undefined) {
            const parts = e.scope.split("/").filter(Boolean);
            if (parts[0] === SCOPE) {
                this.send(parts.slice(1), e.message);
            } else if (parts.length === 0) {
                this.fromWorkspace(e.message);
            }
        } else if (e.event === "error") {
            console.warn("buche:", e.component ?? "", e.path ?? "", e.error);
        }
    }

    private send(scope: string[], data: Json): void {
        this.link.send({ t: "line", m: { type: "message", data, ...(scope.length ? { scope } : {}) } });
    }

    /** The workspace's own messages (closing tabs: to the processes whose cells they are; what to
     *  run in an empty slot: to the shell). */
    private fromWorkspace(m: Json): void {
        // (A command to run in an empty slot (a new tab): the shell's, `zone` being the slot.)
        if (isObj(m) && m.carreau === "run" && typeof m.zone === "string") {
            this.send([], { slot: { zone: m.zone, ...(m.shell === true ? { shell: true } : typeof m.command === "string" ? { command: m.command } : {}) } });
            return;
        }
        if (!isObj(m) || typeof m.carreau !== "string" || !Array.isArray(m.cells)) return;
        // (The window's own cells: closed here and now.)
        if (m.carreau === "close") {
            const ops = m.cells.filter((k): k is string => typeof k === "string" && this.webs.has(k)).flatMap((k) => {
                this.webs.delete(k);
                return this.removeCell([WEB], k.slice(WEB.length + 1));
            });
            if (ops.length) this.host.patch(ops);
        }
        const byProc = new Map<string, { path: string[]; ids: string[] }>();
        for (const key of m.cells) {
            if (typeof key !== "string") continue;
            const parts = key.split("/");
            const id = parts.pop()!;
            const name = parts.join("/");
            if (!this.procs.has(name)) continue;
            const entry = byProc.get(name) ?? { path: parts, ids: [] };
            entry.ids.push(id);
            byProc.set(name, entry);
        }
        for (const { path, ids } of byProc.values()) this.send(path.slice(1), { carreau: m.carreau, cells: ids, ...(m.force === true ? { force: true } : {}) });
    }

    // ── The window's own cells: webpages ──────────────────────────────────────

    /** Open `url` in a webpage tab of its own, beside the tab of the cell `anchor` (a link in it,
     *  or in a stream it's in), or in the focused pane; shown, unless `background`. */
    openWeb(url: string, anchor: string | null, background: boolean): void {
        if (!this.booted) return;
        const key = `${WEB}/${++this.webN}`;
        const web: WebTab = { url, title: null, icon: null, shown: "" };
        this.webs.set(key, web);
        const k = formatPointer([key]);
        const place: Obj = { zone: "tab", outer: true, focus: !background };
        if (anchor) {
            const last = this.behind.get(anchor);
            place.anchor = background && last && this.webs.has(last) ? last : anchor;
            if (background) this.behind.set(anchor, key);
            else this.behind.delete(anchor);
        }
        this.shown.cells.add(key);
        this.shown.tabs.add(key);
        this.shown.places.add(key);
        this.host.patch([
            { op: "add", path: `/cells${k}`, value: { $component: "buche:webpage", url } },
            { op: "add", path: `/tabs${k}`, value: webTab(web) },
            { op: "add", path: `/places${k}`, value: place },
        ]);
    }

    /** A webpage of the window's own went somewhere (`url`), has a title, or an icon (`null`:
     *  none): its tab says so; and its cell, where it went (drawn again, it stays there). */
    webpageChanged(key: string, change: { title?: unknown; url?: unknown; icon?: unknown }): void {
        const web = this.webs.get(key);
        if (!web) return;
        const k = formatPointer([key]);
        const ops: PatchOp[] = [];
        if (typeof change.url === "string" && change.url !== web.url) {
            web.url = change.url;
            ops.push({ op: "replace", path: `/cells${k}/url`, value: web.url });
            // (A new page: its title is to come; until then, where it is.)
            web.title = null;
        }
        if (typeof change.title === "string" && change.title.trim()) web.title = change.title.trim();
        if (change.icon === null || (isObj(change.icon) && change.icon.type === "image")) web.icon = change.icon;
        const tab = webTab(web);
        if (JSON.stringify(tab) !== web.shown) {
            web.shown = JSON.stringify(tab);
            this.shown.tabs.add(key);
            ops.push({ op: "add", path: `/tabs${k}`, value: tab });
        }
        if (ops.length) this.host.patch(ops);
    }

    /** Take the session back from the window that took it. */
    stealBack(): void {
        this.link.send({ t: "steal" });
    }

    /** The window is closing. */
    close(): void {
        this.link.send({ t: "line", m: { type: "close", stream: "feedback" } });
    }
}

/** A component that only says it doesn't load. */
function failing(name: string, text: string): Definition {
    return { render: `() => { throw new Error(${JSON.stringify(`component ${name}: ${text}`)}); }` };
}
