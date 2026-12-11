// Links in buche's window (the page, through the web server): a link clicked in a cell opens a
// webpage tab beside it, shown; Mod+click or a middle click, not shown; closing it removes it.
// The "shell" is tests/fixtures/links-shell.mjs; the web, a local server. (In a browser, a
// webpage is an iframe: its title can't be read, the tab says the host.)

import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, before, test } from "node:test";
import { serve } from "../../src/server/web.ts";
import { root, useBrowser } from "./lib.mjs";
import { waitFor } from "./shell-lib.mjs";

const browser = useBrowser();
let site;
let buche;
before(async () => {
    site = createServer((_req, res) => {
        res.setHeader("content-type", "text/html");
        res.end("<!doctype html><title>Hello page</title><p>Hello <a href='/other'>other</a>");
    });
    await new Promise((ok) => site.listen(0, "127.0.0.1", ok));
    const url = `http://127.0.0.1:${site.address().port}/hello`;
    buche = await serve({ command: `${JSON.stringify(process.execPath)} tests/fixtures/links-shell.mjs`, cwd: root, env: { ...process.env, LINK_URL: url } });
});
after(() => {
    buche?.close();
    site?.close();
});

const DEEP = (sel) => {
    const walk = (r) => {
        for (const el of r.querySelectorAll("*")) {
            if (el.matches(sel)) return el;
            const inner = el.shadowRoot && walk(el.shadowRoot);
            if (inner) return inner;
        }
        return null;
    };
    return walk(document);
};

test("links: a click opens a webpage tab beside its cell; Mod+click and a middle click, behind; closed, gone", async () => {
    const page = await browser().newPage({ viewport: { width: 900, height: 600 } });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(buche.url);
    const state = () => page.evaluate(() => window.__buche.snapshot().state);
    const pane = async () => {
        const root = (await state())?.layout?.root;
        if (!root) return { tabs: [] };
        return { tabs: root.tabs.map((t) => t.id), active: root.tabs[root.active]?.id };
    };
    await waitFor(page, async () => (await pane()).tabs.includes("cq/main"));
    const link = await waitFor(page, () => page.evaluateHandle(`(${DEEP})("a.link")`).then((h) => h.asElement()));
    const host = `127.0.0.1:${site.address().port}`;

    await link.click();
    await waitFor(page, async () => (await pane()).tabs.includes("web/1"));
    assert.deepEqual(await pane(), { tabs: ["cq/main", "web/1"], active: "web/1" });
    const s = await state();
    assert.deepEqual(s.cells["web/1"], { $component: "buche:webpage", url: `http://${host}/hello` });
    assert.deepEqual(s.tabs["web/1"], { label: { parts: [{ text: host, style: "sans" }] } });
    // (Drawn: an iframe in a browser, loading the page.)
    const frame = await waitFor(page, () => page.evaluateHandle(`(${DEEP})("iframe")`).then((h) => h.asElement()));
    assert.equal(await frame.getAttribute("src"), `http://${host}/hello`);
    assert.match(page.url(), /^http:\/\/127\.0\.0\.1:\d+\/$/);

    // (Behind, beside the cell, in the order clicked.)
    await page.evaluate(`(${DEEP})(".carreau-tab[data-tab='cq/main']")?.click()`);
    await waitFor(page, async () => (await pane()).active === "cq/main");
    const again = await page.evaluateHandle(`(${DEEP})("a.link")`).then((h) => h.asElement());
    await again.click({ modifiers: ["ControlOrMeta"] });
    await waitFor(page, async () => (await pane()).tabs.includes("web/2"));
    assert.deepEqual(await pane(), { tabs: ["cq/main", "web/2", "web/1"], active: "cq/main" });
    await again.click({ button: "middle" });
    await waitFor(page, async () => (await pane()).tabs.includes("web/3"));
    assert.deepEqual(await pane(), { tabs: ["cq/main", "web/2", "web/3", "web/1"], active: "cq/main" });

    // (Closed: its cell goes.)
    await page.evaluate(`(${DEEP})(".carreau-tab[data-tab='web/2']").dispatchEvent(new MouseEvent("auxclick", { button: 1, bubbles: true, composed: true }))`);
    await waitFor(page, async () => !(await pane()).tabs.includes("web/2"));
    assert.equal((await state()).cells["web/2"], undefined);
    assert.deepEqual(errors, []);
});
