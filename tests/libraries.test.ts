import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Libraries, Store } from "../src/server/libraries.ts";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const ID = "lib-aaaaaaaaaaaaaaaa";
const D3 = "d3-bbbbbbbbbbbbbbbbbb";

/** Libraries with a fresh store, and a shell holding `files` (by hash), answering wants. */
function setup(held: Record<string, string> = {}) {
    const store = new Store(mkdtempSync(join(tmpdir(), "buche-lib-")));
    const wanted: string[] = [];
    const problems: string[] = [];
    const libs: Libraries = new Libraries({
        store,
        want: (hash) => {
            wanted.push(hash);
            const text = Object.values(held).find((t) => sha(t) === hash);
            queueMicrotask(() => libs.fromShell(text === undefined ? { type: "blob", hash, error: "gone" } : { type: "blob", hash, content: Buffer.from(text).toString("base64"), encoding: "base64" }));
        },
        problem: (t) => problems.push(t),
    });
    return { libs, store, wanted, problems };
}

const util = "export const twice = (x) => x * 2;";
const main = `import { twice } from "./util.js"; import { scale } from "d3-scale"; export default (n) => scale(twice(n));`;
const scale = "export const scale = (x) => x + 1;";

test("a module and what it imports: compiled, each with what its specifiers resolve to", async () => {
    const { libs, wanted } = setup({ util, scale });
    libs.fromShell({
        type: "library", id: ID, scope: ["4:ui"],
        files: { "main.js": { content: main, mimetype: "text/javascript" }, "util.js": { hash: sha(util), mimetype: "text/javascript" } },
        import_map: { "d3-scale": `/${D3}/scale.js` },
    });
    libs.fromShell({ type: "library", id: D3, scope: ["4:ui"], files: { "scale.js": { hash: sha(scale), mimetype: "text/javascript" } } });
    const g = await libs.graph("4:ui", `/${ID}/main.js`);
    assert.equal(g.entry, `/${ID}/main.js`);
    assert.deepEqual(Object.keys(g.modules).sort(), [`/${D3}/scale.js`, `/${ID}/main.js`, `/${ID}/util.js`]);
    assert.deepEqual(g.modules[`/${ID}/main.js`].imports, { "./util.js": `/${ID}/util.js`, "d3-scale": `/${D3}/scale.js` });
    assert.equal(typeof (g.modules[`/${ID}/util.js`].source as { __syncModuleProgram__: unknown }).__syncModuleProgram__, "string");
    // (The inline file was kept as it came; the others asked for, once each.)
    assert.deepEqual(wanted.sort(), [sha(scale), sha(util)].sort());
    await libs.graph("4:ui", `/${ID}/main.js`);
    assert.equal(wanted.length, 2);
});

test("a scope sees only the libraries declared to it; paths stay in them", async () => {
    const { libs } = setup({ util });
    libs.fromShell({ type: "library", id: ID, scope: ["4:ui"], files: { "util.js": { hash: sha(util), mimetype: "text/javascript" }, "a.css": { content: "b{}", mimetype: "text/css" } } });
    assert.equal((await libs.file("4:ui", `/${ID}/a.css`)).data.toString(), "b{}");
    await assert.rejects(libs.file("5:ui", `/${ID}/a.css`), /not in a library of this scope/);
    await assert.rejects(libs.file("", `/${ID}/a.css`), /not in a library of this scope/);
    await assert.rejects(libs.file("4:ui", `/${ID}/../${ID}/nope.css`), /not in a library/);
    // (A module importing what isn't visible: refused, whatever it names.)
    libs.fromShell({ type: "library", id: D3, scope: ["4:ui"], files: { "x.js": { content: `import "/${ID}/util.js"; import "/other-cccccccccccccccc/y.js";`, mimetype: "text/javascript" } } });
    await assert.rejects(libs.graph("4:ui", `/${D3}/x.js`), /other-cccccccccccccccc\/y\.js: not in a library of this scope/);
    await assert.rejects(libs.graph("4:ui", `/${D3}/missing.js`), /not in a library/);
});

test("ids: bound to their files; malformed declarations refused; bare names need the import map", async () => {
    const { libs, problems } = setup();
    libs.fromShell({ type: "library", id: ID, files: { "a.js": { content: "export const a = 1;", mimetype: "text/javascript" } } });
    libs.fromShell({ type: "library", id: ID, files: { "a.js": { content: "export const a = 2;", mimetype: "text/javascript" } } });
    libs.fromShell({ type: "library", id: "short", files: {} });
    libs.fromShell({ type: "library", id: D3, files: { "x.js": { file: "/etc/passwd", proof: "00" } } });
    libs.fromShell({ type: "library", id: "e-dddddddddddddddd", files: { "../x.js": { content: "", mimetype: "text/plain" } } });
    assert.equal(problems.length, 4);
    assert.match(problems[0], /other files/);
    assert.match(problems[2], /no hash/);
    libs.fromShell({ type: "library", id: D3, files: { "x.js": { content: `import "lodash";`, mimetype: "text/javascript" } } });
    await assert.rejects(libs.graph("", `/${D3}/x.js`), /"lodash".*import_map/);
    // (A blob that isn't its hash: not kept, and the wait fails.)
    const { libs: l2 } = setup();
    l2.fromShell({ type: "library", id: ID, files: { "a.js": { hash: sha("real"), mimetype: "text/javascript" } } });
    const pending = l2.file("", `/${ID}/a.js`);
    await assert.rejects(pending, /gone/);
});

test("the store: content by hash, checked as it's read; pruned to its limit, oldest first", async () => {
    const store = new Store(mkdtempSync(join(tmpdir(), "buche-store-")), 10);
    assert.equal(store.write(sha("x"), Buffer.from("y")), false);
    assert.equal(store.write(sha("hello"), Buffer.from("hello")), true);
    assert.equal(store.read(sha("hello"))?.toString(), "hello");
    store.write(sha("world!!"), Buffer.from("world!!"));
    store.prune();
    assert.equal(store.has(sha("hello")), false);
    assert.equal(store.has(sha("world!!")), true);
});

test("compiled modules: kept on disk (another connection reuses them), under a cap of their own", async () => {
    const dir = mkdtempSync(join(tmpdir(), "buche-compiled-"));
    const decl = { type: "library", id: ID, files: { "a.js": { content: "export const a = 1;", mimetype: "text/javascript" } } };
    const a = new Libraries({ store: new Store(dir), want: () => {} });
    a.fromShell(decl);
    await a.graph("", `/${ID}/a.js`);
    const { readdirSync, statSync } = await import("node:fs");
    const compiled = readdirSync(join(dir, "compiled"));
    assert.equal(compiled.length, 1);
    assert.match(compiled[0], new RegExp(`^endo-module-source-[\\d.]+-${sha("export const a = 1;")}\\.json$`));
    // (Another connection: compiled from the disk, not again: a corrupt source would show it.)
    const b = new Libraries({ store: new Store(dir), want: () => {} });
    b.fromShell(decl);
    const { writeFileSync } = await import("node:fs");
    writeFileSync(join(dir, "compiled", compiled[0]), JSON.stringify({ imports: [], marker: "from disk" }));
    assert.equal(((await b.graph("", `/${ID}/a.js`)).modules[`/${ID}/a.js`].source as { marker?: string }).marker, "from disk");
    // (Capped: a store whose compiled modules may take 10 bytes keeps none past it.)
    const small = new Store(mkdtempSync(join(tmpdir(), "buche-compiled-")), undefined, 10);
    small.writeCompiled(sha("x"), { big: "y".repeat(100) });
    small.writeCompiled(sha("z"), { big: "y".repeat(100) });
    small.pruneCompiled();
    assert.equal(readdirSync(join(small.dir, "compiled")).length, 0);
    assert.ok(statSync(join(small.dir, "compiled")).isDirectory());
});

test("roots: a token per scope, serving only its libraries; responses with their policy, and the prelude in documents", async () => {
    const { rootResponse } = await import("../src/server/libraries.ts");
    const { libs } = setup();
    libs.fromShell({ type: "library", id: ID, scope: ["4:ui"], import_map: { x: `/${ID}/a.js` }, files: { "index.html": { content: "<html><head><title>t</title></head><body>hi</body></html>", mimetype: "text/html" }, "a.js": { content: "export {};", mimetype: "text/javascript" } } });
    libs.fromShell({ type: "library", id: D3, scope: ["5:ui"], files: { "b.js": { content: "export {};", mimetype: "text/javascript" } } });
    const t4 = (await libs.answer({ t: "lib", req: 1, op: "root", scope: ["4:ui"], path: "" })).token!;
    const t5 = (await libs.answer({ t: "lib", req: 2, op: "root", scope: ["5:ui"], path: "" })).token!;
    assert.match(t4, /^[0-9a-f]{32}$/);
    assert.notEqual(t4, t5);
    assert.equal((await libs.answer({ t: "lib", req: 3, op: "root", scope: ["4:ui"], path: "" })).token, t4);
    const doc = await libs.answer({ t: "lib", req: 4, op: "serve", token: t4, path: `/${ID}/index.html` });
    assert.equal((await libs.answer({ t: "lib", req: 5, op: "serve", token: t4, path: `/${D3}/b.js` })).error?.includes("not in a library"), true);
    assert.equal((await libs.answer({ t: "lib", req: 6, op: "serve", token: "f".repeat(32), path: `/${ID}/a.js` })).error, "no such root");
    const root = `http://${t4}.localhost:9`;
    const r = rootResponse(doc, root, `/${ID}/index.html`);
    assert.equal(r.status, 200);
    assert.match(r.headers["content-security-policy"], new RegExp(`^default-src ${root.replace(/\./g, "\\.")}; `));
    assert.doesNotMatch(r.headers["content-security-policy"], /\*/);
    assert.equal(r.headers["access-control-allow-origin"], "*");
    const html = r.body.toString();
    assert.match(html, /^<html><head><script type="importmap">\{"imports":\{"x":"\/lib-a+\/a\.js"\}\}<\/script><script>\(function prelude/);
    assert.equal(rootResponse({ t: "lib", req: 0, error: "no such root" }, root).status, 404);
});

test("blobs: bytes by range, from the shell (asked with the scope), gathered over answers; responses for <video> ranges and <img> URLs", async () => {
    const { requestRange, rootResponse } = await import("../src/server/libraries.ts");
    const content = Buffer.from("abcdefghijklmnopqrstuvwxyz");
    const ref = `sha256:${sha(content.toString())}`;
    const asked: { scope: unknown; range: unknown }[] = [];
    const libs: Libraries = new Libraries({
        store: new Store(mkdtempSync(join(tmpdir(), "buche-blob-"))),
        want: () => {},
        // (A shell that answers at most 5 bytes at a time, and only to scope 4:ui.)
        ask: (m) => {
            asked.push({ scope: m.scope, range: m.range });
            const [start, end] = m.range as number[];
            const answer: Record<string, string | number> = m.scope !== "4:ui" ? { error: "no blob for this scope" } : {
                offset: start, size: content.length, mimetype: "text/plain", encoding: "base64",
                content: content.subarray(start, Math.min(end ?? start + 5, start + 5, content.length)).toString("base64"),
            };
            queueMicrotask(() => libs.fromShell({ type: "blob", req: m.req, hash: ref, ...answer }));
        },
    });
    const token = (await libs.answer({ t: "lib", req: 1, op: "root", scope: ["4:ui"], path: "" })).token!;
    const part = await libs.answer({ t: "lib", req: 2, op: "serve", token, path: `/blob/${ref}`, range: [2, 14] });
    assert.equal(Buffer.from(part.base64!, "base64").toString(), "cdefghijklmn");
    assert.deepEqual([part.offset, part.size, part.mimetype, part.blob], [2, 26, "text/plain", ref]);
    assert.ok(asked.every((a) => a.scope === "4:ui"));
    assert.ok(asked.length >= 3, "gathered over several answers");
    // (No range: all of it.)
    const all = await libs.answer({ t: "lib", req: 3, op: "serve", token, path: `/blob/${ref}` });
    assert.equal(Buffer.from(all.base64!, "base64").toString(), content.toString());
    // (Another scope: refused by the shell; not a blob reference: refused here.)
    const other = (await libs.answer({ t: "lib", req: 4, op: "root", scope: ["5:ui"], path: "" })).token!;
    assert.match((await libs.answer({ t: "lib", req: 5, op: "serve", token: other, path: `/blob/${ref}`, range: [0, 4] })).error ?? "", /scope/);
    assert.match((await libs.answer({ t: "lib", req: 6, op: "serve", token, path: "/blob/../../etc", range: [0, 4] })).error ?? "", /not a blob|not in a library/);
    // Ranges: HTTP's (a <video>: a partial response), a URL's (an <img>: the bytes, whole).
    assert.deepEqual(requestRange("bytes=5-9", null), { range: [5, 10], ranged: true });
    assert.deepEqual(requestRange("bytes=5-", null), { range: [5, null], ranged: true });
    assert.deepEqual(requestRange(null, "4-9"), { range: [4, 10], ranged: false });
    assert.equal(requestRange(null, null), null);
    const ranged = rootResponse(part, "http://x.localhost", `/blob/${ref}`, { ranged: true });
    assert.equal(ranged.status, 206);
    assert.equal(ranged.headers["content-range"], "bytes 2-13/26");
    // (Electron's protocol handler needs it for a <video> to seek.)
    assert.equal(ranged.headers["content-length"], "12");
    assert.match(ranged.headers["cache-control"], /immutable/);
    const stream = rootResponse({ ...part, blob: "stream-" + "a".repeat(32) }, "http://x.localhost", "", {});
    assert.deepEqual([stream.status, stream.headers["cache-control"]], [200, "no-store"]);
});
