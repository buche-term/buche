// Sessions (`buche --session NAME`): the shell runs in a process of its own, a session server,
// which outlives the windows showing it. It listens on a Unix socket named after the session, in
// a directory only its user can enter; a window connects to it (starting it if there is none),
// and closing the window only disconnects. The server is the shell's router and front (front.ts):
// it answers the shell's handshake, keeps its views, and replays them to each window that
// attaches, with the arrangement the last window left (the viewer's: its layout and overlay).
// One window shows a session at a time: one that attaches (`attach`) takes it from the one that
// had it, which is told (`stolen`) and may take it back (`steal`: it starts over, `reset`, and is
// replayed it all). A connection that doesn't attach (`buche --sessions`, `buche --shutdown`)
// leaves it where it is. `shutdown` ends it: its shell, as a window's own is when it closes,
// then the server; its window is told (`exit`).
//
// Windows and the server speak the bridge's messages (src/page/session.ts: `FromBridge`,
// `ToBridge`), as JSON lines over the socket.
//
//   node dist/session.mjs --name NAME -c COMMAND [-d DIR]    (what `ensureSession` starts)
//
// `buche --shutdown NAME`: `shutdownSession`.

import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, unlinkSync } from "node:fs";
import { connect, createServer, type Socket } from "node:net";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import type { Json } from "../core/types.ts";
import { type FromBridge, type ToBridge, welcome } from "../page/session.ts";
import { Bridge, jsonLines, type Link } from "./bridge.ts";
import { Front } from "./front.ts";
import { LibraryLink } from "./libraries.ts";

/** Where sessions' sockets are: a directory of the user's own (0700). */
export function sessionDir(): string {
    const base = process.env.XDG_RUNTIME_DIR || tmpdir();
    const dir = join(base, `buche-${userInfo().uid}`, "sessions");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    return dir;
}

export function validName(name: string): boolean {
    return /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(name);
}

export function socketPath(name: string): string {
    if (!validName(name)) throw new Error(`not a session name: ${JSON.stringify(name)} (letters, digits, . _ -)`);
    return join(sessionDir(), `${name}.sock`);
}

/** The sessions there are (by name: those whose server answers are listed by `buche --sessions`). */
export function sessionNames(): string[] {
    return readdirSync(sessionDir())
        .filter((f) => f.endsWith(".sock"))
        .map((f) => f.slice(0, -5));
}

// ── The server ──────────────────────────────────────────────────────────────

export function runServer(opts: { name: string; command: string; cwd?: string }): void {
    const path = socketPath(opts.name);
    const front = new Front();
    const clients = new Set<Socket>();
    /** The window showing the session (the others were stolen from). */
    let current: Socket | null = null;
    const shell = new Bridge({ command: opts.command, ...(opts.cwd ? { cwd: opts.cwd } : {}), env: { BUCHE_SESSION: opts.name } });
    // (Its libraries are kept here, with the shell: windows come and go, and ask.)
    const bridge = new LibraryLink(shell);
    const write = (s: Socket, m: FromBridge) => s.writable && s.write(`${JSON.stringify(m)}\n`);
    const broadcast = (m: FromBridge) => {
        if (current) write(current, m);
    };
    /** `sock` shows the session now: the one that did is told; `sock` is replayed it all. */
    const take = (sock: Socket, again: boolean) => {
        if (current && current !== sock) write(current, { t: "stolen" });
        current = sock;
        if (again) write(sock, { t: "reset" });
        if (front.view) write(sock, { t: "restore", view: front.view });
        for (const m of front.replay()) write(sock, { t: "line", m });
    };
    let acked = false;
    bridge.onMessage((m) => {
        if (m.t === "line") {
            // (What the window is sent is what the front keeps: retention applied.)
            const kept = front.fromShell(m.m);
            if (kept === null) return;
            m = { t: "line", m: kept };
            // (The shell's ack: answered here, once; each window is replayed it.)
            if (!acked && front.ack !== null) {
                acked = true;
                bridge.send({ t: "line", m: welcome(front.ack) });
                // (Windows already there get it too: a window expects the ack first.)
            }
        }
        broadcast(m);
    });
    bridge.onExit(() => {
        broadcast({ t: "exit", code: shell.child.exitCode, signal: shell.child.signalCode });
        for (const c of clients) c.end();
        cleanup();
        setTimeout(() => process.exit(0), 100);
    });
    let ending = false;
    /** End the session: the shell is closed (then terminated, then killed, if it lingers); its
     *  exit ends the server (see `bridge.onExit`). */
    const shutdown = () => {
        if (ending) return;
        ending = true;
        bridge.close();
        setTimeout(() => shell.child.exitCode === null && shell.child.signalCode === null && shell.child.kill("SIGKILL"), 5000).unref();
    };
    const server = createServer((sock) => {
        clients.add(sock);
        jsonLines(sock, (msg) => {
            const m = msg as ToBridge;
            if (m.t === "attach") {
                if (sock !== current) take(sock, false);
                return;
            }
            if (m.t === "steal") {
                if (sock !== current) take(sock, true);
                return;
            }
            if (m.t === "shutdown") {
                shutdown();
                return;
            }
            // (Only the window showing the session speaks for it.)
            if (sock !== current) return;
            if (m.t === "view") {
                front.view = m.view;
            } else if (m.t === "lib") {
                bridge.send(m);
            } else if (m.t === "line") {
                const type = (m.m as Record<string, Json> | null)?.type;
                // (The welcome is the session's to give, and was; a window closing is not the end.)
                if (type === "welcome" || type === "close") return;
                bridge.send(m);
            }
            // (A window's `kill`, for a protocol violation: the session isn't the window's to end.)
        });
        const gone = () => {
            clients.delete(sock);
            if (current === sock) current = null;
        };
        sock.on("close", gone);
        sock.on("error", gone);
    });
    const cleanup = () => {
        try {
            unlinkSync(path);
        } catch {}
    };
    if (existsSync(path)) unlinkSync(path);
    server.listen(path);
    process.on("SIGTERM", shutdown);
    process.on("exit", cleanup);
}

// ── Windows ─────────────────────────────────────────────────────────────────

/** A window's link to a session, over its socket. */
export class SessionLink implements Link {
    private sock: Socket;
    private listeners: ((m: FromBridge) => void)[] = [];
    private exits: (() => void)[] = [];

    constructor(sock: Socket) {
        this.sock = sock;
        // (A window: it shows the session now.)
        this.send({ t: "attach" });
        jsonLines(sock, (m) => {
            for (const fn of this.listeners) fn(m as FromBridge);
        });
        sock.on("close", () => {
            for (const fn of this.exits) fn();
        });
        sock.on("error", () => {});
    }

    onMessage(fn: (m: FromBridge) => void): void {
        this.listeners.push(fn);
    }

    onExit(fn: () => void): void {
        this.exits.push(fn);
    }

    send(m: ToBridge): void {
        if (this.sock.writable) this.sock.write(`${JSON.stringify(m)}\n`);
    }

    /** The window goes; the session stays. */
    close(): void {
        this.sock.end();
    }
}

function tryConnect(path: string): Promise<Socket | null> {
    return new Promise((ok) => {
        if (!existsSync(path)) return ok(null);
        const sock = connect(path);
        sock.once("connect", () => ok(sock));
        sock.once("error", () => ok(null));
    });
}

/**
 * The session `name`: joined if its server runs, else started (running `command` in `cwd`),
 * detached from whoever starts it. `daemon`: the server's script (dist/session.mjs); `node`:
 * what runs it (in Electron, its own binary, as Node).
 */
export async function ensureSession(opts: {
    name: string;
    command: string;
    cwd?: string;
    daemon: string;
    node?: { path: string; env?: Record<string, string> };
    /** For the server (and so the shell), over the starter's own. */
    env?: Record<string, string>;
}): Promise<SessionLink> {
    const path = socketPath(opts.name);
    let sock = await tryConnect(path);
    if (!sock) {
        // (A socket left by a server that's gone: away with it.)
        if (existsSync(path)) unlinkSync(path);
        const log = openSync(join(sessionDir(), `${opts.name}.log`), "a");
        const args = [opts.daemon, "--name", opts.name, "-c", opts.command, ...(opts.cwd ? ["-d", opts.cwd] : [])];
        const child = spawn(opts.node?.path ?? process.execPath, args, {
            detached: true,
            stdio: ["ignore", log, log],
            env: { ...process.env, ...opts.env, ...opts.node?.env },
            ...(opts.cwd ? { cwd: opts.cwd } : {}),
        });
        child.unref();
        closeSync(log);
        for (let i = 0; i < 100 && !sock; i++) {
            await new Promise((r) => setTimeout(r, 50));
            sock = await tryConnect(path);
        }
        if (!sock) throw new Error(`session ${opts.name}: its server didn't start (see ${join(sessionDir(), `${opts.name}.log`)})`);
    }
    return new SessionLink(sock);
}

/** A window's link: a shell of its own (its libraries served around it), or the session
 *  `session`'s (see `ensureSession`). */
export async function openLink(opts: {
    command: string;
    cwd?: string;
    env?: Record<string, string>;
    session?: string;
    daemon: string;
    node?: { path: string; env?: Record<string, string> };
}): Promise<Link> {
    const { session, daemon, node, ...shell } = opts;
    if (session) return ensureSession({ ...shell, name: session, daemon, ...(node ? { node } : {}) });
    return new LibraryLink(new Bridge(shell));
}

/**
 * End the session `name` (its shell, then its server; its window closes). Resolves to whether
 * it was running; it waits for the server to go (at most `ms`), and throws if it doesn't.
 */
export async function shutdownSession(name: string, ms = 10000): Promise<boolean> {
    const path = socketPath(name);
    const sock = await tryConnect(path);
    if (!sock) {
        // (A socket left by a server that's gone: away with it.)
        if (existsSync(path)) unlinkSync(path);
        return false;
    }
    const gone = new Promise<boolean>((ok) => {
        sock.on("close", () => ok(true));
        sock.on("error", () => {});
        setTimeout(() => ok(false), ms).unref();
    });
    sock.write(`${JSON.stringify({ t: "shutdown" } satisfies ToBridge)}\n`);
    // (What it says to whoever attached is not for us.)
    sock.resume();
    if (!(await gone)) {
        sock.destroy();
        throw new Error(`session ${name}: still running after ${ms / 1000}s (see ${join(sessionDir(), `${name}.log`)})`);
    }
    return true;
}

/** Whether a session's server answers. */
export async function sessionAlive(name: string): Promise<boolean> {
    const sock = await tryConnect(socketPath(name));
    sock?.end();
    return !!sock;
}

// (Run as the server.)
const self = typeof process !== "undefined" && process.argv[1] && /session\.(mjs|ts)$/.test(process.argv[1]);
if (self) {
    const { values } = parseArgs({ options: { name: { type: "string" }, command: { type: "string", short: "c" }, dir: { type: "string", short: "d" } } });
    if (!values.name || !values.command) {
        console.error("usage: session.mjs --name NAME -c COMMAND [-d DIR]");
        process.exit(2);
    }
    runServer({ name: values.name, command: values.command, ...(values.dir ? { cwd: values.dir } : {}) });
}
