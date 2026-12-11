// The action registry (from carreau's tests/test-actions.mjs).
import * as M from "../../src/components/carreau/core/model.ts";
import { ActionRegistry, carreauActions, refKey } from "../../src/components/carreau/core/actions.ts";
import { check, wsOf } from "./lib.mjs";
import * as mod_menus from "../../src/components/carreau/core/menus.ts";
import * as mod_workspace from "../../src/components/carreau/core/workspace.ts";

const throws = (fn, re) => { try { fn(); return false; } catch (e) { return !re || re.test(e.message); } };

// A throwaway registry.
{
  const reg = new ActionRegistry();
  let ran = [];
  reg.define({ id: "x", title: "X", categories: ["test"], run: () => ran.push("x") });
  reg.define({
    id: "go",
    title: (a) => `Go ${a.target}`,
    description: (a) => `Go to the ${a.target}`,
    categories: ["test"],
    params: { target: { values: ["left", "right", "tab"] }, into: { default: false } },
    check: (a) => (a.into && a.target === "tab" ? "`into` needs a direction" : null),
    run: (_ctx, a) => ran.push(`go ${a.target} ${a.into}`),
    enabled: (ctx) => ctx.ok,
  });
  reg.define({ id: "d", title: "D", description: "A d", categories: ["test"], run: () => {} });

  const rx = reg.resolve("x");
  check("an action without params resolves to { id } without args", rx.id === "x" && !("args" in rx));
  const g = reg.resolve("go", { target: "left" });
  check("defaults are filled", g.args.target === "left" && g.args.into === false);
  check("args keys in the order of params", Object.keys(g.args).join() === "target,into");
  check("refKey: sorted args", refKey(reg.resolve("go", { into: true, target: "left" })) === "go?into=true&target=left");
  check("unknown action throws", throws(() => reg.resolve("nope"), /unknown action "nope"/));
  check("unknown argument throws", throws(() => reg.resolve("go", { target: "left", side: 1 }), /go: unknown argument "side"/));
  check("missing argument throws", throws(() => reg.resolve("go"), /go: missing argument "target"/));
  check("value not allowed throws", throws(() => reg.resolve("go", { target: "up" }), /go: target: expected one of left, right, tab/));
  check("check's message throws", throws(() => reg.resolve("go", { target: "tab", into: true }), /needs a direction/));
  check("refKey: equal for references written differently", refKey(reg.resolve("go", { target: "left" })) === refKey(reg.resolve("go", { into: false, target: "left" })));
  check("refKey: no args is the id", refKey({ id: "x" }) === "x" && refKey({ id: "x", args: {} }) === "x");
  check("define twice throws", throws(() => reg.define({ id: "x", title: "X2", categories: [], run: () => {} })));
  reg.define({ id: "x", title: "X2", categories: ["test"], run: () => ran.push("x2") }, { override: true });
  check("define with override replaces", reg.title({ id: "x" }) === "X2");
  reg.run({}, { id: "x" });
  reg.run({}, g);
  check("run runs the definition", ran.join("|") === "x2|go left false");
  let threw = false;
  try { reg.run({}, { id: "unknown" }); } catch { threw = true; }
  check("run on an unknown id does nothing", !threw && ran.length === 2);
  check("enabled without a predicate is true", reg.enabled({}, { id: "x" }) === true);
  check("enabled with a predicate", reg.enabled({ ok: false }, g) === false && reg.enabled({ ok: true }, g) === true);
  check("title as a function of args", reg.title(g) === "Go left");
  check("description: a string", reg.description({ id: "d" }) === "A d");
  check("description: a function of args", reg.description(g) === "Go to the left");
  check("description: the title when absent", reg.description({ id: "x" }) === "X2");
  check("list in definition order", reg.list().map((d) => d.id).join() === "x,go,d");
}

// Carreau's actions.
{
  const A = carreauActions;
  const D = ["left", "right", "up", "down"];
  const refs = [
    ...["nextTab", "prevTab", "parent", "root", "child", "undo", "redo", "unexpand", "maximize", "restore"].map((id) => ({ id })),
    ...["focus", "expand", "swap"].flatMap((id) => D.map((target) => ({ id, args: { target } }))),
    ...["toggleMaximize", "float", "closeTab", "closePane", "forceCloseTab", "group", "collapse", "renameTab", "namePane", "mark", "moveMarked", "clear"].map((id) => ({ id })),
    ...["width", "height"].flatMap((axis) => ["grow", "shrink"].map((by) => ({ id: "resize", args: { axis, by } }))),
    ...["tab", "float", ...D].map((target) => ({ id: "insert", args: { target } })),
    ...["insert", "move"].flatMap((id) => D.map((target) => ({ id, args: { target, into: true } }))),
    ...D.map((target) => ({ id: "move", args: { target } })),
  ];
  const bad = refs.filter((r) => throws(() => A.resolve(r.id, r.args)));
  check(`every action resolves (${refs.length})${bad.length ? `: not ${bad.map(refKey).join(", ")}` : ""}`, !bad.length);
  check("insert into left's key", refKey(A.resolve("insert", { target: "left", into: true })) === "insert?into=true&target=left");
  check("insert {target: tab, into: true} throws", throws(() => A.resolve("insert", { target: "tab", into: true })));
  check("insert left's title", A.title(A.resolve("insert", { target: "left" })) === "New cell to the left");
  const defs = A.list();
  check("every definition has lowercase categories", defs.every((d) => d.categories.length && d.categories.every((c) => c === c.toLowerCase())));
  check("forceCloseTab is advanced", A.get("forceCloseTab").categories.includes("advanced"));
  check("every definition has a description", defs.every((d) => d.description !== undefined));
  check("insert into up's description", A.description(A.resolve("insert", { target: "up", into: true })) === "Open a new tab in the pane above, or in a new pane there if there is none");
  check("resize's description", A.description(A.resolve("resize", { axis: "height", by: "shrink" })) === "Make the focused cell shorter");

  // Behavior, with a workspace (actions that need the view can't run here).
  const { Workspace } = mod_workspace;
  const { row, pane, serialize, clone } = M;
  const tree = row([pane(["a", "b"]), pane(["c", "d"])]);
  const make = () => {
    const ws = wsOf(clone(tree));
    ws.select({ id: ws.root.children[0].id });
    return ws;
  };
  const same = (a, b) => serialize(a.root) === serialize(b.root) && JSON.stringify(a.selection) === JSON.stringify(b.selection);
  const run = (ws, name, args) => A.run({ ws, view: null }, A.resolve(name, args));
  {
    const a = make(), b = make();
    run(a, "focus", { target: "right" });
    b.focus("right");
    check("focus {target: right} = ws.focus(right)", same(a, b) && a.selection.id !== make().selection.id);
  }
  {
    const a = make(), b = make();
    run(a, "nextTab");
    b.cycleTab(1);
    check("nextTab = ws.cycleTab(1)", same(a, b));
  }
  {
    const a = make(), b = make();
    const before = serialize(a.root);
    run(a, "swap", { target: "right" });
    b.swap("right");
    const swapped = same(a, b) && serialize(a.root) !== before;
    run(a, "undo");
    b.undo();
    check("swap then undo = the workspace's", swapped && same(a, b) && serialize(a.root) === before);
  }

  // Menus: what shows, and labels, from the context.
  {
    const ws = make();
    const p = ws.root.children[0];
    const ctx = { ws, view: null, node: p.id };
    const ref = (n) => A.resolve(n);
    check("namePane's label: unnamed", A.label(ctx, ref("namePane")) === "Name pane…");
    check("removePaneName hidden on an unnamed pane", !A.visible(ctx, ref("removePaneName")));
    ws.namePane(p.id, "foo");
    check("namePane's label: named", A.label(ctx, ref("namePane")) === "Rename pane…");
    check("removePaneName shown on a named pane", A.visible(ctx, ref("removePaneName")));
    check("collapse hidden without a group", !A.visible(ctx, ref("collapse")));
    check("toggleStick hidden out of a stream", !A.visible(ctx, ref("toggleStick")));
    check("label: the title when the action has none", A.label(ctx, ref("closePane")) === "Close pane");
    check("visible without a menu context", A.visible({ ws, view: null }, ref("removePaneName")));
    const { PANE_MENU, TAB_MENU } = mod_menus;
    const names = (spec) => spec.flatMap((it) => ("action" in it ? [it] : "row" in it ? it.row : "submenu" in it ? names(it.items) : [{ action: it.namedPanes.action, args: { [it.namedPanes.arg]: "x" } }]));
    const bad = [...names(PANE_MENU), ...names(TAB_MENU)].filter((it) => throws(() => A.resolve(it.action, it.args)));
    check("the default menus name known actions", !bad.length);
  }
}


