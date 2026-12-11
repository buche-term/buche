// Shared by the e2e tests: pages that load the runtime (dist/runtime.js, from src/host/entry.ts,
// whose test hooks are `__BUCHE_EVENTS`, `__BUCHE_OPTIONS` and `__buche`), a browser, and what
// a test does with a page (its errors, its events, its snapshot).

import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before } from "node:test";
import { chromium } from "playwright";

export const root = new URL("../..", import.meta.url).pathname;

/** `v` as JSON fit for a <script>. */
export const js = (v) => JSON.stringify(v).replace(/</g, "\\u003c");

/** A JSON file of the repository (`path`, from its root). */
export const readJson = (path) => JSON.parse(readFileSync(join(root, path), "utf8"));

let runtime;
let dir;
/** The tests' directory of temporary files (one per test file). */
export const tempDir = () => (dir ??= mkdtempSync(join(tmpdir(), "buche-e2e-")));

/**
 * A page (a file) loading the runtime. Its events go to `window.events` (each with its time,
 * `t`); `options` are the host's (`{workers, hangMs, slowMs}`); with a `state`, it boots it with
 * `directory` (also at `window.DIRECTORY`, to boot again).
 */
export function pageFile(name, state, directory, options = {}) {
    runtime ??= readFileSync(join(root, "dist/runtime.js"), "utf8");
    const file = join(tempDir(), `${name}.html`);
    const boot = state === undefined ? "" : `<script>__buche.boot(${js({ state, directory, overlay: {} })});</script>\n`;
    writeFileSync(
        file,
        `<!doctype html><html><head><meta charset="utf-8"></head><body style="background:#15171b">
<script>window.events = []; window.__BUCHE_EVENTS = (e) => events.push({ ...e, t: performance.now() });
window.__BUCHE_OPTIONS = ${js(options)}; window.DIRECTORY = ${js(directory ?? null)};</script>
<script>${runtime.replace(/<\/script/gi, "<\\/script")}</script>
${boot}</body></html>`,
    );
    return file;
}

/** A browser for the file's tests (launched before them, unless `skip`): `browser()`. */
export function useBrowser({ skip = false } = {}) {
    let browser;
    before(async () => {
        if (skip) return;
        // ($BUCHE_TEST_CHROME: a browser of one's own, Playwright's not installed.)
        browser = await chromium.launch(process.env.BUCHE_TEST_CHROME ? { executablePath: process.env.BUCHE_TEST_CHROME } : {});
    });
    after(async () => {
        await browser?.close();
    });
    return () => browser;
}

/**
 * What a test does with a page loading `pageFile`'s: its errors (collected from now on), `take(ms)`
 * (the events since the last take, after waiting `ms`), `snap()` (the host's snapshot).
 */
export function watch(page, { takeMs = 250 } = {}) {
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const take = async (ms = takeMs) => {
        await page.waitForTimeout(ms);
        return page.evaluate(() => window.events.splice(0));
    };
    const snap = () => page.evaluate(() => __buche.snapshot());
    return { page, errors, take, snap };
}

/** Wait until `n` instances are ready. */
export const ready = (page, n = 1) => page.waitForFunction((n) => window.events.filter((e) => e.event === "ready").length >= n, n);

export const commits = (evs) => evs.filter((e) => e.event === "commit");
/** What the page sent the process (commits' messages). */
export const messages = (evs) => commits(evs).map((c) => c.message).filter(Boolean);
