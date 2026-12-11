// The runtime in a browser (Playwright, headless Chromium): the demo
// (tests/fixtures/demo.json), and a lab of components made to test the edges
// (isolation, filtering, slow and hung components). `npm run e2e`, after
// `npm run build`.

import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { loadComponents } from "../../src/server/components.ts";
import { commits, pageFile, readJson, ready, root, tempDir, useBrowser, watch } from "./lib.mjs";

const demo = pageFile("demo", readJson("tests/fixtures/demo.json"), await loadComponents(join(root, "tests/fixtures/demo.components.mjs")));

// ── The lab ─────────────────────────────────────────────────────────────────

const lab = {
    "": {
        "lab:root": (node, ctx) => ctx.h("div", null, Object.keys(node).filter((k) => k[0] !== "$").map((k) => ctx.render(k))),
        "lab:outer": {
            style: "div { color: rgb(255, 0, 0); } .fixed { position: fixed; inset: 0; background: rgb(0, 255, 0); }",
            render: (node, ctx) =>
                ctx.h("div", { class: "o" }, "outer", ctx.render("inner"), ctx.h("span", { class: "fixed" })),
        },
        "lab:inner": (node, ctx) => ctx.h("div", { class: "i" }, "inner"),
        "lab:evil": (node, ctx) =>
            ctx.h(
                "div",
                { class: "e" },
                ctx.h("script", null, "window.pwned = 1"),
                ctx.h("iframe", { src: "about:blank" }),
                ctx.h("a", { href: "javascript:window.pwned=2", onclick: "window.pwned=3", id: "a" }, "link"),
                ctx.h("img", { src: "x", onerror: "window.pwned=4", id: "img" }),
                ctx.h("div", { popover: "", id: "pop" }, "pop"),
            ),
        // (Counted work: in a compartment, Date.now() is NaN, by design.)
        "lab:slow": (node, ctx) =>
            ctx.h("button", { onClick: () => { let x = 0; for (let i = 0; i < 1.5e8; i++) x += i % 7; ctx.set("n", node.n + 1 + (x < 0 ? 1 : 0)); } }, `slow ${node.n}`),
        "lab:hang": (node, ctx) => ctx.h("button", { onClick: () => { for (;;); } }, `hang ${node.n}`),
        "lab:quick": (node, ctx) => ctx.h("button", { onClick: () => ctx.set("n", node.n + 1) }, `quick ${node.n}`),
    },
};
const labState = {
    $component: "lab:root",
    outer: { $component: "lab:outer", inner: { $component: "lab:inner" } },
    evil: { $component: "lab:evil" },
    slow: { $scope: "slow", $component: "lab:slow", n: 0 },
    hang: { $scope: "hang", $component: "lab:hang", n: 0 },
    quick: { $scope: "quick", $component: "lab:quick", n: 0 },
};
// (No inheritance: the lab's scopes get its components too.)
const labDir = await loadComponents(writeComponents("lab", lab[""], ["", "slow", "hang", "quick"]));
/** A component map with `defs` in each of `scopes`. */
function writeComponents(name, defs, scopes = [""]) {
    const f = join(tempDir(), `${name}.components.mjs`);
    const src = (v) => (typeof v === "function" ? v.toString() : `{ style: ${JSON.stringify(v.style)}, render: ${v.render.toString()} }`);
    const body = Object.entries(defs).map(([k, v]) => `${JSON.stringify(k)}: ${JSON.stringify(src(v))}`).join(",\n");
    writeFileSync(f, `export default { ${scopes.map((s) => `${JSON.stringify(s)}: { ${body} }`).join(",\n")} };`);
    return f;
}
const labPage = pageFile("lab", labState, labDir, { workers: 2, hangMs: 600, slowMs: 60 });

// ── Harness ─────────────────────────────────────────────────────────────────

const browser = useBrowser();

async function open(file) {
    const page = await browser().newPage({ viewport: { width: 900, height: 700 } });
    const w = watch(page);
    await page.goto(`file://${file}`);
    await ready(page);
    await page.waitForTimeout(300);
    const stats = () => page.evaluate(() => __buche.stats());
    return { ...w, stats };
}

// ── The demo ────────────────────────────────────────────────────────────────

test("demo: every instance comes up; scopes are handles; compartments have no globals", async () => {
    const { page, errors, take } = await open(demo);
    const evs = await take();
    assert.deepEqual(
        evs.filter((e) => e.event === "ready").map((e) => e.instance).sort(),
        ["", "/panels/@files", "/panels/@notes", "/panels/@notes|/sketch"],
    );
    assert.ok(await page.getByText("holds them as handles (handle, handle)").isVisible());
    assert.ok(await page.getByText("globals: undefined/undefined/undefined").isVisible());
    assert.ok(await page.getByText("I can see: $id, $scope, $component, text, sketch").isVisible());
    assert.deepEqual(errors, []);
    await page.close();
});

test("demo: clicks, checkboxes, a draft in the overlay (Enter prevented), at the root", async () => {
    const { page, errors, take, snap } = await open(demo);
    await take();
    await page.getByRole("button", { name: "+1" }).click();
    let evs = await take();
    assert.deepEqual(commits(evs)[0].patch, [{ op: "replace", path: "/count", value: 1 }]);
    assert.deepEqual(commits(evs)[0].message, { action: "increment" });
    assert.ok(await page.getByText("count: 1").isVisible());

    await page.getByRole("checkbox").nth(1).check();
    evs = await take();
    assert.deepEqual(commits(evs)[0].patch, [{ op: "replace", path: "/todos/1/done", value: true }]);

    const draft = page.getByPlaceholder(/new todo/);
    await draft.click();
    await page.keyboard.type("milk", { delay: 20 });
    evs = await take();
    assert.equal(await draft.inputValue(), "milk", "typing isn't clobbered by the round trip");
    assert.ok(commits(evs).every((c) => !c.patch && c.local), "a draft is overlay only");
    assert.equal((await snap()).overlay[""]["/draft"].local, "milk");
    await page.keyboard.press("Enter");
    evs = await take();
    assert.deepEqual(commits(evs).at(-1).message, { action: "add", text: "milk" });
    assert.equal(await draft.inputValue(), "");
    assert.deepEqual(errors, []);
    await page.close();
});

test("demo: nested scopes commit on their own; the root does not re-run", async () => {
    const { page, errors, take, stats } = await open(demo);
    await take();
    const jobs = (await stats()).instances[""].jobs;
    const pad = page.locator("textarea");
    await pad.click();
    await page.keyboard.press("End");
    await page.keyboard.type(" ok", { delay: 20 });
    let evs = await take();
    assert.ok(commits(evs).every((c) => c.instance === "/panels/@notes"));
    assert.match(await pad.inputValue(), / ok$/);

    const svg = page.locator("svg");
    const box = await svg.boundingBox();
    await page.mouse.click(box.x + 200, box.y + 50);
    evs = await take();
    const c = commits(evs)[0];
    assert.equal(c.instance, "/panels/@notes|/sketch");
    assert.deepEqual(c.patch, [{ op: "add", path: "/dots/-", value: [200, 50] }]);
    assert.equal(await page.locator("circle").count(), 7);
    assert.equal((await stats()).instances[""].jobs, jobs, "the root instance got no job at all");
    assert.deepEqual(errors, []);
    await page.close();
});

test("demo: overlay state (a sort, a scroll) survives a repaint; a patch from the process redraws", async () => {
    const { page, errors, take, snap } = await open(demo);
    await take();
    await page.getByText("size", { exact: true }).click();
    await take();
    const names = () => page.locator("td:first-child").allTextContents();
    assert.deepEqual(await names(), ["package.json", "design.md", "runtime.js"]);
    await page.getByText("A scrolled box").click();
    await page.locator(".log").evaluate((el) => (el.scrollTop = 40));
    await take(400);
    const s = await snap();
    assert.ok(s.overlay[""]["/"]?.keep?.log?.top > 0 || s.overlay[""][""]?.keep?.log?.top > 0);
    await page.evaluate((s) => __buche.boot({ state: s.state, directory: window.DIRECTORY, overlay: s.overlay }), s);
    await take(500);
    assert.deepEqual(await names(), ["package.json", "design.md", "runtime.js"]);
    assert.ok(await page.locator("details").evaluate((d) => d.open));
    assert.ok((await page.locator(".log").evaluate((el) => el.scrollTop)) > 0);

    await page.evaluate(() => __buche.patch([{ op: "replace", path: "/title", value: "Patched" }]));
    await take();
    assert.ok(await page.getByText("Patched").isVisible());
    assert.deepEqual(errors, []);
    await page.close();
});

// ── The lab ─────────────────────────────────────────────────────────────────

test("lab: a component's styles stay its own; what it paints stays in its box", async () => {
    const { page, errors } = await open(labPage);
    const colors = await page.evaluate(() => ({
        outer: getComputedStyle(__buche.boundary("#/outer").querySelector(".o")).color,
        inner: getComputedStyle(__buche.boundary("#/outer/inner").querySelector(".i")).color,
    }));
    assert.equal(colors.outer, "rgb(255, 0, 0)");
    assert.notEqual(colors.inner, "rgb(255, 0, 0)", "the parent's `div` rule does not reach the child");
    const clip = await page.evaluate(() => {
        const fixed = __buche.boundary("#/outer").querySelector(".fixed").getBoundingClientRect();
        const host = __buche.boundary("#/outer").getRootNode().host.getBoundingClientRect();
        return { fixed: [fixed.top, fixed.height], host: [host.top, host.height] };
    });
    assert.deepEqual(clip.fixed, clip.host, "position: fixed is relative to (and clipped by) the boundary");
    assert.deepEqual(errors, []);
    await page.close();
});

test("lab: what a component may not draw is filtered out", async () => {
    const { page, errors } = await open(labPage);
    const r = await page.evaluate(() => {
        const e = __buche.boundary("#/evil");
        return {
            scripts: e.querySelectorAll("script, iframe").length,
            blocked: e.querySelectorAll(".buche-blocked").length,
            href: e.querySelector("#a").getAttribute("href"),
            onclick: e.querySelector("#a").getAttribute("onclick"),
            onerror: e.querySelector("#img").getAttribute("onerror"),
            popover: e.querySelector("#pop").getAttribute("popover"),
            pwned: window.pwned ?? null,
        };
    });
    assert.deepEqual(r, { scripts: 0, blocked: 2, href: null, onclick: null, onerror: null, popover: null, pwned: null });
    assert.deepEqual(errors, []);
    await page.close();
});

test("lab: a slow instance moves to a worker of its own", async () => {
    const { page, take, stats } = await open(labPage);
    await take();
    for (let i = 0; i < 4; i++) {
        await page.getByRole("button", { name: /^slow/ }).click();
        await take(200);
    }
    const s = await stats();
    const w = s.workers.find((x) => x.insts.includes("/slow"));
    assert.ok(w.dedicated, JSON.stringify(s));
    assert.equal(w.insts.length, 1);
    assert.ok(await page.getByRole("button", { name: "slow 4" }).isVisible());
    await page.close();
});

test("lab: a hung instance's worker is killed; the others go on; three strikes and it stops", async () => {
    const { page, take, stats } = await open(labPage);
    await take();
    await page.getByRole("button", { name: /^hang/ }).click();
    await take(1200);
    let s = await stats();
    assert.equal(s.killed, 1);
    assert.equal(s.instances["/hang"].strikes, 1);
    assert.ok(s.workers.find((w) => w.insts.includes("/hang")).dedicated);
    // The others were restarted and still answer.
    await page.getByRole("button", { name: /^quick/ }).click();
    await take();
    assert.ok(await page.getByRole("button", { name: "quick 1" }).isVisible());
    for (let i = 0; i < 2; i++) {
        await page.getByRole("button", { name: /^hang/ }).click();
        await take(1200);
    }
    s = await stats();
    assert.equal(s.instances["/hang"].strikes, 3);
    const evs = await take();
    assert.ok(await page.getByText(/stopped: no answer/).isVisible());
    assert.ok(s.workers.every((w) => !w.insts.includes("/hang")));
    await page.getByRole("button", { name: /^quick/ }).click();
    await take();
    assert.ok(await page.getByRole("button", { name: "quick 2" }).isVisible());
    await page.close();
    void evs;
});

// ── Vomit: too much output, too many updates, too much motion ───────────────

const lab2 = {
    "lab2:root": (node, ctx) =>
        ctx.h(
            "div",
            null,
            ctx.render("capped", { limit: 100 }),
            ctx.render("panel", { limit: 30 }),
            ctx.render("counter"),
            ctx.render("spin"),
            ctx.render("pulse"),
            ctx.h("div", { style: "height: 3000px" }),
            ctx.render("far"),
            // (Last: uncapped, it takes the instance's whole limit, and what
            // came after it would be cut.)
            ctx.render("vomit"),
        ),
    "lab2:vomit": (node, ctx) => ctx.h("div", { class: "v" }, Array.from({ length: node.n }, (_, i) => ctx.h("span", null, String(i)))),
    "lab2:counter": (node, ctx) => ctx.h("b", { class: "count" }, String(node.n)),
    "lab2:spin": {
        style: "@keyframes spin { to { transform: rotate(360deg); } } i { display: inline-block; animation: spin 1s linear infinite; }",
        render: (node, ctx) => ctx.h("i", null, "spin"),
    },
    "lab2:pulse": {
        style: "@keyframes pulse { from { height: 10px; } to { height: 40px; } } i { display: block; width: 40px; background: red; animation: pulse 0.5s alternate infinite; }",
        render: (node, ctx) => ctx.h("i", null, ""),
    },
};
const lab2State = {
    $component: "lab2:root",
    vomit: { $component: "lab2:vomit", n: 200000 },
    capped: { $component: "lab2:vomit", n: 1000 },
    panel: { $scope: "v", $component: "lab2:vomit", n: 1000 },
    counter: { $component: "lab2:counter", n: 0 },
    spin: { $component: "lab2:spin" },
    pulse: { $component: "lab2:pulse" },
    far: { $component: "lab2:pulse" },
};
const lab2Page = pageFile("lab2", lab2State, await loadComponents(writeComponents("lab2", lab2, ["", "v"])));

test("vomit: output past a limit is cut (the instance's default, a subtree's, a nested scope's)", async () => {
    const { page, errors, take } = await open(lab2Page);
    await page.waitForTimeout(500);
    const evs = await take();
    const cut = evs.filter((e) => e.event === "truncated").map((e) => [e.instance, e.boundary, e.limit]);
    assert.deepEqual(cut.sort(), [["", "#/capped", 100], ["", "#/vomit", 100000], ["/panel", "/panel#", 30]].sort());
    const counts = await page.evaluate(() => ({
        vomit: __buche.boundary("#/vomit").querySelectorAll("span").length,
        capped: __buche.boundary("#/capped").querySelectorAll("span").length,
        panel: __buche.boundary("/panel#").querySelectorAll("span").length,
        marker: __buche.boundary("#/vomit").querySelector(".buche-truncated")?.textContent,
    }));
    // (A limit of N nodes: the div, then span/text pairs, and a last span whose text didn't fit.)
    assert.deepEqual([counts.vomit, counts.capped, counts.panel], [50000, 50, 15]);
    assert.match(counts.marker, /more than 100000 nodes/);
    assert.deepEqual(errors, []);
    await page.close();
});

test("vomit: a storm of patches draws far fewer times, ending at the latest", async () => {
    const { page, take, stats } = await open(lab2Page);
    await take(500);
    const before = (await stats()).instances[""].renders;
    await page.evaluate(() => {
        for (let i = 1; i <= 300; i++) {
            __buche.patch([{ op: "replace", path: "/counter/n", value: i }]);
        }
    });
    await take(800);
    const s = await stats();
    const drawn = s.instances[""].renders - before;
    assert.ok(drawn >= 1 && drawn < 20, `drew ${drawn} times for 300 patches`);
    assert.equal(await page.evaluate(() => __buche.boundary("#/counter").textContent), "300");
    await page.close();
});

test("motion: sheets are profiled; heavy animations off screen pause, compositor ones don't; long frames pause the rest", async () => {
    const { page, stats } = await open(lab2Page);
    await page.waitForTimeout(1500);
    let s = await stats();
    const profiles = Object.values(s.sheets);
    assert.ok(profiles.some((p) => p.keyframes.spin?.join() === "transform" && p.infinite && !p.heavy));
    assert.ok(profiles.some((p) => p.keyframes.pulse?.join() === "height" && p.infinite && p.heavy));
    assert.deepEqual(
        Object.fromEntries(Object.entries(s.motion).map(([id, m]) => [id, [m.heavy, m.visible, m.paused]])),
        { "#/spin": [0, true, false], "#/pulse": [1, true, false], "#/far": [1, false, true] },
    );
    const state = (id) => page.evaluate((id) => __buche.boundary(id).getRootNode().getAnimations()[0]?.playState, id);
    assert.equal(await state("#/far"), "paused");
    assert.equal(await state("#/pulse"), "running");
    // Scrolled into view: it runs again.
    await page.evaluate(() => __buche.boundary("#/far").getRootNode().host.scrollIntoView());
    await page.waitForTimeout(400);
    assert.equal(await state("#/far"), "running");
    await page.evaluate(() => window.scrollTo(0, 0));
    // Long frames: the heavy ones on screen pause too; the compositor's run on.
    await page.evaluate(() => __buche.throttle(5000));
    assert.equal(await state("#/pulse"), "paused");
    assert.equal(await state("#/spin"), "running");
    s = await stats();
    assert.equal(s.motion["#/pulse"].paused, true);
    // Hosts contain their layout, paint and style.
    assert.equal(await page.evaluate(() => getComputedStyle(__buche.boundary("#/spin").getRootNode().host).contain), "content");
    await page.close();
});

// ── Timers ──────────────────────────────────────────────────────────────────

const lab3 = {
    "lab3:root": (node, ctx) => ctx.h("div", null, ctx.render("tip"), ctx.render("time"), ctx.render("stuck")),
    // A tooltip after 300 ms of hovering: the timer's callback sees the overlay as it is then.
    "lab3:tip": {
        style: ".tip { margin-left: 8px; color: var(--bu-accent); } .target { padding: 4px; border: 1px solid; }",
        render: (node, ctx) =>
            ctx.h(
                "span",
                {
                    class: "target",
                    onPointerEnter: () => {
                        ctx.setLocal({ hover: true });
                        ctx.after(300, (n, c) => c.local?.hover && c.setLocal({ hover: true, show: true }));
                    },
                    onPointerLeave: () => ctx.setLocal({}),
                },
                "hover me",
                ctx.local?.show ? ctx.h("span", { class: "tip" }, "a tooltip") : null,
            ),
    },
    "lab3:time": (node, ctx) =>
        ctx.h("button", { class: "time", onClick: () => { ctx.send("start"); ctx.after(200, (n, c) => c.send("fired")); } }, "time"),
    "lab3:stuck": (node, ctx) => ctx.h("button", { class: "stuck", onClick: () => ctx.after(50, () => { for (;;); }) }, "stuck"),
};
const lab3State = {
    $component: "lab3:root",
    tip: { $component: "lab3:tip" },
    time: { $scope: "time", $component: "lab3:time" },
    stuck: { $scope: "stuck", $component: "lab3:stuck" },
};
const lab3Page = pageFile("lab3", lab3State, await loadComponents(writeComponents("lab3", lab3, ["", "time", "stuck"])), { workers: 2, hangMs: 600 });

test("timers: a tooltip after a hover delay, not if the pointer leaves first", async () => {
    const { page, errors, take } = await open(lab3Page);
    await take();
    const tip = page.getByText("a tooltip");
    const target = page.getByText("hover me");
    await target.hover();
    await page.waitForTimeout(150);
    assert.equal(await tip.count(), 0, "not yet");
    await page.waitForTimeout(500);
    assert.equal(await tip.count(), 1, "after the delay");
    await page.mouse.move(600, 600);
    await page.waitForTimeout(200);
    assert.equal(await tip.count(), 0);
    // In and out before the delay: never.
    await target.hover();
    await page.waitForTimeout(100);
    await page.mouse.move(600, 600);
    await page.waitForTimeout(600);
    assert.equal(await tip.count(), 0);
    assert.deepEqual(errors, []);
    await page.close();
});

test("timers: never early, and not on the dot", async () => {
    const { page, take } = await open(lab3Page);
    await take();
    const delays = [];
    for (let i = 0; i < 8; i++) {
        await page.getByRole("button", { name: "time" }).click();
        await page.waitForTimeout(350);
        const evs = (await take(0)).filter((e) => e.event === "commit");
        const start = evs.find((e) => e.message === "start");
        const fired = evs.find((e) => e.message === "fired");
        delays.push(fired.t - start.t);
    }
    assert.ok(delays.every((d) => d >= 200 && d < 300), delays.join(", "));
    assert.ok(Math.max(...delays) - Math.min(...delays) > 2, `they vary: ${delays.map((d) => d.toFixed(1)).join(", ")}`);
    await page.close();
});

test("timers: a timer that hangs is a job like any: its worker is killed", async () => {
    const { page, take, stats } = await open(lab3Page);
    await take();
    await page.getByRole("button", { name: "stuck" }).click();
    await take(1200);
    const s = await stats();
    assert.equal(s.killed, 1);
    assert.equal(s.instances["/stuck"].strikes, 1);
    // The rest goes on.
    await page.getByRole("button", { name: "time" }).click();
    const evs = await take(500);
    assert.ok(evs.some((e) => e.message === "fired"));
    await page.close();
});

// ── Gestures: drags, sizes, keys, focus (src/host/gestures.ts) ─────────────

const lab4 = {
    "lab4:root": (node, ctx) => ctx.h("div", null, ctx.render("drag"), ctx.render("size"), ctx.render("keys"), ctx.render("focus")),
    "lab4:drag": {
        style: ".area { position: relative; width: 300px; height: 120px; background: #333; } .knob { position: absolute; left: 10px; top: 10px; width: 30px; height: 30px; background: #c84; transform: translate(var(--drag-dx, 0px), var(--drag-dy, 0px)); } .target { position: absolute; right: 10px; top: 10px; width: 60px; height: 60px; background: #48c; }",
        render: (node, ctx) =>
            ctx.h(
                "div",
                { class: "area", "data-measure": "area" },
                ctx.h("div", { class: "target", "data-measure": "target" }),
                ctx.h("div", {
                    class: "knob",
                    "data-measure": "knob",
                    drag: { label: "knob" },
                    onDragStart: (e) => ctx.send({ start: Object.keys(e.rects).sort(), over: e.over }),
                    onDragMove: (e) => ctx.send({ move: e.over[0] ?? null }),
                    onDragEnd: (e) => ctx.send({ end: [e.dx, e.dy], over: e.over, cancelled: e.cancelled }),
                }),
            ),
    },
    "lab4:size": (node, ctx) => ctx.h("div", { style: "width: 50%; height: 20px; background: #555", onResize: (e) => ctx.send({ size: [e.width, e.height] }) }),
    "lab4:keys": (node, ctx) => ctx.h("div", { keys: { chords: ["Alt+KeyK"], hold: ["Alt+KeyH"] }, onKey: (e) => ctx.send({ key: `${e.type}:${e.code}` }) }, "keys"),
    "lab4:focus": {
        style: "input { width: 100px; }",
        render: (node, ctx) =>
            ctx.h("div", null, ctx.h("button", { onClick: () => ctx.setLocal((ctx.local ?? 0) + 1) }, "focus it"), ctx.h("input", { class: "f", focus: ctx.local ?? null })),
    },
};
const lab4State = {
    $component: "lab4:root",
    drag: { $component: "lab4:drag" },
    size: { $component: "lab4:size" },
    keys: { $component: "lab4:keys" },
    focus: { $scope: "f", $component: "lab4:focus" },
};
const lab4Page = pageFile("lab4", lab4State, await loadComponents(writeComponents("lab4", lab4, ["", "f"])));

test("gestures: a drag's events carry the geometry and what's under the pointer; CSS follows it live", async () => {
    const { page, errors, take } = await open(lab4Page);
    await take();
    const knob = await page.evaluate(() => {
        const r = __buche.boundary("#/drag").querySelector(".knob").getBoundingClientRect();
        const t = __buche.boundary("#/drag").querySelector(".target").getBoundingClientRect();
        return { x: r.x + 15, y: r.y + 15, tx: t.x + 30, ty: t.y + 30 };
    });
    await page.mouse.move(knob.x, knob.y);
    await page.mouse.down();
    await page.mouse.move(knob.x + 20, knob.y + 5, { steps: 3 });
    await page.mouse.move(knob.tx, knob.ty, { steps: 10 });
    await page.waitForTimeout(100);
    const live = await page.evaluate(() => __buche.boundary("#/drag").querySelector(".knob").style.getPropertyValue("--drag-dx"));
    await page.mouse.up();
    const msgs = (await take()).filter((e) => e.event === "commit").map((e) => e.message);
    assert.deepEqual(msgs[0].start, ["area", "knob", "target"]);
    assert.ok(msgs.some((m) => m.move === "target"), JSON.stringify(msgs));
    const end = msgs.find((m) => m.end);
    assert.equal(end.cancelled, false);
    assert.ok(end.end[0] > 150 && end.over.includes("target"), JSON.stringify(end));
    assert.ok(parseFloat(live) > 150, `--drag-dx during the drag: ${live}`);
    assert.deepEqual(errors, []);
    await page.close();
});

test("gestures: onResize reports sizes (throttled); keys reach their element whatever has the focus; a held mode captures at once", async () => {
    const { page, take } = await open(lab4Page);
    let msgs = (await take()).filter((e) => e.event === "commit").map((e) => e.message);
    const first = msgs.find((m) => m.size);
    assert.ok(first && first.size[1] === 20, JSON.stringify(msgs));
    await page.setViewportSize({ width: 700, height: 700 });
    msgs = (await take(400)).filter((e) => e.event === "commit").map((e) => e.message);
    assert.ok(msgs.some((m) => m.size && m.size[0] < first.size[0]), JSON.stringify(msgs));
    // A field in another scope has the focus: the chord goes to the keys element, not the field.
    await page.locator("input.f").click();
    await page.keyboard.press("Alt+KeyK");
    msgs = (await take()).filter((e) => e.event === "commit").map((e) => e.message);
    assert.deepEqual(msgs.map((m) => m.key), ["keydown:KeyK"]);
    // Held: Alt+H, then keys at once (no round trip in between), until Alt is released.
    await page.keyboard.down("Alt");
    await page.keyboard.press("KeyH");
    await page.keyboard.press("KeyJ");
    await page.keyboard.up("Alt");
    await page.keyboard.press("KeyL");
    msgs = (await take()).filter((e) => e.event === "commit").map((e) => e.message);
    const keys = msgs.map((m) => m.key);
    assert.ok(keys.includes("keydown:KeyH") && keys.includes("keydown:KeyJ") && keys.includes("keyup:AltLeft"), keys.join(" "));
    assert.ok(!keys.includes("keydown:KeyL"), "after the mode, keys go where they go");
    assert.equal(await page.locator("input.f").inputValue(), "l");
    await page.close();
});

test("gestures: a focus token puts the focus there", async () => {
    const { page, take } = await open(lab4Page);
    await take();
    await page.getByRole("button", { name: "focus it" }).click();
    await take(300);
    const focused = await page.evaluate(() => {
        let a = document.activeElement;
        while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement;
        return a?.className;
    });
    assert.equal(focused, "f");
    await page.close();
});

// ── Scrolling: stick to the end, wheel sideways ─────────────────────────────

const lab5 = {
    "lab5:root": (node, ctx) => ctx.h("div", null, ctx.render("log"), ctx.render("strip")),
    "lab5:log": (node, ctx) =>
        ctx.h("div", { class: "log", style: "height: 100px; overflow-y: auto", stick: "bottom" }, node.lines.map((l, i) => ctx.h("div", { key: i }, l))),
    "lab5:strip": (node, ctx) =>
        ctx.h("div", { class: "strip", style: "width: 200px; overflow-x: auto; white-space: nowrap", wheel: "horizontal" }, Array.from({ length: 40 }, (_, i) => ctx.h("span", null, ` item ${i} `))),
};
const lab5State = {
    $component: "lab5:root",
    log: { $component: "lab5:log", lines: Array.from({ length: 20 }, (_, i) => `line ${i}`) },
    strip: { $component: "lab5:strip" },
};
const lab5Page = pageFile("lab5", lab5State, await loadComponents(writeComponents("lab5", lab5)));

test("scrolling: a sticky scroller stays at its end as it grows, unless scrolled away; a wheel scrolls sideways", async () => {
    const { page, take } = await open(lab5Page);
    await take();
    const log = () =>
        page.evaluate(() => {
            const el = __buche.boundary("#/log").querySelector(".log");
            return { top: el.scrollTop, max: el.scrollHeight - el.clientHeight };
        });
    let s = await log();
    assert.ok(s.max > 0 && s.top >= s.max - 1, JSON.stringify(s));
    await page.evaluate(() => __buche.patch([{ op: "add", path: "/log/lines/-", value: "more" }, { op: "add", path: "/log/lines/-", value: "more" }]));
    await take(300);
    s = await log();
    assert.ok(s.top >= s.max - 1, `still at the end: ${JSON.stringify(s)}`);
    await page.evaluate(() => {
        const el = __buche.boundary("#/log").querySelector(".log");
        el.scrollTop = 0;
    });
    await page.waitForTimeout(100);
    await page.evaluate(() => __buche.patch([{ op: "add", path: "/log/lines/-", value: "again" }]));
    await take(300);
    assert.equal((await log()).top, 0, "scrolled away: it stays put");
    const strip = await page.evaluate(() => {
        const r = __buche.boundary("#/strip").querySelector(".strip").getBoundingClientRect();
        return { x: r.x + 50, y: r.y + 5 };
    });
    await page.mouse.move(strip.x, strip.y);
    await page.mouse.wheel(0, 120);
    await page.waitForTimeout(150);
    assert.ok((await page.evaluate(() => __buche.boundary("#/strip").querySelector(".strip").scrollLeft)) > 0);
    await page.close();
});

// ── Memos ───────────────────────────────────────────────────────────────────

const lab6 = {
    // Rows in two lists (those before `split`, those after): a row moving from one to the other
    // is the same element, moved.
    "lab6:lists": (node, ctx) => {
        const row = (r) => ctx.memo(r.id, [r, node.sel === r.id], () => ctx.h("li", { class: node.sel === r.id ? "sel" : "", "data-id": r.id }, r.label, ctx.memo(`n${r.id}`, [r.label], () => ctx.h("b", null, r.label.length))));
        return ctx.h("div", null, ctx.h("ul", { class: "a" }, node.rows.slice(0, node.split).map(row)), ctx.h("ul", { class: "b" }, node.rows.slice(node.split).map(row)));
    },
};
const lab6State = { $component: "lab6:lists", sel: "a", split: 2, rows: ["a", "b", "c", "d"].map((id) => ({ id, label: id.toUpperCase() })) };
const lab6Page = pageFile("lab6", lab6State, await loadComponents(writeComponents("lab6", lab6)));

test("memos: the same elements while their deps hold, moved where they go; drawn again when they change", async () => {
    const { page, errors, take } = await open(lab6Page);
    await take();
    // Tag every element, to tell later whether it's the same one.
    const tag = () => page.evaluate(() => __buche.boundary("#").querySelectorAll("li, b").forEach((el, i) => (el.__tag = `${el.tagName}${i}`)));
    const look = () =>
        page.evaluate(() =>
            ["a", "b"].map((u) => [...__buche.boundary("#").querySelectorAll(`ul.${u} > li`)].map((li) => `${li.dataset.id}${li.className ? "*" : ""}:${li.__tag ?? "new"}:${li.querySelector("b").__tag ?? "new"}:${li.textContent}`)),
        );
    await tag();
    // The selection moves: a and b drawn again (the same elements, patched), c and d untouched.
    await page.evaluate(() => __buche.patch([{ op: "replace", path: "/sel", value: "b" }]));
    await take();
    assert.deepEqual(await look(), [["a:LI0:B1:A1", "b*:LI2:B3:B1"], ["c:LI4:B5:C1", "d:LI6:B7:D1"]]);
    // A row crosses to the other list, one changes its label, one goes.
    await page.evaluate(() => __buche.patch([
        { op: "replace", path: "/split", value: 1 },
        { op: "replace", path: "/rows/3/label", value: "DDD" },
        { op: "remove", path: "/rows/2" },
    ]));
    await take();
    assert.deepEqual(await look(), [["a:LI0:B1:A1"], ["b*:LI2:B3:B1", "d:LI6:B7:DDD3"]]);
    // Again, untouched: nothing moves, and nothing is lost.
    await page.evaluate(() => __buche.patch([{ op: "add", path: "/x", value: 1 }]));
    await take();
    assert.deepEqual(await look(), [["a:LI0:B1:A1"], ["b*:LI2:B3:B1", "d:LI6:B7:DDD3"]]);
    // Back across.
    await page.evaluate(() => __buche.patch([{ op: "replace", path: "/split", value: 3 }]));
    await take();
    assert.deepEqual(await look(), [["a:LI0:B1:A1", "b*:LI2:B3:B1", "d:LI6:B7:DDD3"], []]);
    assert.deepEqual(errors, []);
    await page.close();
});

// ── Moving to a worker of its own ───────────────────────────────────────────

const lab7 = {
    // Slow on purpose (counted work: no clock in a compartment): it moves to a worker of its own.
    "lab7:slow": (node, ctx) => {
        let x = 0;
        for (let i = 0; i < 4e7; i++) x += i % 7;
        const n = ctx.state?.n ?? 0;
        return ctx.h("button", { class: "slow", "data-x": x < 0 ? 1 : 0, onClick: () => ctx.setState({ n: n + 1 }) }, `count ${n}`);
    },
};
const lab7Page = pageFile("lab7", { $component: "lab7:slow" }, await loadComponents(writeComponents("lab7", lab7)), { workers: 2, slowMs: 20, hangMs: 5000 });

test("moving: an instance moved to a worker of its own keeps its ephemeral state", async () => {
    const { page, errors, stats } = await open(lab7Page);
    const button = () => page.evaluate(() => __buche.boundary("#").querySelector(".slow").textContent);
    for (let i = 1; i <= 6; i++) {
        await page.evaluate(() => __buche.boundary("#").querySelector(".slow").click());
        await page.waitForFunction((i) => __buche.boundary("#")?.querySelector(".slow")?.textContent === `count ${i}`, i, { timeout: 5000 }).catch(async (e) => {
            console.log("stalled at", i, await button(), JSON.stringify((await stats()).workers));
            throw e;
        });
    }
    const s = await stats();
    assert.ok(s.workers.some((w) => w.dedicated && w.insts.includes("")), JSON.stringify(s.workers));
    assert.equal(await button(), "count 6");
    assert.deepEqual(errors, []);
    await page.close();
});
