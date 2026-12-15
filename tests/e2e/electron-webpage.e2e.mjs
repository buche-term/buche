// `buche:webpage` in buche's own window (Electron, driven by Playwright): a <webview>. A link in
// a cell opens one, named after its page's title; a link in it loads in it (its tab and cell
// follow); Mod+click and a middle click open tabs behind it, in the order clicked; a link to a
// new window, one in front; a file: link goes nowhere; buche's bindings typed in it reach buche.
// The "shell" is tests/fixtures/links-shell.mjs; the web, a local server. `npm run build` first.
// (Skipped without a display.)

import assert from "node:assert/strict";
import { createServer } from "node:http";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { _electron as electron } from "playwright";
import { root } from "./lib.mjs";

/** A 1×1 PNG, and an SVG: favicons. */
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const SVG = "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 1 1'><rect width='1' height='1' fill='red'/></svg>";
const skip = process.platform === "linux" && !process.env.DISPLAY ? "no display" : false;
let site;
let app;
let base;
/** What the main process said on stderr (its errors: electron/main.ts). */
let stderr = "";
before(async () => {
    if (skip) return;
    site = createServer((req, res) => {
        res.setHeader("content-type", "text/html");
        const page = (title, body) => res.end(`<!doctype html><title>${title}</title>${body}`);
        if (req.url === "/fav.png") {
            res.setHeader("content-type", "image/png");
            return res.end(Buffer.from(PNG, "base64"));
        }
        if (req.url === "/other") return page("Other page", `<link rel=icon href="data:image/svg+xml,${encodeURIComponent(SVG)}"><p>Other`);
        if (req.url === "/third") return page("Third page", "<p>Third");
        page("Hello page", "<link rel=icon href=/fav.png><p><a id=o href='/other'>other</a> <a id=t href='/third'>third</a> <a id=b target=_blank href='/third'>blank</a> <a id=f href='file:///etc/hosts'>file</a>");
    });
    await new Promise((ok) => site.listen(0, "127.0.0.1", ok));
    base = `http://127.0.0.1:${site.address().port}`;
    app = await electron.launch({
        executablePath: join(root, "node_modules/.bin/electron"),
        args: [join(root, "dist/electron/main.cjs")],
        cwd: root,
        env: { ...process.env, LINK_URL: `${base}/hello`, BUCHE_ELECTRON: JSON.stringify({ command: `${JSON.stringify(process.execPath)} tests/fixtures/links-shell.mjs`, cwd: root }) },
    });
    app.process().stderr.on("data", (d) => (stderr += d));
});
after(async () => {
    await app?.close();
    site?.close();
    // (Quitting too: nothing went wrong in the main process.)
    await new Promise((r) => setTimeout(r, 300));
    assert.doesNotMatch(stderr, /buche \(main\)/);
});

const DEEP = `(sel) => { const walk = (r) => { for (const el of r.querySelectorAll("*")) { if (el.matches(sel)) return el; const i = el.shadowRoot && walk(el.shadowRoot); if (i) return i; } return null; }; return walk(document); }`;
const until = async (f, ms = 8000) => {
    const end = Date.now() + ms;
    for (;;) {
        const v = await f();
        if (v) return v;
        if (Date.now() > end) throw new Error(`timed out: ${f}`);
        await new Promise((r) => setTimeout(r, 100));
    }
};

test("electron: webpages from links, their titles, their links, buche's keys", { skip }, async () => {
    const page = await app.firstWindow();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const state = () => page.evaluate(() => window.__buche.snapshot().state);
    const pane = async () => {
        const r = (await state())?.layout?.root;
        return r ? { tabs: r.tabs.map((t) => t.id), active: r.tabs[r.active]?.id } : null;
    };
    const label = async (key) => (await state())?.tabs?.[key]?.label?.parts?.[0]?.text;
    const icon = async (key) => (await state())?.tabs?.[key]?.icon;
    /** The webview's guest page, at `path`. */
    const guest = (path) => until(() => app.windows().find((w) => w.url() === `${base}${path}`));

    const link = await until(() => page.evaluateHandle(`(${DEEP})("a.link")`).then((h) => h.asElement()));
    await link.click();
    await until(async () => (await label("web/1")) === "Hello page");
    assert.deepEqual(await pane(), { tabs: ["cq/main", "web/1"], active: "web/1" });
    // (Sans-serif; its favicon, fetched.)
    assert.equal((await state()).tabs["web/1"].label.parts[0].style, "sans");
    assert.deepEqual(await until(() => icon("web/1")), { type: "image", mimetype: "image/png", data: PNG, encoding: "base64" });
    // (The window itself went nowhere.)
    assert.equal(page.url(), "buche://app/index.html");

    const hello = await guest("/hello");
    // (A click in the page, the focus elsewhere in buche: the window hears it, as a `focusin` from
    // the webview (what's around it, carreau's pane and tab, follows).)
    await page.evaluate(`(() => { const w = (${DEEP})("webview"); window.__wvFocus = 0; w.addEventListener("focusin", () => window.__wvFocus++);
        let a = document.activeElement; while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement; a?.blur(); window.focus(); })()`);
    await hello.click("p");
    await until(() => page.evaluate("window.__wvFocus > 0"));
    await hello.click("#o");
    await until(async () => (await label("web/1")) === "Other page");
    // (An inline favicon.)
    await until(async () => (await icon("web/1"))?.mimetype === "image/svg+xml");
    assert.equal(atob((await icon("web/1")).data), SVG);
    assert.equal((await state()).cells["web/1"].url, `${base}/other`);
    await hello.goBack();
    await until(async () => (await label("web/1")) === "Hello page");

    // (Mod+L in the page: the address bar, with where it is, selected; Enter goes.)
    const bar = () => page.evaluate(`(() => { const b = (${DEEP})(".bar"); return b && { hidden: b.hidden, value: b.querySelector("input").value,
        focused: b.getRootNode().activeElement === b.querySelector("input"), back: !b.children[0].disabled, forward: !b.children[1].disabled }; })()`);
    await hello.keyboard.press("Meta+KeyL");
    await until(async () => (await bar())?.hidden === false);
    assert.deepEqual(await bar(), { hidden: false, value: `${base}/hello`, focused: true, back: false, forward: true });
    // (Cmd+Left in it: the cursor's, not the tabs'.)
    // ((Not Cmd+A: the menu's, and a menu's accelerator stalls Playwright's keys.))
    await page.keyboard.press("Meta+ArrowLeft");
    assert.equal((await pane()).active, "web/1");
    await page.keyboard.press("Shift+Meta+ArrowRight");
    assert.equal((await pane()).active, "web/1");
    await page.keyboard.type(`127.0.0.1:${site.address().port}/third`);
    // ((Enter and Escape move the focus into the page, another process, where Playwright's key
    // release waits forever: given to the field as events.))
    const barKey = (key) => page.evaluate(`(${DEEP})(".bar input").dispatchEvent(new KeyboardEvent("keydown", { key: ${JSON.stringify(key)}, bubbles: true, composed: true }))`);
    await barKey("Enter");
    await until(async () => (await label("web/1")) === "Third page");
    assert.equal((await bar()).hidden, true);
    assert.equal((await state()).cells["web/1"].url, `${base}/third`);
    // (Escape leaves it.)
    const now = await guest("/third");
    await now.keyboard.press("Meta+KeyL");
    await until(async () => (await bar())?.hidden === false);
    await barKey("Escape");
    await until(async () => (await bar()).hidden);
    // (Mod+Left/Right in the page: back, forward.)
    await now.keyboard.press("Meta+ArrowLeft");
    await until(async () => (await label("web/1")) === "Hello page");
    const back = await guest("/hello");
    await back.keyboard.press("Meta+ArrowRight");
    await until(async () => (await label("web/1")) === "Third page");
    await (await guest("/third")).keyboard.press("Meta+ArrowLeft");
    await until(async () => (await label("web/1")) === "Hello page");
    assert.deepEqual(await pane(), { tabs: ["cq/main", "web/1"], active: "web/1" });

    await hello.click("#t", { modifiers: ["Meta"] });
    await until(async () => (await pane()).tabs.includes("web/2"));
    await hello.click("#t", { button: "middle" });
    await until(async () => (await pane()).tabs.includes("web/3"));
    assert.deepEqual(await pane(), { tabs: ["cq/main", "web/1", "web/2", "web/3"], active: "web/1" });
    await until(async () => (await label("web/2")) === "Third page");

    await hello.click("#b");
    await until(async () => (await pane()).tabs.includes("web/4"));
    assert.deepEqual(await pane(), { tabs: ["cq/main", "web/1", "web/4", "web/2", "web/3"], active: "web/4" });

    await hello.click("#f");
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(hello.url(), `${base}/hello`);

    // (Cmd+W, typed in a page: buche's, it closes the tab shown. A tab opened behind, once shown,
    // too: the first /third page is web/2's.)
    const [inBack, , shown] = app.windows().filter((w) => w.url() === `${base}/third`);
    await shown.keyboard.press("Meta+KeyW");
    await until(async () => !(await pane()).tabs.includes("web/4"));
    await page.evaluate(`(${DEEP})(".carreau-tab[data-tab='web/2']").click()`);
    await until(async () => (await pane()).active === "web/2");
    await inBack.keyboard.press("Meta+KeyW");
    await until(async () => !(await pane()).tabs.includes("web/2"));
    assert.deepEqual((await pane()).tabs, ["cq/main", "web/1", "web/3"]);
    assert.deepEqual(errors, []);
});
