// The bridge: spawn the shell with its channel on fd 3 (its greeting, $BUCHE_CHANNEL, says so),
// and relay its lines. Used
// by the web server (web.ts) and by Electron's main process; the protocol itself is the page's
// business (src/page/session.ts).

import { type ChildProcess, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import type { Duplex, Readable } from "node:stream";
import type { FromBridge, ToBridge } from "../page/session.ts";

export const CHANNEL_FD = 3;

/** What a shell's greeting ($BUCHE_CHANNEL) holds: all it is told of its channel. (No `socket`:
 *  its end is made by the spawn, after the environment. No `address`: the welcome says it.) */
export interface Greeting {
    protocol: 1;
    fd: number;
    /** The session it runs in (`buche --session`). */
    session?: string;
}

/** Each line of `input` that is JSON, parsed, to `fn`; the others (blank lines aside) to `bad`. */
export function jsonLines(input: Readable, fn: (m: unknown) => void, bad: (line: string) => void = () => {}): void {
    createInterface({ input }).on("line", (line) => {
        if (!line.trim()) return;
        let m: unknown;
        try {
            m = JSON.parse(line);
        } catch {
            bad(line);
            return;
        }
        fn(m);
    });
}

export interface BridgeOptions {
    /** The command (run by `sh -c`). */
    command: string;
    cwd?: string;
    /** Variables over buche's own environment. */
    env?: Record<string, string>;
    /** The session it runs in, for its greeting. */
    session?: string;
}

/** What a window talks to: a shell of its own (`Bridge`), or a session's (`SessionLink`, in
 *  session.ts). */
export interface Link {
    onMessage(fn: (m: FromBridge) => void): void;
    /** The shell is gone (or the session). */
    onExit(fn: () => void): void;
    send(m: ToBridge): void;
    /** The window goes: its own shell is ended; a session's goes on. */
    close(): void;
}

export class Bridge implements Link {
    readonly child: ChildProcess;
    private channel: Duplex;
    private listeners: ((m: FromBridge) => void)[] = [];
    private exited = false;

    constructor(opts: BridgeOptions) {
        // (Its greeting, in place of one it would inherit: from a buche, or a cq, this one runs in,
        // naming their channel, and their salt for libraries: this shell's are for buche.)
        const greeting: Greeting = { protocol: 1, fd: CHANNEL_FD, ...(opts.session !== undefined ? { session: opts.session } : {}) };
        const env: Record<string, string> = { ...(process.env as Record<string, string>), ...opts.env, BUCHE_CHANNEL: JSON.stringify(greeting) };
        // (An extra stdio pipe is a socket pair: fd 3 is both ways.)
        this.child = spawn("/bin/sh", ["-c", opts.command], {
            cwd: opts.cwd,
            env,
            stdio: ["ignore", "inherit", "inherit", "pipe"],
        });
        this.channel = this.child.stdio[CHANNEL_FD] as Duplex;
        jsonLines(
            this.channel,
            (m) => this.emit({ t: "line", m: m as never }),
            (line) => this.emit({ t: "bad", text: line }),
        );
        this.channel.on("error", () => {});
        this.child.on("exit", (code, signal) => {
            this.exited = true;
            this.emit({ t: "exit", code, signal });
        });
        this.child.on("error", (err) => {
            this.exited = true;
            this.emit({ t: "bad", text: String(err) });
            this.emit({ t: "exit", code: null, signal: null });
        });
    }

    private emit(m: FromBridge): void {
        for (const fn of this.listeners) fn(m);
    }

    onMessage(fn: (m: FromBridge) => void): void {
        this.listeners.push(fn);
    }

    onExit(fn: () => void): void {
        this.child.on("exit", () => fn());
    }

    send(m: ToBridge): void {
        if (this.exited) return;
        // (Closed: the window says goodbye as it unloads, after quitting closed it. Nothing more.)
        if (m.t === "line" && (this.channel.writableEnded || this.channel.destroyed)) return;
        if (m.t === "kill") {
            this.child.kill("SIGKILL");
            return;
        }
        // (How the window is arranged: nobody keeps it, without a session.)
        // (Nor libraries, without a LibraryLink around it: src/server/libraries.ts.)
        if (m.t === "view" || m.t === "steal" || m.t === "attach" || m.t === "shutdown" || m.t === "lib") return;
        this.channel.write(`${JSON.stringify(m.m)}\n`);
    }

    /** Close the channel (the shell sees its end), then terminate it if it lingers. */
    close(): void {
        if (this.exited || this.channel.writableEnded) return;
        this.send({ t: "line", m: { type: "close", stream: "feedback" } });
        this.channel.end();
        setTimeout(() => !this.exited && this.child.kill("SIGTERM"), 2000).unref();
    }
}
