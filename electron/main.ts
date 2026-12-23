// Electron's main process: buche's windows, each with its shell. The bridge (src/server/
// bridge.ts) spawns the shell with its channel on fd 3 ($BUCHE_CHANNEL) and relays its lines to the page
// (dist/index.html), where the protocol is handled (src/page/session.ts).
//
// Started by bin/buche: `electron dist/electron/main.cjs`, with the options in $BUCHE_ELECTRON
// (JSON: {command, cwd, devtools, session}). Cmd+N opens another window, with another shell.

import { spawnSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir, tmpdir, userInfo } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, protocol, session as sessions, systemPreferences, webContents, type WebContents } from "electron";
import type { Link } from "../src/server/bridge.ts";
import { shellCommand, windowConfig } from "../src/server/config.ts";
import { LibClient, requestRange, serveRoot, TOKEN_HOST } from "../src/server/libraries.ts";
import { openLink } from "../src/server/session.ts";

interface Options {
    command?: string;
    cwd?: string;
    devtools?: boolean;
    /** A session to show (started if there is none): closing the window leaves it running. */
    session?: string;
    /** Look for a newer release of the configuration's shell (src/server/config.ts). */
    update?: boolean;
    /** bin/buche's pid, if it started this process: options left over from further up (a
     *  process that started the packaged app with them in its environment) aren't for it.
     *  (Without it, as tests pass them: taken.) */
    parent?: number;
}

// (A write to a peer that's gone (a shell, a session, the terminal buche was started from, as it
// all closes) fails with EPIPE: nothing to say about it, no dialog. Not even on stderr, which may
// be what's gone. Its stack goes to a file, to find where it came from.)
process.on("uncaughtException", (err: NodeJS.ErrnoException) => {
    if (err?.code === "EPIPE") {
        try {
            appendFileSync(join(tmpdir(), "buche-epipe.log"), `${new Date().toISOString()} ${err.stack}\n`);
        } catch {}
        return;
    }
    try {
        process.stderr.write(`buche (main): ${err?.stack ?? err}\n`);
    } catch {}
    dialog.showErrorBox("A JavaScript error occurred in the main process", String(err?.stack ?? err));
});

/** The options bin/buche (or a test) hands over. */
function launcherOptions(): Options | undefined {
    const json = process.env.BUCHE_ELECTRON;
    delete process.env.BUCHE_ELECTRON; // (Not for the shells started here.)
    const opts = json ? (JSON.parse(json) as Options) : undefined;
    return opts && (opts.parent === undefined || opts.parent === process.ppid) ? opts : undefined;
}

/** The packaged app's options, from its command line (bin/buche's: -c, -d, -s, --devtools).
 *  Lenient: Electron and the desktop may add flags of their own. */
function argvOptions(): Options {
    const { values } = parseArgs({
        args: process.argv.slice(app.isPackaged ? 1 : 2),
        strict: false,
        allowPositionals: true,
        options: {
            command: { type: "string", short: "c" },
            dir: { type: "string", short: "d" },
            session: { type: "string", short: "s" },
            devtools: { type: "boolean" },
            update: { type: "boolean" },
        },
    });
    const str = (v: unknown) => (typeof v === "string" ? v : undefined);
    const dir = str(values.dir);
    return {
        ...(str(values.command) ? { command: str(values.command) } : {}),
        ...(dir ? { cwd: resolve(dir) } : {}),
        ...(str(values.session) ? { session: str(values.session) } : {}),
        devtools: values.devtools === true,
        update: values.update === true,
    };
}

/** The PATH of the user's login shell. Started from the Dock, Finder or a desktop launcher, the app
 *  gets the session's bare PATH (on macOS, launchd's /usr/bin:/bin:/usr/sbin:/sbin), without what
 *  the shell's startup files add, where `cq` may be. Interactive too, since PATH is often set in
 *  ~/.zshrc or config.fish; the marker skips whatever those print. */
function loginShellPath(): string | undefined {
    const shell = process.env.SHELL || userInfo().shell || "/bin/sh";
    const marker = "__BUCHE_ENV__";
    const result = spawnSync(shell, ["-i", "-l", "-c", `echo ${marker}; env`], {
        encoding: "utf8",
        timeout: 5000,
        stdio: ["ignore", "pipe", "ignore"],
    });
    const line = result.stdout?.split(marker)[1]?.split("\n").find((l) => l.startsWith("PATH="));
    return line?.slice("PATH=".length);
}

const fromLauncher = launcherOptions();
const options: Options = fromLauncher ?? argvOptions();
// (Not started from a terminal: the shell's PATH, and the home directory rather than /.)
if (!fromLauncher && !process.stdout.isTTY) {
    const path = loginShellPath();
    if (path) process.env.PATH = path;
}
if (!options.cwd && process.cwd() === "/") options.cwd = homedir();
/** The shell's command line (-c, $BUCHE_SHELL or the configuration's): set once the app is ready. */
let command = "";
const bridges = new Map<number, Link>();
/** Each window's link, for its libraries (a scope's root: `lib://<token>/...`). */
const clients = new Map<number, LibClient>();

// (Scopes' roots: `lib://<token>/<id>/<path>`, their libraries' files (src/server/libraries.ts).
// A standard scheme (hierarchical: relative URLs work), fetchable and CORS-able (module scripts
// from a sandboxed frame are cross-origin), secure like https.)
// (The window's page: `buche://app/`, served below, rather than a file: on macOS, Electron waits
// about a second before it starts loading a file:// page, even an empty one.)
protocol.registerSchemesAsPrivileged([
    { scheme: "lib", privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
    { scheme: "buche", privileges: { standard: true, secure: true, supportFetchAPI: true, codeCache: true } },
]);
const PAGE_URL = "buche://app/index.html";
const PAGE_FILES: Record<string, { name: string; type: string }> = {
    [PAGE_URL]: { name: "index.html", type: "text/html; charset=utf-8" },
    "buche://app/page.js": { name: "page.js", type: "text/javascript; charset=utf-8" },
};

/** A window's link: its own shell, or the session's (started if need be, by Electron as Node). */
function linkFor(session: boolean): Promise<Link> {
    return openLink({
        command,
        ...(options.cwd ? { cwd: options.cwd } : {}),
        ...(session && options.session ? { session: options.session } : {}),
        // (Packaged, outside the archive: electron-builder.yml's asarUnpack.)
        daemon: join(__dirname, "..", "session.mjs").replace(/app\.asar(?=[\\/])/, "app.asar.unpacked"),
        node: { path: process.execPath, env: { ELECTRON_RUN_AS_NODE: "1" } },
    });
}

/** The app icon (assets/buche.png, copied next to this bundle by the build). */
let icon: Electron.NativeImage | undefined;
function appIcon(): Electron.NativeImage {
    return (icon ??= nativeImage.createFromPath(join(__dirname, "buche.png")));
}

/** How long a new window may stay hidden, waiting for its page to draw the shell's state ("drawn",
 *  from the preload): from when the page can be shown at all; from its creation, whatever (ms). */
const SHOW_EMPTY_AFTER = 1000;
const SHOW_AFTER = 3000;
/** Each hidden window's way to be shown, by its page (webContents' id). */
const shows = new Map<number, () => void>();
ipcMain.on("drawn", (e) => shows.get(e.sender.id)?.());

/** A window: the session's (the first one, with --session: it takes it), or a shell of its own
 *  (Cmd+N: a second window on the session would take it from the first). */
async function open(session = true): Promise<void> {
    const win = new BrowserWindow({
        width: 1000,
        height: 720,
        backgroundColor: "#15171b",
        title: "buche",
        icon: appIcon(),
        // (Shown once its page has drawn: not an empty frame first. At the latest after SHOW_AFTER.)
        show: false,
        webPreferences: { preload: join(__dirname, "preload.cjs"), contextIsolation: true, sandbox: false, webviewTag: true },
    });
    guardWindow(win.webContents);
    guardQuit(win.webContents, win.webContents);
    win.on("blur", () => quitHold?.cancel());
    const show = () => !win.isDestroyed() && !win.isVisible() && win.show();
    shows.set(win.webContents.id, show);
    // (A shell slow to say anything: its page, empty, after a while.)
    win.once("ready-to-show", () => setTimeout(show, SHOW_EMPTY_AFTER));
    setTimeout(show, SHOW_AFTER);
    const id = win.webContents.id;
    let bridge: Link;
    try {
        bridge = await linkFor(session);
    } catch (err) {
        dialog.showErrorBox("buche", String(err));
        win.close();
        return;
    }
    bridges.set(id, bridge);
    const client = new LibClient(bridge);
    clients.set(id, client);
    // (Until the page is up, what comes is kept for it: a session replays at once.)
    let ready = false;
    // (The configuration first: read again for each window.)
    const early: unknown[] = [{ t: "config", ...windowConfig() }];
    win.webContents.once("did-finish-load", () => {
        ready = true;
        for (const m of early.splice(0)) if (!win.isDestroyed()) win.webContents.send("bridge", m);
    });
    bridge.onMessage((m) => {
        if (client.take(m)) return;
        if (win.isDestroyed()) return;
        if (ready) win.webContents.send("bridge", m);
        else early.push(m);
    });
    // (The shell is done, or the session: so is its window.)
    bridge.onExit(() => !win.isDestroyed() && win.close());
    win.on("closed", () => {
        bridge.close();
        bridges.delete(id);
        clients.delete(id);
        shows.delete(id);
        for (const [name, w] of wires) if (w?.owner === id) releaseWire(name);
    });
    void win.loadURL(PAGE_URL);
    if (options.devtools) win.webContents.openDevTools({ mode: "detach" });
}

ipcMain.on("bridge", (e, m) => bridges.get(e.sender.id)?.send(m));

/** Web pages only (and blank). */
const isWeb = (url: string) => /^https?:\/\//i.test(url) || url === "about:blank";

/** The window's page goes nowhere (a link in it is the page's to open, as a webpage tab:
 *  src/host/links.ts) and opens no windows. Its webviews (`buche:webpage`: src/natives/
 *  webpage.ts) are web pages and nothing else: no Node, sandboxed, isolated, in their session,
 *  with the guest preload that hands buche's keys over, whatever the page asked for. */
function guardWindow(contents: WebContents): void {
    contents.on("will-navigate", (e) => e.preventDefault());
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    contents.on("will-attach-webview", (e, prefs, params) => {
        // (Its partition, though, is kept: it's the session it's in (checked below). Without it,
        // the default session: no permissions refused, no wire.)
        const partition = params.partition ?? "";
        for (const k of Object.keys(prefs)) delete (prefs as Record<string, unknown>)[k];
        Object.assign(prefs, {
            partition,
            preload: join(__dirname, "webview-preload.cjs"),
            nodeIntegration: false,
            nodeIntegrationInSubFrames: false,
            contextIsolation: true,
            sandbox: true,
            webSecurity: true,
            allowRunningInsecureContent: false,
        });
        const allowed = partition === WEB_PARTITION || wires.get(partition)?.owner === contents.id;
        if (!allowed || !isWeb(params.src ?? "about:blank")) e.preventDefault();
    });
}

const WEB_PARTITION = "persist:buche-web";

/** A webview's contents: http(s) only; new windows (a middle click, a Mod+click, a link to a new
 *  window) go to the page that holds it, which opens them as tabs (by `disposition`). */
function guardWebview(contents: WebContents): void {
    const deny = (e: { preventDefault(): void }, url: string) => !isWeb(url) && e.preventDefault();
    contents.on("will-navigate", deny);
    contents.on("will-redirect", deny);
    contents.setWindowOpenHandler(({ url, disposition }) => {
        const host = contents.hostWebContents;
        if (host && !host.isDestroyed() && isWeb(url)) host.send("webview-open", { id: contents.id, url, disposition });
        return { action: "deny" };
    });
}

// ── Wired webpages (`buche:webpage` with `wire: true`: src/natives/webpage.ts) ──
//
// A wired webpage's webview is in a session of its own, `buche-wire-N` (in memory; claimed by the
// window's page, released when the webpage goes, its storage cleared, for the next one), whose
// http and https are handled here: no request of its page reaches the network. Each goes to the
// window's page (`wire-request`: `{partition, id, url, method, headers, body?}`, the body in
// base64), which hands it to the webpage's program as a message; the program fetches it where
// it runs (a remote shell's machine: its `localhost`), and its answer comes back the same way
// (`wire-response`: `{partition, id, status, headers, body?}`). WebSockets can't be handled so:
// refused. Cookies are the session's, as in any browser, but Chromium neither sends nor keeps
// them for requests answered so: here, each request gets the session's cookies for its URL
// (`Cookie`, on the wire like any header), and each answer's `Set-Cookie` go in the session
// (where the page's scripts see them, but for HttpOnly ones).

interface Wire {
    /** The window's page that claimed it (its webContents' id). */
    owner: number;
    /** Requests waiting for their answer, by id. */
    pending: Map<string, (r: Response) => void>;
    n: number;
}
/** Wire sessions, by partition: claimed, or free (null). */
const wires = new Map<string, Wire | null>();
/** How long a request may wait for its answer. */
const WIRE_TIMEOUT = 5 * 60_000;
const NULL_BODY = new Set([101, 103, 204, 205, 304]);
/** Response headers that describe the bytes as they travelled, not as they are handed over. */
const HOP = new Set(["content-encoding", "content-length", "transfer-encoding", "connection", "keep-alive"]);

const plain = (status: number, text: string) => new Response(`${text}\n`, { status, headers: { "content-type": "text/plain; charset=utf-8" } });

function makeWire(name: string): void {
    const ses = sessions.fromPartition(name);
    ses.setPermissionRequestHandler((_c, _p, done) => done(false));
    ses.setPermissionCheckHandler(() => false);
    const handle = async (req: Request): Promise<Response> => {
        const w = wires.get(name);
        const owner = w ? webContents.fromId(w.owner) : undefined;
        if (!w || !owner || owner.isDestroyed()) return plain(502, "buche: this page's wire is gone");
        const id = String(++w.n);
        let body: Buffer | null = null;
        try {
            if (req.body) body = Buffer.from(await req.arrayBuffer());
        } catch {}
        const headers = [...req.headers];
        if (!req.headers.has("cookie")) {
            const jar = await ses.cookies.get({ url: req.url }).catch(() => []);
            if (jar.length) headers.push(["cookie", jar.map((c) => `${c.name}=${c.value}`).join("; ")]);
        }
        return new Promise<Response>((ok) => {
            const timer = setTimeout(() => done(plain(504, "buche: no answer from the wire")), WIRE_TIMEOUT);
            const done = (r: Response) => {
                clearTimeout(timer);
                w.pending.delete(id);
                ok(r);
            };
            w.pending.set(id, (r) => void keepCookies(ses, req.url, r).then(() => done(r)));
            owner.send("wire-request", {
                partition: name,
                id,
                url: req.url,
                method: req.method,
                headers,
                ...(body?.length ? { body: body.toString("base64") } : {}),
            });
        });
    };
    ses.protocol.handle("http", handle);
    ses.protocol.handle("https", handle);
    ses.webRequest.onBeforeRequest({ urls: ["ws://*/*", "wss://*/*"] }, (_d, cb) => cb({ cancel: true }));
}

/** An answer's `Set-Cookie`s, kept in the session (RFC 6265, roughly). */
async function keepCookies(ses: Electron.Session, url: string, r: Response): Promise<void> {
    const lines = r.headers.getSetCookie();
    for (const line of lines) {
        const [pair = "", ...attrs] = line.split(";");
        const eq = pair.indexOf("=");
        if (eq < 0) continue;
        const name = pair.slice(0, eq).trim();
        const value = pair.slice(eq + 1).trim();
        if (!name) continue;
        // (By default, the request's path up to its last slash.)
        const path = new URL(url).pathname;
        const details: Electron.CookiesSetDetails = { url, name, value, path: path.lastIndexOf("/") > 0 ? path.slice(0, path.lastIndexOf("/")) : "/" };
        let maxAge: number | null = null;
        for (const a of attrs) {
            const i = a.indexOf("=");
            const k = (i < 0 ? a : a.slice(0, i)).trim().toLowerCase();
            const v = i < 0 ? "" : a.slice(i + 1).trim();
            if (k === "path" && v.startsWith("/")) details.path = v;
            else if (k === "domain" && v) details.domain = v;
            else if (k === "secure") details.secure = true;
            else if (k === "httponly") details.httpOnly = true;
            else if (k === "samesite") details.sameSite = ({ lax: "lax", strict: "strict", none: "no_restriction" } as const)[v.toLowerCase() as "lax"] ?? "unspecified";
            else if (k === "max-age" && /^-?\d+$/.test(v)) maxAge = Number(v);
            else if (k === "expires" && !Number.isNaN(Date.parse(v))) details.expirationDate = Date.parse(v) / 1000;
        }
        if (maxAge !== null) details.expirationDate = Date.now() / 1000 + maxAge;
        try {
            if (details.expirationDate !== undefined && details.expirationDate * 1000 <= Date.now()) await ses.cookies.remove(url, name);
            else await ses.cookies.set(details);
        } catch {}
    }
}

function releaseWire(name: string): void {
    const w = wires.get(name);
    if (!w) return;
    wires.set(name, null);
    for (const done of [...w.pending.values()]) done(plain(502, "buche: this page's wire is gone"));
    const ses = sessions.fromPartition(name);
    void ses.clearStorageData().catch(() => {});
    void ses.clearCache().catch(() => {});
}

ipcMain.handle("wire-claim", (e) => {
    if (!bridges.has(e.sender.id)) return null;
    let name = [...wires].find(([, w]) => w === null)?.[0];
    if (!name) {
        name = `buche-wire-${wires.size + 1}`;
        makeWire(name);
    }
    wires.set(name, { owner: e.sender.id, pending: new Map(), n: 0 });
    return name;
});

ipcMain.on("wire-release", (e, name: unknown) => {
    if (typeof name === "string" && wires.get(name)?.owner === e.sender.id) releaseWire(name);
});

ipcMain.on("wire-response", (e, r: { partition?: unknown; id?: unknown; status?: unknown; headers?: unknown; body?: unknown; error?: unknown }) => {
    const w = typeof r?.partition === "string" ? wires.get(r.partition) : undefined;
    if (!w || w.owner !== e.sender.id) return;
    const done = w.pending.get(String(r.id));
    if (!done) return;
    if (typeof r.error === "string") return done(plain(502, r.error));
    let status = Number(r.status);
    if (!Number.isInteger(status) || status < 200 || status > 599) status = 502;
    const headers = new Headers();
    if (Array.isArray(r.headers)) {
        for (const kv of r.headers) {
            if (!Array.isArray(kv) || typeof kv[0] !== "string" || typeof kv[1] !== "string") continue;
            if (HOP.has(kv[0].toLowerCase())) continue;
            try {
                headers.append(kv[0], kv[1]);
            } catch {}
        }
    }
    const body = NULL_BODY.has(status) || typeof r.body !== "string" ? null : new Uint8Array(Buffer.from(r.body, "base64"));
    try {
        done(new Response(body, { status, headers }));
    } catch (err) {
        done(plain(502, `buche: a bad answer from the wire: ${err}`));
    }
});

/** The most a favicon may weigh. */
const FAVICON_MAX = 256 * 1024;

// (A webpage's favicon, for its tab's icon: fetched here, in the webpages' session, as the page
// can't (another origin). An image, small: `{mimetype, base64}`; or null.)
// (A wired webpage's, in its own session: through its wire.)
ipcMain.handle("webview-favicon", async (e, url: unknown, partition: unknown) => {
    if (!bridges.has(e.sender.id) || typeof url !== "string" || !/^https?:\/\//i.test(url)) return null;
    const wired = typeof partition === "string" && wires.get(partition)?.owner === e.sender.id;
    try {
        const res = await sessions.fromPartition(wired ? (partition as string) : WEB_PARTITION).fetch(url, { signal: AbortSignal.timeout(5000) });
        const mimetype = (res.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
        if (!res.ok || !/^image\/[\w.+-]+$/.test(mimetype)) return null;
        const body = Buffer.from(await res.arrayBuffer());
        return body.length && body.length <= FAVICON_MAX ? { mimetype, base64: body.toString("base64") } : null;
    } catch {
        return null;
    }
});

app.on("web-contents-created", (_e, contents) => {
    if (contents.getType() === "webview") {
        guardWebview(contents);
        // (Cmd+Q held in a webpage too: the hint is its window's.)
        const host = contents.hostWebContents;
        if (host) guardQuit(contents, host);
    }
});

app.whenReady().then(async () => {
    // (The Dock tile on macOS, before any window, so Electron's own icon doesn't flash; elsewhere,
    // each window's icon.)
    app.dock?.setIcon(appIcon());
    // (Webpages ask for nothing: no camera, no notifications, no location...)
    const web = sessions.fromPartition(WEB_PARTITION);
    web.setPermissionRequestHandler((_c, _p, done) => done(false));
    web.setPermissionCheckHandler(() => false);
    // (The page, and nothing else: dist/index.html and its script (in the archive, packaged).)
    protocol.handle("buche", async (req) => {
        const file = PAGE_FILES[req.url.split(/[?#]/)[0]!];
        if (!file) return new Response("not found\n", { status: 404 });
        const body = await readFile(join(__dirname, "..", file.name));
        return new Response(new Uint8Array(body), { headers: { "content-type": file.type } });
    });
    protocol.handle("lib", async (req) => {
        const url = new URL(req.url);
        const token = url.host.match(TOKEN_HOST)?.[1]?.toLowerCase();
        if (!token || (req.method !== "GET" && req.method !== "HEAD")) return new Response("not found\n", { status: 404 });
        const range = requestRange(req.headers.get("range"), url.searchParams.get("range"));
        const r = await serveRoot(clients.values(), token, decodeURIComponent(url.pathname), `lib://${url.host}`, range);
        if (Buffer.isBuffer(r.body)) return new Response(req.method === "HEAD" ? null : new Uint8Array(r.body), { status: r.status, headers: r.headers });
        const pieces = r.body;
        if (req.method === "HEAD") {
            void pieces.return(undefined);
            return new Response(null, { status: r.status, headers: r.headers });
        }
        // (Pulled as the page reads; cancelled (a seek), nothing more is fetched.)
        const body = new ReadableStream<Uint8Array>(
            {
                async pull(c) {
                    const n = await pieces.next();
                    if (n.done) c.close();
                    else c.enqueue(new Uint8Array(n.value));
                },
                async cancel() {
                    await pieces.return(undefined);
                },
            },
            { highWaterMark: 0 },
        );
        return new Response(body, { status: r.status, headers: r.headers });
    });
    const isMac = process.platform === "darwin";
    Menu.setApplicationMenu(
        Menu.buildFromTemplate([
            ...(isMac ? [{ role: "appMenu" as const }] : []),
            // (Cmd+W is the page's: it closes the focused tab, carreau's `Mod+KeyW`, as old buche's did.
            // So no role here binds it, `close` nor `windowMenu`; the window closes on Cmd+Shift+W. On
            // macOS the accelerators are Cmd only: Ctrl+W reaches the page, which deletes a word.)
            {
                label: "File",
                submenu: [
                    { label: "New Window", accelerator: isMac ? "Cmd+N" : "CmdOrCtrl+N", click: () => void open(false) },
                    {
                        label: "Close Window",
                        accelerator: isMac ? "Cmd+Shift+W" : "CmdOrCtrl+Shift+W",
                        click: (_item, win) => win instanceof BrowserWindow && !win.isDestroyed() && win.close(),
                    },
                ],
            },
            { role: "editMenu" as const },
            { label: "View", submenu: [{ role: "reload" as const }, { role: "toggleDevTools" as const }, { type: "separator" as const }, { role: "resetZoom" as const }, { role: "zoomIn" as const }, { role: "zoomOut" as const }] },
            { label: "Window", submenu: [{ role: "minimize" as const }, { role: "zoom" as const }, ...(isMac ? [{ type: "separator" as const }, { role: "front" as const }] : [])] },
        ]),
    );
    command = await shellCommand({ ...(options.command ? { command: options.command } : {}), update: !!options.update });
    void open();
    app.on("activate", () => BrowserWindow.getAllWindows().length === 0 && void open());
});

// ── Hold to quit ──
//
// Quitting takes holding Cmd+Q (Ctrl+Q off macOS) for QUIT_HOLD ms, as in old buche, so that a
// stray press doesn't end everything. The press is taken from the menu (and the page); the page
// shows a hint while it's held ("quit-hint": src/page/main.ts). Quit from the menu with the mouse
// is unaffected.
//
// The hold is followed through key repeats, since macOS sends no keyup for a key released while
// Cmd is still down: it ends on a keyup of Q or of the modifier, on the window's blur, or when the
// next repeat is overdue.

/** How long Cmd+Q must be held to quit (ms). */
const QUIT_HOLD = 1000;

/** The OS key repeat timings (ms): the delay before the first repeat, and between repeats (macOS
 *  keeps them in units of 15 ms; elsewhere, or unset, typical values). */
function keyRepeat(): { delay: number; interval: number } {
    if (process.platform === "darwin") {
        const delay = systemPreferences.getUserDefault("InitialKeyRepeat", "integer");
        const interval = systemPreferences.getUserDefault("KeyRepeat", "integer");
        return { delay: (delay || 25) * 15, interval: (interval || 6) * 15 };
    }
    return { delay: 500, interval: 35 };
}

/** The hold under way (one at a time, whichever page has the keys). */
let quitHold: { cancel(): void; repeat(wait: number): void } | null = null;

function startQuitHold(hint: WebContents): void {
    quitHold?.cancel();
    const send = (state: "start" | "cancel") => !hint.isDestroyed() && hint.send("quit-hint", { state, duration: QUIT_HOLD });
    let watchdog: ReturnType<typeof setTimeout> | undefined;
    const done = setTimeout(() => app.quit(), QUIT_HOLD);
    const hold = {
        cancel() {
            if (quitHold !== hold) return;
            quitHold = null;
            clearTimeout(watchdog);
            clearTimeout(done);
            send("cancel");
        },
        // (The key counts as released when its next (repeat) keydown is overdue.)
        repeat(wait: number) {
            clearTimeout(watchdog);
            watchdog = setTimeout(() => hold.cancel(), wait + 150);
        },
    };
    quitHold = hold;
    send("start");
    hold.repeat(keyRepeat().delay);
}

/** Cmd+Q in `contents` (a window's page, or a webview in it, whose hint is `hint`'s) is held. */
function guardQuit(contents: WebContents, hint: WebContents): void {
    const mac = process.platform === "darwin";
    contents.on("before-input-event", (event, input) => {
        const isQ = input.code === "KeyQ";
        if (input.type === "keyUp") {
            if (isQ || input.key === (mac ? "Meta" : "Control")) quitHold?.cancel();
            return;
        }
        if (input.type !== "keyDown" || !isQ) return;
        const mod = mac ? input.meta && !input.control : input.control && !input.meta;
        if (!mod || input.alt || input.shift) return;
        // (Also keeps the menu's Quit accelerator from firing.)
        event.preventDefault();
        if (quitHold && input.isAutoRepeat) quitHold.repeat(keyRepeat().interval);
        else startQuitHold(hint);
    });
}

app.on("window-all-closed", () => app.quit());
app.on("before-quit", () => {
    for (const b of bridges.values()) b.close();
});
