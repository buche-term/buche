// Shared by the e2e tests with a real shell (coquille), through the web server: cq (the one in
// $BUCHE_TEST_SHELL, else ../coquille/target/debug/cq; the tests are skipped if there is none),
// a home of its own, the server, and waiting.

import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before } from "node:test";
import { serve } from "../../src/server/web.ts";
import { root } from "./lib.mjs";

export const cq = process.env.BUCHE_TEST_SHELL ?? resolve(root, "../coquille/target/debug/cq");
/** The tests' `skip` option: false, or why. */
export const skip = existsSync(cq) ? false : `no shell at ${cq}`;

/** A home of its own (no configuration, daemons or history of the user's), and its `env`. */
export function tempHome(prefix) {
    const home = mkdtempSync(join(tmpdir(), prefix));
    mkdirSync(join(home, ".config"), { recursive: true });
    return { home, env: { HOME: home, XDG_CONFIG_HOME: join(home, ".config") } };
}

/** buche's web server running cq with `options` (serve's), for the file's tests: `server()`. */
export function useServer(options) {
    let server;
    before(async () => {
        if (skip) return;
        server = await serve({ command: cq, ...options });
    });
    after(() => {
        server?.close();
    });
    return () => server;
}

/** `check()`'s value once it has one (polled), or an error after `ms`. */
export async function waitFor(page, check, ms = 8000) {
    const end = Date.now() + ms;
    for (;;) {
        const v = await check();
        if (v) return v;
        if (Date.now() > end) throw new Error(`timed out: ${check}`);
        await page.waitForTimeout(50);
    }
}
