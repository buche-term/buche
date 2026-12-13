// buche in a browser: a local web server. Each page that connects gets a session: a shell,
// spawned by the bridge, its lines relayed over a WebSocket.
//
//   node src/server/web.ts [--port N] [-c COMMAND] [-d DIR] [--open]

import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Readable } from "node:stream";
import { parseArgs } from "node:util";
import { WebSocketServer } from "ws";
import type { Link } from "./bridge.ts";
import { LibClient, requestRange, serveRoot, TOKEN_HOST } from "./libraries.ts";
import { openLink } from "./session.ts";
import { shellCommand, windowConfig } from "./config.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

export interface WebOptions {
    port?: number;
    command: string;
    cwd?: string;
    env?: Record<string, string>;
    host?: string;
    /** A session to show (started if there is none): closing the page leaves it running. */
    session?: string;
    /** Tell each window the user's configuration (its keys: src/server/config.ts). */
    config?: boolean;
}

export function serve(opts: WebOptions): Promise<{ url: string; close(): void }> {
    /** Each connection's link, for its libraries: a scope's root is served by the one whose shell
     *  declared them (src/server/libraries.ts). */
    const clients = new Set<LibClient>();
    let origins: string[] = [];
    const server = createServer((req, res) => {
        const url = new URL(req.url ?? "/", "http://x");
        // (A scope's root, `<token>.localhost`: its libraries' files, nothing else (not the page,
        // not the bridge: what a frame loads from there must not reach them).)
        const token = (req.headers.host ?? "").match(TOKEN_HOST)?.[1]?.toLowerCase();
        if (token && /\.localhost/i.test(req.headers.host ?? "")) {
            if (req.method !== "GET" && req.method !== "HEAD") {
                res.writeHead(405).end();
                return;
            }
            const root = `http://${req.headers.host}`;
            const range = requestRange(req.headers.range, url.searchParams.get("range"));
            void serveRoot(clients, token, decodeURIComponent(url.pathname), root, range).then((r) => {
                res.writeHead(r.status, r.headers);
                if (Buffer.isBuffer(r.body)) {
                    res.end(req.method === "HEAD" ? undefined : r.body);
                } else if (req.method === "HEAD") {
                    void r.body.return(undefined);
                    res.end();
                } else {
                    // (Read as the page reads; stopped, if it stops reading.)
                    const body = Readable.from(r.body, { objectMode: false });
                    res.on("close", () => body.destroy());
                    body.on("error", () => res.destroy());
                    body.pipe(res);
                }
            });
            return;
        }
        if (url.pathname === "/") {
            res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
            // (The window's page, as the build makes it for Electron too.)
            res.end(readFileSync(join(root, "dist/index.html")));
        } else if (url.pathname === "/page.js") {
            res.writeHead(200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store" });
            res.end(readFileSync(join(root, "dist/page.js")));
        } else {
            res.writeHead(404).end();
        }
    });
    // (The bridge: for the page only, at its own host and origin.)
    const wss = new WebSocketServer({
        server,
        path: "/ws",
        verifyClient: (info: { origin: string; req: { headers: { host?: string } } }) =>
            !/\.localhost/i.test(info.req.headers.host ?? "") && (!info.origin || origins.includes(info.origin)),
    });
    const bridges = new Set<Link>();
    wss.on("connection", async (ws) => {
        // (The configuration first, read again for each window: the command line's server only.)
        if (opts.config) ws.send(JSON.stringify({ t: "config", ...windowConfig() }));
        // (Messages the page sends before its link is up: kept for it.)
        const early: string[] = [];
        ws.on("message", (data) => early.push(String(data)));
        let bridge: Link;
        try {
            const { command, cwd, env, session } = opts;
            bridge = await openLink({ command, cwd, env, session, daemon: join(root, "dist/session.mjs") });
        } catch (err) {
            ws.send(JSON.stringify({ t: "bad", text: String(err) }));
            ws.close();
            return;
        }
        bridges.add(bridge);
        const client = new LibClient(bridge);
        clients.add(client);
        bridge.onMessage((m) => {
            if (client.take(m)) return;
            if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(m));
        });
        bridge.onExit(() => {
            bridges.delete(bridge);
            clients.delete(client);
            if (opts.session) ws.close();
        });
        ws.removeAllListeners("message");
        const forward = (data: string) => {
            try {
                bridge.send(JSON.parse(data));
            } catch {
                // (not ours)
            }
        };
        for (const d of early) forward(d);
        ws.on("message", (data) => forward(String(data)));
        ws.on("close", () => {
            clients.delete(client);
            bridge.close();
        });
    });
    return new Promise((ok) => {
        server.listen(opts.port ?? 0, opts.host ?? "127.0.0.1", () => {
            const a = server.address();
            const port = typeof a === "object" && a ? a.port : 0;
            origins = [`http://127.0.0.1:${port}`, `http://localhost:${port}`, ...(opts.host && opts.host !== "127.0.0.1" ? [`http://${opts.host}:${port}`] : [])];
            ok({
                url: `http://127.0.0.1:${port}/`,
                close() {
                    for (const b of bridges) b.close();
                    wss.close();
                    server.close();
                },
            });
        });
    });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const { values } = parseArgs({
        options: {
            port: { type: "string", short: "p" },
            command: { type: "string", short: "c" },
            dir: { type: "string", short: "d" },
            session: { type: "string", short: "s" },
            open: { type: "boolean" },
            update: { type: "boolean" },
        },
    });
    const command = await shellCommand({ ...(values.command ? { command: values.command } : {}), update: !!values.update });
    const { url } = await serve({ config: true, port: Number(values.port ?? 0), command, ...(values.dir ? { cwd: resolve(values.dir) } : {}), ...(values.session ? { session: values.session } : {}) });
    console.error(`buche: ${url} (shell: ${command}${values.session ? `, session ${values.session}` : ""})`);
    if (values.open) {
        const { spawn } = await import("node:child_process");
        spawn(process.platform === "darwin" ? "open" : "xdg-open", [url], { stdio: "ignore", detached: true }).unref();
    }
}
