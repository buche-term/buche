// Electron's main process: buche's windows, each with its shell. The bridge (src/server/
// bridge.ts) spawns the shell with its channel on $BUCHE_FD and relays its lines to the page
// (dist/index.html), where the protocol is handled (src/page/session.ts).
//
// Started by bin/buche: `electron dist/electron/main.cjs`, with the options in $BUCHE_ELECTRON
// (JSON: {command, cwd, devtools, session}). Cmd+N opens another window, with another shell.

import { appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { app, BrowserWindow, dialog, ipcMain, Menu, protocol } from "electron";
import type { Link } from "../src/server/bridge.ts";
import { LibClient, requestRange, serveRoot, TOKEN_HOST } from "../src/server/libraries.ts";
import { openLink } from "../src/server/session.ts";

interface Options {
    command?: string;
    cwd?: string;
    devtools?: boolean;
    /** A session to show (started if there is none): closing the window leaves it running. */
    session?: string;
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
    dialog.showErrorBox("A JavaScript error occurred in the main process", String(err?.stack ?? err));
});

const options: Options = JSON.parse(process.env.BUCHE_ELECTRON ?? "{}");
delete process.env.BUCHE_ELECTRON;
const command = options.command ?? process.env.BUCHE_SHELL ?? "cq";
const bridges = new Map<number, Link>();
/** Each window's link, for its libraries (a scope's root: `lib://<token>/...`). */
const clients = new Map<number, LibClient>();

// (Scopes' roots: `lib://<token>/<id>/<path>`, their libraries' files (src/server/libraries.ts).
// A standard scheme (hierarchical: relative URLs work), fetchable and CORS-able (module scripts
// from a sandboxed frame are cross-origin), secure like https.)
protocol.registerSchemesAsPrivileged([
    { scheme: "lib", privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
]);

/** A window's link: its own shell, or the session's (started if need be, by Electron as Node). */
function linkFor(session: boolean): Promise<Link> {
    return openLink({
        command,
        ...(options.cwd ? { cwd: options.cwd } : {}),
        ...(session && options.session ? { session: options.session } : {}),
        daemon: join(__dirname, "..", "session.mjs"),
        node: { path: process.execPath, env: { ELECTRON_RUN_AS_NODE: "1" } },
    });
}

/** A window: the session's (the first one, with --session: it takes it), or a shell of its own
 *  (Cmd+N: a second window on the session would take it from the first). */
async function open(session = true): Promise<void> {
    const win = new BrowserWindow({
        width: 1000,
        height: 720,
        backgroundColor: "#15171b",
        title: "buche",
        webPreferences: { preload: join(__dirname, "preload.cjs"), contextIsolation: true, sandbox: false },
    });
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
    const early: unknown[] = [];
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
    });
    win.loadFile(join(__dirname, "..", "index.html"));
    if (options.devtools) win.webContents.openDevTools({ mode: "detach" });
}

ipcMain.on("bridge", (e, m) => bridges.get(e.sender.id)?.send(m));

app.whenReady().then(() => {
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
    void open();
    app.on("activate", () => BrowserWindow.getAllWindows().length === 0 && void open());
});

app.on("window-all-closed", () => app.quit());
app.on("before-quit", () => {
    for (const b of bridges.values()) b.close();
});
