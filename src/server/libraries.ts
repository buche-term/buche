// Libraries, on the node side (docs/libraries.md): what the shell declares, by scope; the files'
// content, in a store shared by sessions; modules compiled for compartments.
//
// The shell (its router) declares `{"type": "library", id, files: {path: {hash, mimetype} |
// {content, encoding, hash, mimetype}}, import_map?, scope?}`, its files' proofs checked; it
// answers `{"type": "want", hash}` with `{"type": "blob", hash, content, encoding} | {..., error}`.
// The page asks (`{t: "lib", req, op, scope, path}`, on the bridge) for a file, or for a module and
// all it imports, compiled (Endo's ModuleSource: precompiled sources, plain data, linked in the
// scope's compartment by the worker), each with what its specifiers resolve to.
//
// A scope sees the libraries declared to it, nothing else: a path is `/<id>/<file>`, and resolves
// only if `<id>` was declared to that scope and `<file>` is in it.

import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { BLOB_REF, LIB_ID } from "../core/frames.ts";
import { isRecord as isObj, type Json, type JsonObject as Obj } from "../core/types.ts";
import type { FromBridge, ToBridge } from "../page/session.ts";
import { prelude } from "../natives/prelude.ts";
import type { Link } from "./bridge.ts";

const sha256 = (data: Buffer) => createHash("sha256").update(data).digest("hex");
const HASH = /^[0-9a-f]{64}$/;

/** How long the shell gets to answer a `want` (ms). */
const WANT_MS = 15_000;
/** How many compiled modules are kept in memory (more are on disk). */
const MEMORY_MODULES = 256;

// ── The store ───────────────────────────────────────────────────────────────

/** The compiler's version, in compiled modules' names: another compiler, other names (and the
 *  old ones age out). */
const COMPILER = "endo-module-source-1.5";

/** Content by SHA-256: `$BUCHE_LIB_STORE` (`~/.cache/buche/lib`), capped (`$BUCHE_LIB_STORE_LIMIT`,
 *  512M), what was used longest ago going first. Modules compiled from it, in `compiled/`, capped
 *  on their own (`$BUCHE_LIB_COMPILED_LIMIT`, 128M), the same way. */
export class Store {
    readonly dir: string;
    private limit: number;
    private compiledLimit: number;
    private written = 0;
    private compiledWritten = 0;

    constructor(
        dir = process.env.BUCHE_LIB_STORE ?? join(homedir(), ".cache", "buche", "lib"),
        limit = parseSize(process.env.BUCHE_LIB_STORE_LIMIT) ?? 512 * 2 ** 20,
        compiledLimit = parseSize(process.env.BUCHE_LIB_COMPILED_LIMIT) ?? 128 * 2 ** 20,
    ) {
        this.dir = dir;
        this.limit = limit;
        this.compiledLimit = compiledLimit;
        mkdirSync(join(dir, "compiled"), { recursive: true, mode: 0o700 });
    }

    private compiledPath(hash: string): string {
        return join(this.dir, "compiled", `${COMPILER}-${hash}.json`);
    }

    /** A module compiled from content `hash`, if it was kept. */
    readCompiled(hash: string): Json | undefined {
        if (!HASH.test(hash)) return undefined;
        const p = this.compiledPath(hash);
        try {
            const value = JSON.parse(readFileSync(p, "utf8")) as Json;
            const now = new Date();
            utimesSync(p, now, now);
            return value;
        } catch {
            return undefined;
        }
    }

    writeCompiled(hash: string, value: Json): void {
        if (!HASH.test(hash)) return;
        const p = this.compiledPath(hash);
        const text = JSON.stringify(value);
        const tmp = `${p}.${process.pid}.tmp`;
        try {
            writeFileSync(tmp, text, { mode: 0o600 });
            renameSync(tmp, p);
        } catch {
            return;
        }
        this.compiledWritten += text.length;
        if (this.compiledWritten > this.compiledLimit / 16) {
            this.compiledWritten = 0;
            pruneFiles([join(this.dir, "compiled")], this.compiledLimit, new Set([`${COMPILER}-${hash}.json`]));
        }
    }

    /** The compiled modules down to their limit (as for content: `prune`). */
    pruneCompiled(): void {
        pruneFiles([join(this.dir, "compiled")], this.compiledLimit);
    }

    private path(hash: string): string {
        return join(this.dir, hash.slice(0, 2), hash);
    }

    has(hash: string): boolean {
        return HASH.test(hash) && existsSync(this.path(hash));
    }

    read(hash: string): Buffer | null {
        if (!HASH.test(hash)) return null;
        const p = this.path(hash);
        try {
            const data = readFileSync(p);
            // (Its content is checked, as it's read: the store is only a cache.)
            if (sha256(data) !== hash) {
                unlinkSync(p);
                return null;
            }
            const now = new Date();
            utimesSync(p, now, now);
            return data;
        } catch {
            return null;
        }
    }

    /** Keep `data`, if its hash is `hash`. */
    write(hash: string, data: Buffer): boolean {
        if (!HASH.test(hash) || sha256(data) !== hash) return false;
        const p = this.path(hash);
        if (existsSync(p)) return true;
        mkdirSync(join(this.dir, hash.slice(0, 2)), { recursive: true, mode: 0o700 });
        const tmp = `${p}.${process.pid}.tmp`;
        writeFileSync(tmp, data, { mode: 0o600 });
        renameSync(tmp, p);
        this.written += data.length;
        if (this.written > this.limit / 16) {
            this.written = 0;
            this.prune(new Set([hash]));
        }
        return true;
    }

    /** Down to its limit, what was used longest ago first (but `keep`). */
    prune(keep: Set<string> = new Set()): void {
        const dirs = readdirSync(this.dir).filter((d) => /^[0-9a-f]{2}$/.test(d)).map((d) => join(this.dir, d));
        pruneFiles(dirs, this.limit, keep);
    }
}

/** The files in `dirs` down to `limit` bytes, those used longest ago first (but `keep`, by name). */
function pruneFiles(dirs: string[], limit: number, keep: Set<string> = new Set()): void {
    const files: { p: string; name: string; size: number; t: number }[] = [];
    for (const d of dirs) {
        let names: string[] = [];
        try {
            names = readdirSync(d);
        } catch {
            continue;
        }
        for (const name of names) {
            const p = join(d, name);
            try {
                const st = statSync(p);
                if (st.isFile()) files.push({ p, name, size: st.size, t: st.mtimeMs });
            } catch {}
        }
    }
    let total = files.reduce((n, f) => n + f.size, 0);
    for (const f of files.sort((a, b) => a.t - b.t)) {
        if (total <= limit) break;
        if (keep.has(f.name)) continue;
        try {
            unlinkSync(f.p);
            total -= f.size;
        } catch {}
    }
}

function parseSize(text: string | undefined): number | undefined {
    const m = text?.trim().match(/^(\d+(?:\.\d+)?)\s*([kmgt]?)i?b?$/i);
    if (!m) return undefined;
    return Math.round(Number(m[1]) * 1024 ** " kmgt".indexOf((m[2] || " ").toLowerCase()));
}

// ── What the shell declared ─────────────────────────────────────────────────

interface FileEntry {
    hash: string;
    mimetype: string;
}

interface Library {
    id: string;
    files: Map<string, FileEntry>;
    importMap: Record<string, string>;
}

/** A module, compiled: its precompiled source (plain data), and what its specifiers resolve to. */
/** Endo's module compiler (Babel: megabytes), loaded the first time a module is compiled rather
 *  than with buche's main process. (Built apart, as dist/module-source.cjs: scripts/build.mjs.) */
type EndoModuleSource = typeof import("@endo/module-source");
let moduleSource: Promise<EndoModuleSource> | undefined;
// (That one is CommonJS, whose exports Node can't name: they're its `default`.)
const loadModuleSource = () =>
    (moduleSource ??= import("@endo/module-source").then((m) => (m.ModuleSource ? m : (m as { default: EndoModuleSource }).default)));

export interface ModuleRecord {
    source: Json;
    imports: Record<string, string>;
}

/** A piece of a blob, as the shell sent it. */
interface BlobPiece {
    data: Buffer;
    offset: number;
    /** Its size (a stream: so far), if the shell said. */
    size: number | null;
    mimetype: string;
}

/** The most bytes of a blob one response gathers. */
const BLOB_MAX = 64 << 20;

export type LibRequest = Extract<ToBridge, { t: "lib" }>;
export type LibAnswer = Extract<FromBridge, { t: "lib" }>;

export class Libraries {
    private store: Store;
    private want: (hash: string) => void;
    private problem: (text: string) => void;
    /** By scope (its `$scope` names from the shell's, joined by "/": "" for the shell's own). */
    private scopes = new Map<string, Map<string, Library>>();
    /** An id is bound to its files (declared again with others: refused). */
    private bound = new Map<string, string>();
    private waiting = new Map<string, { ok: (d: Buffer) => void; fail: (e: Error) => void }[]>();
    /** Each scope's token (its libraries are served under it), and back. */
    private tokens = new Map<string, string>();
    private byToken = new Map<string, string>();
    /** Compiled modules, by content hash: the last few used (the store keeps more, on disk). */
    private compiled = new Map<string, Json>();

    /** Blob requests waiting for the shell's answer, by request id. */
    private blobWaits = new Map<string, { ok: (a: BlobPiece) => void; fail: (e: Error) => void }>();
    private blobN = 0;
    private ask: (m: Obj) => void;

    constructor(opts: { store: Store; want: (hash: string) => void; ask?: (m: Obj) => void; problem?: (text: string) => void }) {
        this.store = opts.store;
        this.want = opts.want;
        this.ask = opts.ask ?? (() => {});
        this.problem = opts.problem ?? ((t) => console.error(`buche: ${t}`));
    }

    /** A line from the shell: whether it was for us (a declaration, a file's content). */
    fromShell(m: Json): boolean {
        if (!isObj(m)) return false;
        if (m.type === "library") {
            try {
                this.addLibrary(m);
            } catch (err) {
                this.problem(`library ${JSON.stringify(m.id)}: ${(err as Error).message}`);
            }
            return true;
        }
        if (m.type === "blob") {
            if (typeof m.req === "string") this.blobArrived(m);
            else this.arrived(m);
            return true;
        }
        return false;
    }

    private addLibrary(m: Obj): void {
        const id = m.id;
        if (typeof id !== "string" || !LIB_ID.test(id)) throw new Error("an id is 16 to 63 of [a-z0-9-]");
        if (!isObj(m.files)) throw new Error("no files");
        const files = new Map<string, FileEntry>();
        for (const [path, e] of Object.entries(m.files)) {
            if (!isObj(e) || !validPath(path)) throw new Error(`${JSON.stringify(path)}: not a file of it`);
            const mimetype = typeof e.mimetype === "string" ? e.mimetype : mimeOf(path);
            if (typeof e.content === "string") {
                const data = e.encoding === "base64" ? Buffer.from(e.content, "base64") : Buffer.from(e.content, "utf8");
                const hash = sha256(data);
                if (typeof e.hash === "string" && e.hash !== hash) throw new Error(`${path}: its content isn't its hash`);
                this.store.write(hash, data);
                files.set(path, { hash, mimetype });
            } else if (typeof e.hash === "string" && HASH.test(e.hash)) {
                files.set(path, { hash: e.hash, mimetype });
            } else {
                throw new Error(`${path}: no hash (were its proofs checked? declare libraries through the shell)`);
            }
        }
        const importMap: Record<string, string> = {};
        if (isObj(m.import_map)) {
            for (const [k, v] of Object.entries(m.import_map)) if (typeof v === "string") importMap[k] = v;
        }
        const print = JSON.stringify([[...files].sort(([a], [b]) => (a < b ? -1 : 1)).map(([p, f]) => [p, f.hash, f.mimetype]), importMap]);
        const was = this.bound.get(id);
        if (was !== undefined && was !== print) throw new Error("declared already, with other files (a new id for new files)");
        this.bound.set(id, print);
        const scope = scopeKey(m.scope);
        let libs = this.scopes.get(scope);
        if (!libs) this.scopes.set(scope, (libs = new Map()));
        libs.set(id, { id, files, importMap });
    }

    private arrived(m: Obj): void {
        const hash = typeof m.hash === "string" ? m.hash : "";
        const waits = this.waiting.get(hash);
        this.waiting.delete(hash);
        if (!waits) return;
        let error: string | null = typeof m.error === "string" ? m.error : null;
        let data: Buffer | null = null;
        if (!error && typeof m.content === "string") {
            data = m.encoding === "base64" ? Buffer.from(m.content, "base64") : Buffer.from(m.content, "utf8");
            if (!this.store.write(hash, data)) error = "its content isn't its hash";
        } else if (!error) {
            error = "no content";
        }
        for (const w of waits) error || !data ? w.fail(new Error(error ?? "no content")) : w.ok(data);
    }

    /** A file's content: the store's, else the shell's (asked for). */
    private content(hash: string): Promise<Buffer> {
        const kept = this.store.read(hash);
        if (kept) return Promise.resolve(kept);
        return new Promise((ok, fail) => {
            let waits = this.waiting.get(hash);
            if (!waits) {
                this.waiting.set(hash, (waits = []));
                this.want(hash);
                setTimeout(() => {
                    const still = this.waiting.get(hash);
                    if (!still) return;
                    this.waiting.delete(hash);
                    for (const w of still) w.fail(new Error("the shell didn't send it"));
                }, WANT_MS).unref?.();
            }
            waits.push({ ok, fail });
        });
    }

    /** A blob's bytes, `start..end` (as much as one answer carries, at most), from the shell,
     *  which checks `scope` may have them (blobs: coquille's blob.rs). */
    private blobPiece(scope: string, ref: string, start: number, end: number | null): Promise<BlobPiece> {
        const req = `b${++this.blobN}`;
        return new Promise((ok, fail) => {
            const timer = setTimeout(() => {
                if (this.blobWaits.delete(req)) fail(new Error("the shell didn't answer"));
            }, WANT_MS);
            timer.unref?.();
            this.blobWaits.set(req, { ok: (a) => (clearTimeout(timer), ok(a)), fail: (e) => (clearTimeout(timer), fail(e)) });
            this.ask({ type: "want", hash: ref, range: end === null ? [start] : [start, end], req, scope });
        });
    }

    private blobArrived(m: Obj): void {
        const wait = this.blobWaits.get(String(m.req));
        if (!wait) return;
        this.blobWaits.delete(String(m.req));
        if (typeof m.error === "string") return wait.fail(new Error(m.error));
        if (typeof m.content !== "string" || typeof m.offset !== "number") return wait.fail(new Error("no content"));
        wait.ok({
            data: m.encoding === "base64" ? Buffer.from(m.content, "base64") : Buffer.from(m.content, "utf8"),
            offset: m.offset,
            size: typeof m.size === "number" ? m.size : null,
            mimetype: typeof m.mimetype === "string" ? m.mimetype : "application/octet-stream",
        });
    }

    /** A blob's bytes from `start` to `end` (excluded; null: what one answer carries; "all": up
     *  to its size), in as many answers as it takes, up to BLOB_MAX. */
    async blob(scope: string, ref: string, start: number, end: number | null | "all"): Promise<BlobPiece> {
        if (!BLOB_REF.test(ref)) throw new Error(`${ref}: not a blob`);
        const first = await this.blobPiece(scope, ref, start, end === "all" ? null : end);
        const upTo = end === "all" ? (first.size ?? first.offset + first.data.length) : (end ?? first.offset + first.data.length);
        const want = Math.min(upTo, first.size ?? Infinity, start + BLOB_MAX);
        const parts = [first.data];
        let at = first.offset + first.data.length;
        while (at < want && parts[parts.length - 1].length > 0) {
            const next = await this.blobPiece(scope, ref, at, want);
            parts.push(next.data);
            at = next.offset + next.data.length;
        }
        return { ...first, data: parts.length === 1 ? first.data : Buffer.concat(parts) };
    }

    /** What `/<id>/<file>` is, for a scope (if it may see it). */
    private lookup(scope: string, url: string): { lib: Library; file: FileEntry; path: string } {
        const m = url.match(/^\/([^/]+)\/(.+)$/);
        const lib = m ? this.scopes.get(scope)?.get(m[1]) : undefined;
        const file = m && lib ? lib.files.get(m[2]) : undefined;
        if (!m || !lib || !file) throw new Error(`${url}: not in a library of this scope`);
        return { lib, file, path: m[2] };
    }

    async file(scope: string, url: string): Promise<{ data: Buffer; mimetype: string; importMap: Record<string, string> }> {
        const { file, lib } = this.lookup(scope, normalize(url));
        return { data: await this.content(file.hash), mimetype: file.mimetype, importMap: lib.importMap };
    }

    /** A scope's token: unguessable, its root's name (`http://<token>.localhost:<port>`,
     *  `lib://<token>`). Made once per scope. */
    token(scope: string): string {
        let t = this.tokens.get(scope);
        if (!t) {
            t = randomBytes(16).toString("hex");
            this.tokens.set(scope, t);
            this.byToken.set(t, scope);
        }
        return t;
    }

    /** What a URL under a token is (a file of a library of its scope). */
    serve(token: string, path: string): Promise<{ data: Buffer; mimetype: string; importMap: Record<string, string> }> {
        const scope = this.byToken.get(token);
        if (scope === undefined) return Promise.reject(new Error("no such root"));
        return this.file(scope, path);
    }

    /** What specifier `spec` in module `from` (a URL) means: `./x`, `../x` (from it), `/<id>/x`,
     *  or a bare name, through its library's import map. */
    private resolve(scope: string, spec: string, from: string): string {
        if (spec.startsWith("./") || spec.startsWith("../") || spec.startsWith("/")) {
            return normalize(spec.startsWith("/") ? spec : new URL(spec, `http://x${from}`).pathname);
        }
        const { lib } = this.lookup(scope, from);
        const map = lib.importMap;
        if (map[spec] !== undefined) return normalize(map[spec]);
        // (A prefix, `"d3/": "/<id>/"`, as in an import map.)
        const prefix = Object.keys(map)
            .filter((k) => k.endsWith("/") && spec.startsWith(k))
            .sort((a, b) => b.length - a.length)[0];
        if (prefix !== undefined) return normalize(map[prefix] + spec.slice(prefix.length));
        throw new Error(`${JSON.stringify(spec)} (in ${from}): not a path, nor in its library's import_map`);
    }

    /** A module and all it imports, compiled, for a scope. */
    async graph(scope: string, entry: string): Promise<{ entry: string; modules: Record<string, ModuleRecord> }> {
        const start = normalize(entry);
        const modules: Record<string, ModuleRecord> = {};
        const visit = async (url: string): Promise<void> => {
            if (modules[url]) return;
            const { file } = this.lookup(scope, url);
            const record: ModuleRecord = { source: null, imports: {} };
            modules[url] = record;
            let source = this.compiled.get(file.hash) ?? this.store.readCompiled(file.hash);
            if (source === undefined) {
                const text = (await this.content(file.hash)).toString("utf8");
                const { ModuleSource } = await loadModuleSource();
                try {
                    // (Its own fields are plain data: a precompiled source, for SES.)
                    source = JSON.parse(JSON.stringify({ ...new ModuleSource(text, url) })) as Json;
                } catch (err) {
                    throw new Error(`${url}: ${(err as Error).message}`);
                }
                this.store.writeCompiled(file.hash, source);
            }
            this.remember(file.hash, source);
            record.source = source;
            const specs = [...((source as { imports?: string[] }).imports ?? []), ...reexportsOf(source)];
            for (const spec of new Set(specs)) {
                const target = this.resolve(scope, spec, url);
                this.lookup(scope, target);
                record.imports[spec] = target;
            }
            await Promise.all(Object.values(record.imports).map(visit));
        };
        await visit(start);
        return { entry: start, modules };
    }

    private remember(hash: string, source: Json): void {
        this.compiled.delete(hash);
        this.compiled.set(hash, source);
        while (this.compiled.size > MEMORY_MODULES) this.compiled.delete(this.compiled.keys().next().value as string);
    }

    /** A request from the page, answered. */
    async answer(r: LibRequest): Promise<LibAnswer> {
        const scope = scopeKey(r.scope);
        try {
            if (r.op === "root") return { t: "lib", req: r.req, token: this.token(scope) };
            if (r.op === "serve") {
                const blob = r.path.match(/^\/blob\/([^/]+)$/);
                if (blob) {
                    const owner = this.byToken.get(String(r.token ?? ""));
                    if (owner === undefined) throw new Error("no such root");
                    // (No range: all of it.)
                    const b = r.range ? await this.blob(owner, blob[1], r.range[0], r.range[1] ?? null) : await this.blob(owner, blob[1], 0, "all");
                    return { t: "lib", req: r.req, base64: b.data.toString("base64"), mimetype: b.mimetype, offset: b.offset, ...(b.size !== null ? { size: b.size } : {}), blob: blob[1] };
                }
                const f = await this.serve(String(r.token ?? ""), r.path);
                return { t: "lib", req: r.req, base64: f.data.toString("base64"), mimetype: f.mimetype, importMap: f.importMap };
            }
            if (r.op === "module") {
                const g = await this.graph(scope, r.path);
                return { t: "lib", req: r.req, entry: g.entry, modules: g.modules as unknown as Json };
            }
            const f = await this.file(scope, r.path);
            return /^(text\/|application\/(json|javascript))/.test(f.mimetype) || /\+(xml|json)$/.test(f.mimetype)
                ? { t: "lib", req: r.req, text: f.data.toString("utf8"), mimetype: f.mimetype }
                : { t: "lib", req: r.req, base64: f.data.toString("base64"), mimetype: f.mimetype };
        } catch (err) {
            return { t: "lib", req: r.req, error: (err as Error).message };
        }
    }
}

function reexportsOf(source: Json): string[] {
    const r = (source as { reexports?: unknown })?.reexports;
    return Array.isArray(r) ? r.filter((x): x is string => typeof x === "string") : [];
}

function scopeKey(scope: unknown): string {
    return Array.isArray(scope) ? scope.filter((s): s is string => typeof s === "string").join("/") : "";
}

/** A file's path in its library: relative, plain segments. */
function validPath(path: string): boolean {
    return path.length > 0 && path.length < 512 && path.split("/").every((s) => s !== "" && s !== "." && s !== "..") && !path.includes("\\");
}

/** `/a/./b/../c` -> `/a/c` (never above the root). */
function normalize(url: string): string {
    return new URL(url, "http://x/").pathname.replace(/\/+/g, "/");
}

const MIME: Record<string, string> = {
    js: "text/javascript", mjs: "text/javascript", css: "text/css", json: "application/json", html: "text/html",
    svg: "image/svg+xml", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp",
    woff: "font/woff", woff2: "font/woff2", ttf: "font/ttf", txt: "text/plain", wasm: "application/wasm",
};

function mimeOf(path: string): string {
    return MIME[path.split(".").pop()?.toLowerCase() ?? ""] ?? "application/octet-stream";
}

// ── Serving a scope's root ──────────────────────────────────────────────────

/** A scope's token in a URL's host: `<token>.localhost[:port]` (web), `<token>` (`lib://`). */
export const TOKEN_HOST = /^([0-9a-f]{32})(?:\.localhost)?(?::\d+)?$/i;

/** The policy of what's served under a root: that root (the scope's libraries), what a document
 *  makes itself (`blob:`, `data:`), nothing else (no network). */
export function rootPolicy(root: string): string {
    return [
        `default-src ${root}`,
        `script-src ${root} 'unsafe-inline' 'unsafe-eval' blob: data:`,
        `style-src ${root} 'unsafe-inline' blob: data:`,
        `img-src ${root} blob: data:`,
        `font-src ${root} blob: data:`,
        `media-src ${root} blob: data:`,
        `connect-src ${root} blob: data:`,
        `worker-src ${root} blob:`,
        `frame-src ${root} blob: data:`,
        "form-action 'none'",
        "base-uri 'none'",
    ].join("; ");
}

/** The response for a `serve` answer, under `root`: its policy, readable from an opaque origin
 *  (a sandboxed frame), and, for a document, the prelude (`window.buche`: natives/prelude.ts) and
 *  its library's import map, first in it. */
export function rootResponse(a: LibAnswer, root: string, path = "", opts: { ranged?: boolean } = {}): { status: number; headers: Record<string, string>; body: Buffer } {
    if (a.error !== undefined || a.base64 === undefined) {
        return {
            status: 404,
            headers: { "content-type": "text/plain; charset=utf-8", "content-security-policy": rootPolicy(root), "access-control-allow-origin": "*" },
            body: Buffer.from("not found\n"),
        };
    }
    let body = Buffer.from(a.base64, "base64");
    let type = a.mimetype ?? "application/octet-stream";
    if (a.blob !== undefined) return blobResponse(a, body, root, opts);
    // (Modules load only as JavaScript: a `.js` declared as something vague is.)
    if (/\.m?js$/.test(path) && /^(application\/octet-stream|text\/plain)/.test(type)) type = "text/javascript";
    if (/^text\/html/i.test(type)) {
        const map = a.importMap && Object.keys(a.importMap).length ? `<script type="importmap">${JSON.stringify({ imports: a.importMap }).replace(/</g, "\\u003c")}</script>` : "";
        const head = `${map}<script>(${prelude.toString()})();</script>`;
        let html = body.toString("utf8");
        const at = html.search(/<head[^>]*>/i);
        html = at >= 0 ? html.replace(/<head[^>]*>/i, (m) => m + head) : head + html;
        body = Buffer.from(html, "utf8");
        if (!/charset/i.test(type)) type += "; charset=utf-8";
    }
    return {
        status: 200,
        headers: {
            "content-type": type,
            "content-security-policy": rootPolicy(root),
            "access-control-allow-origin": "*",
            "cross-origin-resource-policy": "cross-origin",
            "x-content-type-options": "nosniff",
            "referrer-policy": "no-referrer",
            // (An id is bound to its files: what's under it never changes.)
            "cache-control": "private, max-age=31536000, immutable",
        },
        body,
    };
}

/** A blob's bytes: for an HTTP `Range` (`ranged`: a `<video>` reading its file), a partial
 *  response, with where they are in it; for a URL's `?range=` (an `<img>` showing one frame of a
 *  stream), or no range, the bytes as a whole. A blob by hash or file never changes (a file changed is another reference); a stream's do (more
 *  of them), so it isn't cached. */
function blobResponse(a: LibAnswer, body: Buffer, root: string, opts: { ranged?: boolean }) {
    const headers: Record<string, string> = {
        "content-type": a.mimetype ?? "application/octet-stream",
        "content-security-policy": rootPolicy(root),
        "access-control-allow-origin": "*",
        "cross-origin-resource-policy": "cross-origin",
        "x-content-type-options": "nosniff",
        "accept-ranges": "bytes",
        // (A frame reading ranges itself (fetch) sees where they are.)
        "access-control-expose-headers": "content-range, accept-ranges, content-length",
        "cache-control": !a.blob?.startsWith("stream-") ? "private, max-age=31536000, immutable" : "no-store",
        // (Without it, Electron's protocol handler doesn't take a 206 as one a <video> can seek
        // in: its seekable range stays empty, and a seek snaps back to the start. Node's server
        // adds it itself.)
        "content-length": String(body.length),
    };
    if (!opts.ranged) return { status: 200, headers, body };
    const start = a.offset ?? 0;
    headers["content-range"] = `bytes ${start}-${start + body.length - 1}/${a.size ?? "*"}`;
    return { status: 206, headers, body };
}

/** A request's byte range: an HTTP `Range` header (`bytes=N-M`, `bytes=N-`: one range), else a
 *  URL's `?range=N-M` (both ends included, as HTTP's), as [start, end) (end null: open). */
export function requestRange(header: string | null | undefined, query: string | null | undefined): { range: [number, number | null]; ranged: boolean } | null {
    const h = header?.match(/^bytes=(\d+)-(\d*)$/);
    if (h) return { range: [Number(h[1]), h[2] === "" ? null : Number(h[2]) + 1], ranged: true };
    const q = query?.match(/^(\d+)-(\d+)$/);
    if (q) return { range: [Number(q[1]), Number(q[2]) + 1], ranged: false };
    return null;
}

/** Requests of the server's own on a link (to serve a root), apart from the page's: their
 *  answers are taken off the link's messages (`take`) before they go to the page. */
export class LibClient {
    private link: Link;
    private n = 0;
    private waits = new Map<string, (a: LibAnswer) => void>();

    constructor(link: Link) {
        this.link = link;
    }

    /** Whether `m` answers one of ours (then it's ours, not the page's). */
    take(m: FromBridge): boolean {
        if (m.t !== "lib" || typeof m.req !== "string") return false;
        const wait = this.waits.get(m.req);
        if (!wait) return false;
        this.waits.delete(m.req);
        wait(m);
        return true;
    }

    request(r: Omit<LibRequest, "t" | "req">, ms = 20_000): Promise<LibAnswer> {
        const req = `s${++this.n}`;
        return new Promise((ok) => {
            const timer = setTimeout(() => {
                this.waits.delete(req);
                ok({ t: "lib", req, error: "no answer" });
            }, ms);
            this.waits.set(req, (a) => {
                clearTimeout(timer);
                ok(a);
            });
            this.link.send({ t: "lib", req, ...r } as LibRequest);
        });
    }
}

/** How much of a blob each request for more of a streamed response asks for. */
const PIECE = 4 << 20;

/** A root's response: its body whole, or (a blob's range, `<video>` reading its file) bytes
 *  fetched as they are read. */
export type RootResponse = { status: number; headers: Record<string, string>; body: Buffer | AsyncGenerator<Buffer> };

/** Serve `token`'s `path` from whichever of `clients` (windows' links) knows it.
 *
 *  A blob's HTTP range is answered with all its bytes, to its end (or the range's), in pieces
 *  fetched as they are read: what the page reads next. (Not with one piece, short of what was
 *  asked, as HTTP allows: Chromium's media cache then takes the whole file as had, and a
 *  `<video>` plays what came, then jumps to its end.) A reader done with it (a seek) stops it:
 *  nothing more is fetched. */
export async function serveRoot(clients: Iterable<LibClient>, token: string, path: string, root: string, range: { range: [number, number | null]; ranged: boolean } | null = null): Promise<RootResponse> {
    const ask = (c: LibClient, r: [number, number | null] | null) => c.request({ op: "serve", token, path, ...(r ? { range: r } : {}) });
    const first: [number, number | null] | null = range?.ranged ? [range.range[0], Math.min(range.range[1] ?? Infinity, range.range[0] + PIECE)] : (range?.range ?? null);
    if (first && first[1] === Infinity) first[1] = null;
    const list = [...clients];
    const answers = await Promise.all(list.map((c) => ask(c, first)));
    const at = answers.findIndex((a) => a.error === undefined);
    const found = answers[at] ?? answers.find((a) => a.error !== "no such root") ?? { t: "lib" as const, req: "", error: "no such root" };
    const r: RootResponse = rootResponse(found, root, path, { ranged: !!range?.ranged });
    if (!range?.ranged || at < 0 || found.blob === undefined || found.blob.startsWith("stream-") || typeof found.size !== "number") return r;
    const body = r.body as Buffer;
    const start = found.offset ?? range.range[0];
    const end = Math.min(range.range[1] ?? found.size, found.size);
    if (start + body.length >= end) return r;
    const client = list[at];
    r.headers["content-length"] = String(end - start);
    r.headers["content-range"] = `bytes ${start}-${end - 1}/${found.size}`;
    r.body = (async function* () {
        yield body;
        let next = start + body.length;
        while (next < end) {
            const a = await ask(client, [next, Math.min(end, next + PIECE)]);
            const data = a.error === undefined && a.base64 !== undefined ? Buffer.from(a.base64, "base64") : null;
            if (!data?.length || a.offset !== next) throw new Error(`${path}: ${a.error ?? "no bytes"} at ${next}`);
            next += data.length;
            yield data;
        }
    })();
    return r;
}

// ── On the bridge ───────────────────────────────────────────────────────────

/** A shell's link, with its libraries kept here: declarations and contents taken off its lines,
 *  the page's requests answered (`{t: "lib"}`). Around the bridge: a window's own shell, or a
 *  session's (in its server). */
export class LibraryLink implements Link {
    readonly inner: Link;
    readonly libraries: Libraries;
    private listeners: ((m: FromBridge) => void)[] = [];

    constructor(inner: Link, store: Store = defaultStore()) {
        this.inner = inner;
        this.libraries = new Libraries({
            store,
            want: (hash) => inner.send({ t: "line", m: { type: "want", hash } }),
            ask: (m) => inner.send({ t: "line", m }),
            problem: (text) => this.emit({ t: "problem", text: `library: ${text}` }),
        });
        inner.onMessage((m) => {
            if (m.t === "line" && this.libraries.fromShell(m.m)) return;
            this.emit(m);
        });
    }

    private emit(m: FromBridge): void {
        for (const fn of this.listeners) fn(m);
    }

    onMessage(fn: (m: FromBridge) => void): void {
        this.listeners.push(fn);
    }

    onExit(fn: () => void): void {
        this.inner.onExit(fn);
    }

    send(m: ToBridge): void {
        if (m.t === "lib") {
            void this.libraries.answer(m).then((a) => this.emit(a));
            return;
        }
        this.inner.send(m);
    }

    close(): void {
        this.inner.close();
    }
}

let shared: Store | null = null;
export function defaultStore(): Store {
    shared ??= new Store();
    return shared;
}
