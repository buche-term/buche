// Workspace logic (from carreau's tests/test-ws.mjs).
import * as M from "../../src/components/carreau/core/model.ts";
import { check, wsOf } from "./lib.mjs";

const { row, column, pane, serialize, panes, applyDropForest, scrollColumn, groupPane, normalizeTree } = M;

const strip = (s) => s.replace(/"weight": [\d.e-]+/g, (m) => `"weight": ${(+m.split(": ")[1]).toFixed(6)}`);

// row of rows collapses
{
  const ws = wsOf(row([row([pane(["a"]), pane(["b"])]), row([pane(["c"]), pane(["d"])], 2)]));
  check("row of rows flattened", ws.root.type === "row" && ws.root.children.length === 4 && ws.root.children.every((c) => c.type === "pane"));
  { const w = ws.root.children.map((c) => c.weight); check("weight ratios preserved (rescaled to average 1)", Math.abs(w[0] / w[2] - 0.5) < 1e-9 && Math.abs(w[1] / w[3] - 0.5) < 1e-9 && Math.abs(w.reduce((a, b) => a + b) - 4) < 1e-9); }
  const ws2 = wsOf(column([column([pane(["a"])]), pane(["b"])]));
  check("column of single column flattened", ws2.root.children.every((c) => c.type === "pane"));
}

// swap up/down & left/right restore
const build = () => column([row([pane(["U1"]), pane(["U2"])]), row([pane(["L"]), column([pane(["C"]), pane(["D"])]), pane(["R"])], 2)]);
for (const [a, b] of [["top", "bottom"], ["left", "right"], ["right", "left"], ["bottom", "top"]]) {
  const ws = wsOf(build());
  const c = panes(ws.root).find((p) => p.tabs[0].title === "C");
  ws.select({ id: c.id });
  const before = strip(serialize(ws.root));
  ws.swap(a);
  const mid = strip(serialize(ws.root));
  ws.swap(b);
  check(`swap ${a} then ${b} restores (changed in between: ${mid !== before})`, strip(serialize(ws.root)) === before && ws.selection.id === c.id);
}
// unexpand
{
  const ws = wsOf(build());
  const c = panes(ws.root).find((p) => p.tabs[0].title === "C");
  ws.select({ id: c.id });
  ws.expand("right"); const s1 = JSON.stringify(ws.selection);
  ws.expand("left");
  ws.expand("top");
  ws.unexpand(); ws.unexpand();
  check("unexpand twice returns to first expansion", JSON.stringify(ws.selection) === s1);
  ws.unexpand();
  check("unexpand back to pane", ws.selection.id === c.id && !ws.selection.range);
  ws.maximize(); ws.expand("right"); ws.unexpand();
  check("expand widens the maximization, unexpand doesn't narrow it", ws.maximized.id !== c.id || !!ws.maximized.range);
  ws.restore();
  ws.goParent();
  check("parent when unmaximized does not maximize", ws.maximized === null);
}
// maximization: only the maximize command changes it; cleared at the top level
{
  // row[ L, column[ row[A, B], C ] ]
  const root = row([pane(["L"]), column([row([pane(["A"]), pane(["B"])]), pane(["C"])])]);
  const ws = wsOf(root);
  const G = root.children[1]; // the column group
  ws.select({ id: G.id });
  ws.maximize();
  check("maximize a group", ws.maximized.id === G.id);
  ws.goChild(); ws.goChild();
  check("child, child: maximization unchanged", ws.maximized.id === G.id);
  ws.goParent();
  check("child, child, parent: still the original group", ws.maximized.id === G.id && ws.node(ws.selection.id).type === "row");
  ws.goParent();
  check("back on the group: still maximized", ws.maximized.id === G.id && ws.selection.id === G.id);
  ws.goParent();
  check("parent reaches the top level: maximization cleared", ws.selection.id === root.id && ws.maximized === null);
  // row[ L, column[ row[A, B], C ] ] inside a wrapper column, so that G's parent isn't the root
  const root2 = column([row([pane(["L"]), column([row([pane(["A"]), pane(["B"])]), pane(["C"])])]), pane(["Z"])]);
  const ws2 = wsOf(root2);
  const G2 = root2.children[0].children[1];
  const R2 = root2.children[0];
  ws2.select({ id: G2.children[0].id }); ws2.maximize();
  ws2.goParent();
  check("parent above the maximized group widens it", ws2.maximized.id === G2.id);
  ws2.goParent();
  check("parent again widens again", ws2.maximized.id === R2.id);
  ws2.goChild(); ws2.goChild();
  check("child, child don't narrow it", ws2.maximized.id === R2.id);
  ws2.select({ id: R2.children[0].id }); ws2.expand("right");
  check("expand within the maximized area doesn't change it", ws2.maximized.id === R2.id);
  ws2.unexpand();
  check("unexpand doesn't narrow it", ws2.maximized.id === R2.id);
  ws.select({ id: G.id }); ws.maximize();
  ws.select({ id: G.children[0].id });
  ws.toggleMaximize();
  check("M on a narrower selection maximizes it", ws.maximized?.id === G.children[0].id);
  ws.toggleMaximize();
  check("M on the maximized selection restores the previous view", ws.maximized?.id === G.id);
  ws.select({ id: root.id });
  ws.toggleMaximize();
  check("M at the top level clears", ws.maximized === null);
}
// undo / redo: layout changes only; consecutive resizes of one splitter coalesce
{
  const ws = wsOf(row([pane(["A"]), column([pane(["B"]), pane(["C"])]), pane(["D"])]));
  const title = () => { const n = ws.node(ws.selection.id); return n.type === "pane" ? n.tabs[n.active].title : n.type; };
  const layout = () => JSON.stringify(ws.root, (k, v) => (k === "id" || k === "weight" || k === "active" ? undefined : v));
  const start = layout();
  ws.undo();
  check("undo with nothing to undo is harmless", title() === "A" && layout() === start);
  ws.focus("right");
  ws.maximize();
  ws.undo();
  check("navigation and maximize are not undo steps", title() === "C" && ws.maximized !== null);
  ws.restore();
  ws.swap("top");
  const swapped = layout();
  check("swapped C up", swapped !== start);
  ws.focus("left"); ws.focus("right");
  ws.undo();
  check("undo swap (skipping navigation): layout back, selection as before the swap", layout() === start && title() === "C");
  ws.redo();
  check("redo swap", layout() === swapped && title() === "C");
  ws.undo();
  // a drag & drop move
  const [A, , , D] = panes(ws.root);
  const r = applyDropForest(ws.trees(), { kind: "pane", paneId: D.id }, { kind: "side", targetId: A.id, side: "left" });
  ws.commitDrop(r);
  check("moved D to the far left", panes(ws.root)[0].tabs[0].title === "D");
  ws.redo();
  check("a new step clears redo", panes(ws.root)[0].tabs[0].title === "D");
  ws.undo();
  check("undo the move", layout() === start);
  // resizes: same splitter coalesces, another splitter doesn't
  const weights = () => ws.root.children.map((c) => c.weight.toFixed(2)).join(",");
  const w0 = weights();
  const resize = (key, i, dw) => { const t = ws.beginResize(key); ws.root.children[i - 1].weight += dw; ws.root.children[i].weight -= dw; ws.endResize(t); };
  const k1 = `${ws.root.id}:1`, k2 = `${ws.root.id}:2`;
  resize(k1, 1, 0.1); ws.focus("right"); resize(k1, 1, 0.1); resize(k1, 1, 0.1);
  const w1 = weights();
  resize(k2, 2, 0.2);
  const w2 = weights();
  ws.undo();
  check("undo the other splitter's resize", weights() === w1);
  ws.undo();
  check("one undo reverts all consecutive resizes of a splitter", weights() === w0);
  ws.redo(); ws.redo();
  check("redo both", weights() === w2);
  // float & close tab
  ws.float(panes(ws.root)[1].id, { x: 0, y: 0, w: 300, h: 200 });
  ws.undo();
  check("undo float", ws.floating.length === 0 && panes(ws.root).length === 4);
  const nTabs = () => panes(ws.root).reduce((s, p) => s + p.tabs.length, 0);
  const n0 = nTabs();
  await ws.closeTab(panes(ws.root)[0].tabs[0].id);
  ws.undo();
  check("undo close tab", nTabs() === n0);
}
// host changes: not undo steps, and undo never reverts them
{
  const ws = wsOf(row([pane(["A"]), pane(["B"]), pane(["C"])]));
  const titles = () => panes(ws.root).map((p) => p.tabs.map((t) => t.title).join("+")).join(",");
  const tabOf = (title) => panes(ws.root).flatMap((p) => p.tabs).find((t) => t.title === title);
  const addTo = (title, newTitle) => (forest) => {
    const p = panes(forest).find((p) => p.tabs.some((t) => t.title === title));
    if (!p) return false;
    p.tabs.push({ id: `host-${newTitle}`, title: newTitle });
  };
  ws.swap("right"); // A B C -> B A C
  check("swapped", titles() === "B,A,C");
  ws.hostChange(addTo("C", "out"));
  check("host change applied", titles() === "B,A,C+out");
  ws.undo();
  check(`undo reverts the swap, keeps the host's tab: ${titles()}`, titles() === "A,B,C+out");
  ws.redo();
  check(`redo keeps it too: ${titles()}`, titles() === "B,A,C+out");
  ws.undo();
  ws.hostChange(addTo("C", "more"));
  ws.undo();
  check("a host change alone is not an undo step", titles() === "A,B,C+out+more");
  // status updates: not reverted by undo, even when made directly (not as host changes)
  ws.swap("right");
  ws.edit(() => (tabOf("out").status = "done")); // (a host edit: in a transaction)
  ws.undo();
  check("undo keeps the current status", tabOf("out").status === "done" && titles() === "A,B,C+out+more");
  // a host change that can't apply to an old snapshot: it and older ones are dropped
  ws.swap("right"); // B A C
  ws.swap("right"); // B C A
  const gone = panes(ws.root).find((p) => p.tabs[0].title === "B").tabs[0].id;
  ws.hostChange((forest) => {
    const p = panes(forest).find((p) => p.tabs.some((t) => t.id === gone));
    if (!p) return false;
    p.tabs.splice(0, 1);
  });
  check(`host removed B: ${titles()}`, titles() === "C+out+more,A");
  ws.undo();
  check(`undo still works after it: ${titles()}`, titles() === "A,C+out+more");
  // a host change during a user action (e.g. a hook): the step still undoes the action alone
  ws.record(() => { ws.swap("left"); ws.hostChange(addTo("A", "mid")); });
  ws.undo();
  check(`host change during an action survives its undo: ${titles()}`, titles().includes("mid"));
}
// a host change that needs what a user action made: older snapshots can't take it, so they go
{
  const ws = wsOf(row([pane(["C"]), pane(["D"])]));
  const titles = () => panes(ws.root).map((p) => p.tabs.map((t) => t.title).join("+")).join(",");
  ws.swap("right"); // D C
  const [d, c] = panes(ws.root);
  ws.commitDrop(applyDropForest(ws.trees(), { kind: "tab", tabId: d.tabs[0].id }, { kind: "tab", paneId: c.id, index: 1 }));
  check(`D moved into C's pane: ${titles()}`, titles() === "C+D");
  ws.hostChange((forest) => {
    const p = panes(forest).find((p) => p.tabs.length === 2);
    if (!p) return false;
    p.tabs.push({ id: "host-x", title: "x" });
  });
  check(`host change applied: ${titles()}`, titles() === "C+D+x");
  ws.undo();
  check(`no step left to undo (the older ones couldn't take it): ${titles()}`, titles() === "C+D+x");
}
// hostPlace: placing as the host (not undone; the focus stays)
{
  const ws = wsOf(row([pane(["A"]), pane(["B"])]));
  const titles = () => panes(ws.root).map((p) => p.tabs.map((t) => t.title).join("+")).join(",");
  const a = panes(ws.root)[0].id;
  ws.swap("right"); // B A
  const sel = ws.selection.id;
  const p1 = ws.hostPlace({ split: "tab", base: [{ id: a }, "left"], force: true }, { id: "h1", title: "x" });
  check(`into the left neighbour's tabs: ${titles()}`, titles() === "B+x,A" && p1 === panes(ws.root)[0].id);
  ws.hostPlace({ split: "tab", base: [{ id: panes(ws.root)[0].id }, "left"], force: true }, { id: "h2", title: "y" });
  check(`no neighbour there: a new pane on that side: ${titles()}`, titles() === "y,B+x,A");
  check("the focus stays", ws.selection.id === sel);
  ws.undo();
  check(`undo reverts the swap only: ${titles()}`, titles() === "y,A,B+x");
}
// kept splits stay when emptied
{
  const sc = scrollColumn([pane(["x"])]);
  sc.keep = true;
  const ws = wsOf(row([pane(["A"]), groupPane("logs", sc, 1)]));
  const x = panes(ws.root).find((p) => p.tabs[0]?.title === "x");
  await ws.closeTab(x.tabs[0].id);
  const logs = panes(ws.root).find((p) => p.tabs[0]?.title === "logs");
  check("an emptied kept scroll column stays, in its tab", !!logs && logs.tabs[0].group.children[0].children.length === 0);
}
// non-undoable closes
{
  const ws = wsOf(row([pane(["A", "A2"]), pane(["B"]), pane(["C"])]));
  ws.undoableClose = false;
  const titles = () => panes(ws.root).map((p) => p.tabs.map((t) => t.title).join("+")).join(",");
  ws.swap("right"); // A+A2 B C -> B A+A2 C
  await ws.closeTab(panes(ws.root)[1].tabs[1].id);
  check(`closed A2: ${titles()}`, titles() === "B,A,C");
  ws.undo();
  check(`undo reverts the swap, not the close: ${titles()}`, titles() === "A,B,C");
  await ws.closePane(panes(ws.root)[2].id);
  ws.redo();
  check(`redo after closing a pane: ${titles()}`, titles() === "B,A");
  ws.undo();
  check("nothing brings it back", !titles().includes("C"));
}
// groups
{
  const show = (n) => (n.type === "pane" ? n.tabs.map((t) => (t.group ? `${t.title}{${show(t.group.children[0])}}` : t.title)).join("+") : `${n.type}(${n.children.map(show).join(", ")})`);
  const ws = wsOf(row([pane(["A"]), column([pane(["B"]), pane(["C"])]), pane(["D"])]));
  const col = ws.root.children[1];
  ws.select({ id: col.id });
  ws.group("stack");
  check("group a column", show(ws.root) === "row(A, stack{column(B, C)}, D)");
  const holder = ws.root.children[1];
  check("the holder pane takes the column's place and is selected", holder.type === "pane" && ws.selection.id === holder.id);
  // a tab dropped into the holder's tab bar: switch between the group and the tab
  const [A] = panes(ws.root);
  const r = applyDropForest(ws.trees(), { kind: "tab", tabId: A.tabs[0].id }, { kind: "tab", paneId: holder.id, index: 1 });
  ws.commitDrop(r);
  check("a tab joins the group's tab bar", show(ws.root) === "row(stack{column(B, C)}+A, D)");
  const h = ws.root.children[0];
  check("collapse needs a single group tab", !ws.canCollapse(h.id));
  // navigation into and out of the group
  ws.edit(() => (ws.node(h.id).active = 0)); // (in a transaction)
  ws.select({ id: h.id }); ws.goChild();
  check("child of the holder: a pane of the group (its root column is skipped)", ["B", "C"].includes(ws.node(ws.selection.id).tabs?.[0].title));
  ws.goParent();
  check("parent from inside the group: the holder", ws.selection.id === h.id);
  ws.select({ id: panes(ws.root).find((p) => p.tabs[0].title === "B").id });
  ws.focus("right");
  check("focus moves out of the group to D", ws.node(ws.selection.id).tabs[0].title === "D");
  ws.focus("left");
  check("focus moves back into the group", ["B", "C"].includes(ws.node(ws.selection.id).tabs[0].title));
  // cycles: dropping the group tab (or its holder) into its own layout is not offered
  const B = panes(ws.root).find((p) => p.tabs[0].title === "B");
  check("a group tab can't go inside itself", applyDropForest(ws.trees(), { kind: "tab", tabId: h.tabs[0].id }, { kind: "side", targetId: B.id, side: "left" }) === null);
  check("its holder can't either", applyDropForest(ws.trees(), { kind: "pane", paneId: h.id }, { kind: "tab", paneId: B.id, index: 1 }) === null);
  // emptying a group removes its tab
  const C = panes(ws.root).find((p) => p.tabs[0].title === "C");
  ws.commitDrop(applyDropForest(ws.trees(), { kind: "pane", paneId: B.id }, { kind: "side", targetId: ws.root.children[1].id, side: "right" }));
  ws.commitDrop(applyDropForest(ws.trees(), { kind: "pane", paneId: C.id }, { kind: "side", targetId: ws.root.children[1].id, side: "right" }));
  check("a group emptied by drags disappears with its tab", show(ws.root) === "row(A, D, C, B)");
  // collapse; undo
  const ws2 = wsOf(row([pane(["A"]), column([pane(["B"]), pane(["C"])])]));
  ws2.select({ id: ws2.root.id, range: [0, 0] }); // a range of one: just A
  ws2.select({ id: ws2.root.children[1].id });
  ws2.group("g");
  const before = show(ws2.root);
  ws2.collapse(ws2.root.children[1].id);
  check("collapse restores the layout", show(ws2.root) === "row(A, column(B, C))");
  ws2.undo();
  check("undo collapse", show(ws2.root) === before);
  ws2.undo();
  check("undo group", show(ws2.root) === "row(A, column(B, C))");
  // grouping a range, and a whole tree
  const ws3 = wsOf(row([pane(["A"]), pane(["B"]), pane(["C"])]));
  ws3.select({ id: ws3.root.id, range: [1, 2] });
  ws3.group("bc");
  check("group a range", show(ws3.root) === "row(A, bc{row(B, C)})");
  ws3.select({ id: ws3.root.id });
  ws3.group("all");
  check("group the whole tree", show(ws3.root) === "all{row(A, bc{row(B, C)})}");
  ws3.select({ id: ws3.root.id });
  ws3.collapse();
  check("collapse the selected pane", show(ws3.root) === "row(A, bc{row(B, C)})");
  ws3.select({ id: panes(ws3.root).find((p) => p.tabs[0].title === "C").id });
  ws3.collapse();
  check("collapse from inside a group: the enclosing one", show(ws3.root) === "row(A, B, C)");
}
// a group's root split is skipped by parent/child (it's the same area as its holder's body)
{
  const ws = wsOf(row([pane(["A"]), column([pane(["B"]), pane(["C"])])]));
  ws.select({ id: ws.root.children[1].id }); ws.group("Zazz");
  const zazz = ws.root.children[1];
  const inner = zazz.tabs[0].group.children[0];
  const [B, C] = inner.children;
  ws.select({ id: zazz.id }); ws.goChild();
  check("child of Zazz: straight into B or C", [B.id, C.id].includes(ws.selection.id));
  ws.select({ id: C.id }); ws.goParent();
  check("parent of C: Zazz (skipping the B+C column)", ws.selection.id === zazz.id);
  ws.goChild();
  check("child again: back to C (last focused)", ws.selection.id === C.id);
  ws.expand("top");
  check("expand inside the group: the B+C range", ws.node(ws.selection.id).type === "column" || ws.selection.range);
  ws.goParent();
  check("parent of a range in the group's root: Zazz", ws.selection.id === zazz.id);
  ws.goParent();
  check("parent of Zazz: the main row", ws.selection.id === ws.root.id);
  // a group holding a single pane: child of the holder is that pane
  const ws2 = wsOf(row([pane(["A"]), pane(["B"])]));
  ws2.select({ id: ws2.root.children[1].id }); ws2.group("solo");
  const h2 = ws2.root.children[1];
  ws2.select({ id: h2.id }); ws2.goChild();
  check("child of a holder of a single pane: that pane", ws2.node(ws2.selection.id).tabs[0].title === "B");
  ws2.goParent();
  check("and back", ws2.selection.id === h2.id);
}
// Focus when closing a cell just created: a tab whose pane keeps others, the tab to its right (as
// any tab); a pane that goes with it, back to where the focus was, until it leaves it
{
  const allPanes = (ws) => [ws.root, ...ws.floating.map((w) => w.root)].flatMap((r) => panes(r));
  const byTitle = (ws, t) => allPanes(ws).find((p) => p.tabs.some((x) => x.title === t));
  const focused = (ws) => { const n = ws.node(ws.selection.id); return n?.type === "pane" ? n.tabs[n.active].title : `(${n?.type})`; };
  const activate = (ws, t) => { const p = byTitle(ws, t); ws.activateTab(p.id, p.tabs.findIndex((x) => x.title === t)); };
  const focusedTab = (ws) => { const n = ws.node(ws.selection.id); return n.tabs[n.active]; };
  let n = 0;
  const mkWs = (root) => {
    const ws = wsOf(root);
    ws.lifecycle = { ...ws.lifecycle, spawn: () => ({ id: `tN${++n}`, title: `N${n}` }) };
    return ws;
  };
  const titles = (ws, t) => byTitle(ws, t).tabs.map((x) => x.title).join(",");

  // a new tab: next to the focus; closed right away: its right neighbour, as any tab
  let ws = mkWs(row([pane(["A", "B", "C"]), pane(["X"])]));
  activate(ws, "A");
  ws.spawn({ split: "tab" });
  const t1 = focusedTab(ws);
  check(`new tab after A: ${titles(ws, "A")}`, titles(ws, "A") === `A,${t1.title},B,C`);
  await ws.closeTab(t1.id);
  check(`closed right away: its right neighbour (B): ${focused(ws)}`, focused(ws) === "B");
  // the last tab of its pane: the one before it, the last
  activate(ws, "C");
  ws.spawn({ split: "tab" });
  const t2 = focusedTab(ws);
  await ws.closeTab(t2.id);
  check(`the last one closed: the last left (C): ${focused(ws)}`, focused(ws) === "C");

  // a new pane beside: back to the pane it came from (not its right neighbour)
  ws = mkWs(row([pane(["P"]), pane(["Q"])]));
  activate(ws, "P");
  ws.spawn({ split: "right" });
  const t3 = focusedTab(ws);
  check(`new pane right of P: ${ws.root.children.map((c) => c.tabs[0].title).join(",")}`, ws.root.children[1].tabs[0].id === t3.id);
  await ws.closeTab(t3.id);
  check(`its pane closed: back to P (not Q): ${focused(ws)}`, focused(ws) === "P");
  // closing the pane rather than the tab: likewise
  ws.spawn({ split: "right" });
  await ws.closePane(ws.root.children[1].id);
  check(`closing the new pane: back to P: ${focused(ws)}`, focused(ws) === "P");

  // a chain: N1 from A, N2 from N1; closing N2 goes to N1, then N1 to A
  ws = mkWs(row([pane(["A", "B"]), pane(["X"])]));
  activate(ws, "A");
  ws.spawn({ split: "tab" });
  const c1 = focusedTab(ws);
  ws.spawn({ split: "right" });
  const c2 = focusedTab(ws);
  await ws.closeTab(c2.id);
  check(`chain: N2 closed, back to N1: ${focused(ws)}`, focused(ws) === c1.title);
  await ws.closeTab(c1.id);
  check(`chain: N1 closed (its pane keeps A, B): its right neighbour (B): ${focused(ws)}`, focused(ws) === "B");

  // a new floating window: closing it, back to where the focus was
  ws = mkWs(row([pane(["A"]), pane(["B"]), pane(["C"])]));
  activate(ws, "B"); activate(ws, "A");
  ws.spawnFloat({ x: 0, y: 0, w: 100, h: 100 });
  const f = focusedTab(ws);
  await ws.closeTab(f.id);
  check(`floating window closed: back to A: ${focused(ws)}`, focused(ws) === "A");

  // a new tab with the focus in another tab of the same pane meanwhile: forgotten
  ws = mkWs(row([pane(["A", "B", "C"]), pane(["X"])]));
  activate(ws, "B");
  ws.spawn({ split: "tab" });
  const t4 = focusedTab(ws);
  activate(ws, "A"); activate(ws, t4.title);
  await ws.closeTab(t4.id);
  check(`same pane, A visited meanwhile: the usual rule (C): ${focused(ws)}`, focused(ws) === "C");

  // a host creating a cell itself (hostDrop: the focus stays), then focusing it: markOpened
  ws = mkWs(row([pane(["A", "B"]), pane(["X"])]));
  activate(ws, "A");
  const hp = byTitle(ws, "A");
  ws.hostDrop({ kind: "external", node: { type: "pane", id: "pH", weight: 1, tabs: [{ id: "tH", title: "H" }], active: 0 } }, { kind: "tab", paneId: hp.id, index: 1 });
  ws.markOpened("tH");
  activate(ws, "H");
  await ws.closeTab("tH");
  check(`host-made, marked, its pane keeping others: its right neighbour (B): ${focused(ws)}`, focused(ws) === "B");
  ws.hostDrop({ kind: "external", node: { type: "pane", id: "pH", weight: 1, tabs: [{ id: "tH", title: "H" }], active: 0 } }, { kind: "tab", paneId: hp.id, index: 1 });
  activate(ws, "H");
  await ws.closeTab("tH");
  check(`host-made, not marked: the usual rule (B): ${focused(ws)}`, focused(ws) === "B");
}
// Focus when closing a tab
{
  const byTitle = (ws, t) => [ws.root, ...ws.floating.map((w) => w.root)].flatMap((r) => panes(r)).find((p) => p.tabs.some((x) => x.title === t));
  const tabId = (ws, t) => byTitle(ws, t).tabs.find((x) => x.title === t).id;
  const focused = (ws) => { const n = ws.node(ws.selection.id); return n?.type === "pane" ? n.tabs[n.active].title : `(${n?.type})`; };
  const activate = (ws, t) => { const p = byTitle(ws, t); ws.activateTab(p.id, p.tabs.findIndex((x) => x.title === t)); };

  // a tab group: the tab to the right (not the previously activated one), else the rightmost
  let ws = wsOf(row([pane(["a", "b", "c", "d"]), pane(["X"])]));
  activate(ws, "b"); activate(ws, "a"); activate(ws, "c");
  await ws.closeTab(tabId(ws, "c"));
  check(`tabs: closing the focused tab goes to the one on its right (d): ${focused(ws)}`, focused(ws) === "d");
  await ws.closeTab(tabId(ws, "d"));
  check(`…the last one: the rightmost left (b): ${focused(ws)}`, focused(ws) === "b");
  // not focused: nothing special
  activate(ws, "X");
  await ws.closeTab(tabId(ws, "b"));
  check(`closing a tab that hasn't the focus leaves it (X): ${focused(ws)}`, focused(ws) === "X");

  // gone on their own (the host's word: a prompt that ended), as closed: same rules, not undone
  ws = wsOf(row([pane(["p", "q", "r"]), pane(["L"])]));
  activate(ws, "L"); activate(ws, "q");
  ws.hostRemoveTabs([tabId(ws, "q")]);
  check(`host-removed: the focus to the tab on its right (r), not the pane it was in before (L): ${focused(ws)}`, focused(ws) === "r");
  ws.hostRemoveTabs([tabId(ws, "r")]);
  check(`…the last one: the rightmost left (p): ${focused(ws)}`, focused(ws) === "p");
  ws.undo();
  check(`…not undone: ${byTitle(ws, "p").tabs.map((x) => x.title).join()}`, byTitle(ws, "p").tabs.map((x) => x.title).join() === "p");
  activate(ws, "L");
  ws.hostRemoveTabs([tabId(ws, "p")]);
  check(`host-removed without the focus: it stays (L), the pane goes: ${focused(ws)}`, focused(ws) === "L" && panes(ws.root).length === 1);

  // a plain split: the child after it (not the previously focused one), else the last
  ws = wsOf(row([pane(["A"]), pane(["B"]), pane(["C"]), pane(["D"])]));
  activate(ws, "B"); activate(ws, "A"); activate(ws, "C");
  await ws.closeTab(tabId(ws, "C"));
  check(`split: closing the focused pane goes to the one after it (D): ${focused(ws)}`, focused(ws) === "D");
  await ws.closeTab(tabId(ws, "D"));
  check(`…the last one: the last left (B): ${focused(ws)}`, focused(ws) === "B");
  // nested: the parent split picks a child, then down through what was focused in it
  ws = wsOf(row([column([pane(["T"]), pane(["U"])]), pane(["V"]), pane(["W"])]));
  activate(ws, "U"); activate(ws, "T"); activate(ws, "W"); activate(ws, "V");
  await ws.closeTab(tabId(ws, "V"));
  check(`split: then down to the last focused pane (W): ${focused(ws)}`, focused(ws) === "W");
  await ws.closeTab(tabId(ws, "W"));
  check(`…then into the column, its last focused pane (T): ${focused(ws)}`, focused(ws) === "T");

  // a scroll column: the neighbour further from the sticky end
  const sc = () => row([pane(["side"]), scrollColumn([pane(["c1"]), pane(["c2"]), pane(["c3"])])]);
  ws = wsOf(sc());
  activate(ws, "c3"); activate(ws, "c1"); activate(ws, "c2");
  await ws.closeTab(tabId(ws, "c2"));
  check(`scroll: the next cell (c3), not the previously focused one: ${focused(ws)}`, focused(ws) === "c3");
  await ws.closeTab(tabId(ws, "c3"));
  check(`scroll: at the far end, the other neighbour (c1): ${focused(ws)}`, focused(ws) === "c1");
  ws = wsOf(sc());
  const scroll = (w) => w.root.children[1].tabs[0].group.children[0];
  ws.toggleReverse(scroll(ws).id);
  activate(ws, "c1"); activate(ws, "c2");
  await ws.closeTab(tabId(ws, "c2"));
  check(`sticky scroll: the cell before (c1): ${focused(ws)}`, focused(ws) === "c1");

  // a group: its last pane closing removes the group tab; the holder picks its previous tab
  ws = wsOf(row([pane(["L"]), groupPane("grp", pane(["g1"]), 1)]));
  const holder = ws.root.children[1];
  ws.edit(() => ws.node(holder.id).tabs.push({ id: "tother", title: "other" }, { id: "tthird", title: "third" }));
  activate(ws, "third"); activate(ws, "other"); activate(ws, "grp"); activate(ws, "g1");
  await ws.closeTab(tabId(ws, "g1"));
  check(`group: the holder's previous tab (other): ${focused(ws)}`, focused(ws) === "other" && ws.selection.id === holder.id);
  // closing a group tab holding the focus
  ws = wsOf(row([pane(["L"]), groupPane("grp", row([pane(["g1"]), pane(["g2"])]), 1)]));
  activate(ws, "L"); activate(ws, "g2");
  await ws.closeTab(ws.root.children[1].tabs[0].id);
  check(`closing the group holding the focus: back to L: ${focused(ws)}`, focused(ws) === "L");

  // a floating window closing: the previously selected pane elsewhere
  ws = wsOf(row([pane(["M1"]), pane(["M2"]), pane(["F"])]));
  activate(ws, "M2"); activate(ws, "M1");
  ws.float(byTitle(ws, "F").id, { x: 0, y: 0, w: 100, h: 100 });
  activate(ws, "M2"); activate(ws, "F");
  await ws.closeTab(tabId(ws, "F"));
  check(`window closing: the previously selected pane (M2): ${focused(ws)} (${ws.floating.length} windows)`, focused(ws) === "M2" && ws.floating.length === 0);
}
// Async close: close() is awaited (the tab shows as closing), can refuse, can be forced
{
  const titles = (ws) => panes(ws.root).map((p) => p.tabs.map((t) => t.title).join("+")).join(" | ");
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const pending = new Map(); // title -> {resolve, reject}
  const forced = [];
  const life = {
    closeTab: (t) => new Promise((resolve, reject) => pending.set(t.title, { resolve, reject })),
    forceCloseTab: async (t) => { forced.push(t.title); },
  };
  let ws = wsOf(row([pane(["a", "b"]), pane(["c"])]));
  ws.lifecycle = life;
  const id = (t) => panes(ws.root).flatMap((p) => p.tabs).find((x) => x.title === t).id;
  const pa = ws.closeTab(id("a"));
  await tick();
  check("closing: the tab stays, marked as closing", titles(ws) === "a+b | c" && ws.isClosing(id("a")));
  const aid = id("a");
  check("closing it again forces it: removed at once", (await ws.closeTab(aid)) === true && titles(ws) === "b | c" && forced.join() === "a");
  pending.get("a").resolve();
  check("…and the first close then does nothing", (await pa) === false && titles(ws) === "b | c" && !ws.isClosing(aid));
  const pd = ws.closeTab(id("b"));
  await tick();
  pending.get("b").resolve();
  check("once close() resolves: removed", (await pd) === true && titles(ws) === "c");
  ws = wsOf(row([pane(["a", "b"]), pane(["c"])]));
  ws.lifecycle = life;
  pending.clear(); forced.length = 0;
  const pb = ws.closeTab(id("b"));
  await tick();
  pending.get("b").reject(new Error("unsaved changes"));
  check("close() rejects: the tab stays", (await pb) === false && titles(ws) === "a+b | c" && !ws.isClosing(id("b")));
  // forcing: forceClose() called (not awaited), removed at once; the late resolve does nothing
  const pc = ws.closeTab(id("c"));
  await tick();
  const cid = id("c");
  check("force close: removed at once", ws.forceClose(cid) === true && titles(ws) === "a+b" && forced.join() === "c");
  pending.get("c").resolve();
  check("…and the original close then does nothing", (await pc) === false && titles(ws) === "a+b");

  // a group's close gathers its children's; a pane's, its tabs'
  pending.clear(); forced.length = 0;
  ws = wsOf(row([pane(["L"]), groupPane("grp", row([pane(["g1", "g2"]), pane(["g3"])]), 1)]));
  ws.lifecycle = life;
  const grp = ws.root.children[1].tabs[0].id;
  const pg = ws.closeTab(grp);
  await tick();
  check(`group close: every tab in it is asked (${[...pending.keys()]})`, [...pending.keys()].sort().join() === "g1,g2,g3");
  pending.get("g1").resolve(); pending.get("g3").resolve();
  await tick();
  check("…and it waits for all of them", ws.isClosing(grp) && titles(ws).includes("grp"));
  pending.get("g2").resolve();
  check("…then it closes", (await pg) === true && titles(ws) === "L");

  pending.clear();
  ws = wsOf(row([pane(["x", "y"]), pane(["z"])]));
  ws.lifecycle = life;
  const xp = ws.root.children[0];
  const pp = ws.closePane(xp.id);
  await tick();
  check("pane close: all its tabs closing", ws.isClosing(xp.tabs[0].id) && ws.isClosing(xp.tabs[1].id) && pending.size === 2);
  check("forcing from any of its tabs forces the whole pane", ws.forceClose(xp.tabs[1].id) === true && titles(ws) === "z" && forced.sort().join() === "c,x,y".replace("c,", ""));
  pending.get("x").resolve(); pending.get("y").resolve();
  check("…the original close does nothing more", (await pp) === false && titles(ws) === "z");
  check("the main tree's last pane can't be closed", (await ws.closePane(ws.root.id)) === false);
}
// cellAt: same as the shortcuts; place
{
  const build = () => row([pane(["A"]), column([pane(["B"]), row([pane(["C"]), pane(["E"])])]), pane(["D"])]);
  const title = (ws, id) => { const n = id && ws.node(id); return !n ? "null" : n.type === "pane" ? n.tabs[0].title : n.type; };
  const byTitle = (ws, t) => panes(ws.root).find((p) => p.tabs.some((x) => x.title === t));
  const cmd = { left: (w) => w.focus("left"), right: (w) => w.focus("right"), up: (w) => w.focus("top"), down: (w) => w.focus("bottom"), parent: (w) => w.goParent(), child: (w) => w.goChild() };
  const paths = [["right"], ["right", "down"], ["right", "down", "right"], ["right", "down", "parent"], ["right", "down", "parent", "parent"], ["right", "right"], ["right", "down", "right", "right", "left"], ["right", "up"]];
  let same = true;
  for (const path of paths) {
    const a = wsOf(build()); const b = wsOf(build());
    // same history on both
    for (const w of [a, b]) for (const t of ["E", "B", "A"]) w.select({ id: byTitle(w, t).id });
    const got = title(a, a.cellAt(a.selection.id, path));
    let fails = false;
    for (const d of path) { const before = JSON.stringify(b.selection); cmd[d](b); if (JSON.stringify(b.selection) === before) fails = true; }
    const want = fails ? "null" : title(b, b.selection.id);
    if (got !== want) { same = false; console.log("   ", path.join(","), "cellAt:", got, "shortcuts:", want); }
  }
  check("cellAt matches the shortcuts", same);
  let ws = wsOf(build());
  ws.select({ id: byTitle(ws, "A").id });
  const A = ws.selection.id;
  check("cellAt: off the edge is null", ws.cellAt(A, "left") === null && ws.cellAt(A, "up") === null);
  check("cellAt: an explicit cell, then moves from it", title(ws, ws.cellAt(A, [{ id: byTitle(ws, "C").id }, "right"])) === "E");
  check("cellAt: doesn't move the focus", ws.selection.id === A);
  check("cellAt: child of the root (most recently focused)", title(ws, ws.cellAt(ws.root.id, "child")) === "A");

  const titles = (ws) => { const show = (n) => (n.type === "pane" ? n.tabs.map((t) => t.title).join("+") : `${n.type}(${n.children.map(show).join(", ")})`); return show(ws.root); };
  // beside the focused cell
  let placed = ws.place({ split: "right" }, { id: "tN", title: "N" });
  check(`place: a new tab beside the focused cell: ${titles(ws)}`, titles(ws) === "row(A, N, column(B, row(C, E)), D)" && title(ws, placed) === "N" && ws.selection.id === placed);
  // into the tabs of a cell found by a path
  ws = wsOf(build()); ws.select({ id: byTitle(ws, "A").id });
  placed = ws.place({ split: "tab", base: "right" }, { id: "tN", title: "N" });
  check(`place: into the tabs of the cell on the right: ${titles(ws)}`, titles(ws) === "row(A, column(B, row(C+N, E)), D)");
  // a split base: its most recently focused pane
  ws = wsOf(build()); for (const t of ["E", "A"]) ws.select({ id: byTitle(ws, t).id });
  ws.place({ split: "tab", base: ["right", "parent"] }, { id: "tN", title: "N" });
  check(`place: into a split's tabs = its last focused pane: ${titles(ws)}`, titles(ws) === "row(A, column(B, row(C, E+N)), D)");
  // the base doesn't exist
  ws = wsOf(build()); ws.select({ id: byTitle(ws, "A").id });
  check("place: no base, no force: nothing", ws.place({ split: "right", base: "left" }, { id: "tN", title: "N" }) === null && titles(ws) === "row(A, column(B, row(C, E)), D)");
  placed = ws.place({ split: "right", base: "left", force: true }, { id: "tN", title: "N" });
  check(`place: forced: a new pane where the base would be: ${titles(ws)}`, titles(ws) === "row(N, A, column(B, row(C, E)), D)");
  { const w = ws.root.children.map((c) => c.weight.toFixed(2)).join(" "); check(`…taking 1/N of the row (${w})`, w === "1.00 1.00 1.00 1.00"); }
  ws = wsOf(build()); ws.select({ id: byTitle(ws, "B").id });
  ws.place({ split: "tab", base: "up", force: true }, { id: "tN", title: "N" });
  check(`place: forced, up from B: above the first parent taking it (the column): ${titles(ws)}`, titles(ws) === "row(A, column(N, B, row(C, E)), D)");
  ws = wsOf(build()); ws.select({ id: ws.root.id });
  ws.place({ split: "bottom", base: "parent", force: true }, { id: "tN", title: "N" });
  check(`place: forced, no parent: on the split's side of the root: ${titles(ws)}`, titles(ws) === "column(row(A, column(B, row(C, E)), D), N)");
  // moving what's already there; not focusing
  ws = wsOf(build()); ws.select({ id: byTitle(ws, "A").id });
  const dId = byTitle(ws, "D").id;
  placed = ws.place({ split: "bottom", focus: false }, { id: dId });
  check(`place: moves an existing pane, focus stays: ${titles(ws)}`, titles(ws) === "row(column(A, D), column(B, row(C, E)))" && title(ws, ws.selection.id) === "A" && placed === dId);
  const cTab = byTitle(ws, "C").tabs[0];
  ws.place({ split: "tab" }, cTab);
  check(`place: moves an existing tab: ${titles(ws)}`, titles(ws) === "row(column(A+C, D), column(B, E))");
  check("place: undoable", (ws.undo(), titles(ws) === "row(column(A, D), column(B, row(C, E)))"));
}
// left/right at a window's edge: the next window (the main one, then the floats by x, cycling)
{
  const focused = (ws) => { const n = ws.node(ws.selection.id); return n?.type === "pane" ? n.tabs[n.active].title : `(${n?.type})`; };
  const find = (ws, t) => [ws.root, ...ws.floating.map((w) => w.root)].flatMap((r) => panes(r)).find((p) => p.tabs.some((x) => x.title === t));
  const ws = wsOf(row([pane(["A"]), pane(["B"]), pane(["C"])]));
  ws.float(find(ws, "A").id, { x: 300, y: 0, w: 200, h: 100 }); // floated first, but furthest right
  ws.float(find(ws, "C").id, { x: 100, y: 0, w: 200, h: 100 });
  ws.select({ id: find(ws, "B").id });
  const seq = [];
  for (let i = 0; i < 5; i++) { ws.focus("right"); seq.push(focused(ws)); }
  check(`right, at the main window's edge: the floats by x, cycling: ${seq}`, seq.join(" ") === "C A B C A");
  seq.length = 0;
  for (let i = 0; i < 3; i++) { ws.focus("left"); seq.push(focused(ws)); }
  check(`…and left: ${seq}`, seq.join(" ") === "C B A");
  ws.select({ id: find(ws, "B").id });
  ws.focus("top");
  check("up/down don't cross windows", focused(ws) === "B");
  // landing on a window: the component at the edge we enter through, the one facing the middle
  const ws2 = wsOf(pane(["M"]));
  ws2.load({ root: ws2.root, floating: [{ root: column([pane(["T"], 3), pane(["Bo"])]), rect: { x: 50, y: 0, w: 200, h: 100 } }] });
  ws2.select({ id: find(ws2, "M").id });
  ws2.focus("right");
  check("…and it's a pane, not the split around it", focused(ws2) === "T");
  ws2.focus("top");
  check("…within the float, up stays within it", focused(ws2) === "T");
  ws2.focus("left");
  check("…back across the other edge", focused(ws2) === "M");
  const ws3 = wsOf(row([pane(["A"]), pane(["B"])]));
  ws3.select({ id: panes(ws3.root)[1].id });
  ws3.focus("right");
  check("no floats: at the edge, the focus stays", focused(ws3) === "B");
  // a floated pane's remembered way back (the boundary) is in the tree it left: stale, ignored
  const ws4 = wsOf(row([pane(["A"]), pane(["B"]), pane(["C"])]));
  ws4.select({ id: find(ws4, "C").id });
  ws4.focus("left"); // → B, which now remembers its way back: C
  ws4.float(ws4.selection.id, { x: 100, y: 0, w: 200, h: 100 }); // B floats out, C stays behind
  let threw = false;
  try { ws4.focus("right"); } catch { threw = true; }
  check(`a floated pane's stale boundary is ignored: right crosses to the main window's left`, !threw && focused(ws4) === "A");
}
// spawn: the focused cell decides what the new cell is
{
  const ws = wsOf(row([pane(["A"]), pane(["B"])]));
  const froms = [];
  ws.lifecycle = { ...ws.lifecycle, spawn: (from) => (froms.push(from.title), { id: "t" + froms.length, title: `${from.title}'` }) };
  ws.select({ id: ws.root.children[0].id });
  const show = (n) => (n.type === "pane" ? n.tabs.map((t) => t.title).join("+") : `${n.type}(${n.children.map(show).join(", ")})`);
  ws.spawn({ split: "bottom" });
  check(`spawn: made by the focused cell, placed below it: ${show(ws.root)}`, show(ws.root) === "row(column(A, A'), B)" && froms.join() === "A");
  ws.spawn({ split: "tab", base: "right", force: true });
  check(`spawn into the tabs on the right: made by the focused cell (A'), not the base: ${show(ws.root)}`, show(ws.root) === "row(column(A, A'), B+A'')" && froms.join() === "A,A'");
  ws.lifecycle = { ...ws.lifecycle, spawn: () => null };
  check("spawn: a cell can create none", ws.spawn({ split: "bottom" }) === null);
}
// moveTab: the focused tab, placed like a new cell would be
{
  const ws = wsOf(row([pane(["A", "A2"]), pane(["B"])]));
  const show = (n) => (n.type === "pane" ? n.tabs.map((t) => t.title).join("+") : `${n.type}(${n.children.map(show).join(", ")})`);
  ws.activateTab(ws.root.children[0].id, 1);
  ws.moveTab({ split: "bottom" });
  check(`moveTab: below its pane: ${show(ws.root)}`, show(ws.root) === "row(column(A, A2), B)" && ws.node(ws.selection.id).tabs[0].title === "A2");
  ws.moveTab({ split: "tab", base: "right", force: true });
  check(`moveTab: into the tabs on the right: ${show(ws.root)}`, show(ws.root) === "row(A, B+A2)");
  ws.select({ id: ws.root.children[0].id });
  check("moveTab: a lone tab beside its own pane: nothing", ws.moveTab({ split: "bottom" }) === null && show(ws.root) === "row(A, B+A2)");
}
// Tab complexes (merging), generic: a test complex type records what it's told
{
  const { registerComplex, shownIndex, shape } = M;
  const calls = [];
  registerComplex("t", {
    changed: (_f, c, ch) => calls.push(`changed ${c.tabs.map((t) => t.title).join("+")} in:${ch.entered.map((t) => t.title).join(",")} out:${ch.left.map((t) => t.title).join(",")}`),
    closing: (_f, c, tab) => calls.push(`closing ${tab.title} of ${c.tabs.map((t) => t.title).join("+")}`),
  });
  const kt = (title, key = "t") => ({ id: "t" + title, title, key });
  const ws = wsOf(row([pane([kt("A"), kt("N", null)]), pane([kt("B")]), pane([kt("C")]), pane([kt("X", "other")])]));
  const tabsOf = () => ws.root.children.map((p) => shape(p).replace(/^\[|\]$/g, "")).join(" | ");
  check("merge with an unmergeable tab, or another key: refused", !ws.tryDrop({ kind: "tab", tabId: "tB" }, { kind: "merge", tabId: "tN" }) && !ws.tryDrop({ kind: "tab", tabId: "tB" }, { kind: "merge", tabId: "tX" }));
  ws.commitDrop(ws.tryDrop({ kind: "tab", tabId: "tB" }, { kind: "merge", tabId: "tA" }));
  check(`merge B onto A: B just after A, linked; its pane gone: ${tabsOf()}`, tabsOf() === "tA+tB,tN | tC | tX");
  check(`  told: ${calls.join("; ")}`, calls.join("; ") === "changed A+B in:A,B out:");
  check("  B focused; the complex shows A's body", ws.root.children[0].active === 1 && shownIndex(ws.root.children[0]) === 0);
  check("merge B onto A again: nothing (already merged)", !ws.tryDrop({ kind: "tab", tabId: "tB" }, { kind: "merge", tabId: "tA" }));
  calls.length = 0;
  ws.commitDrop(ws.tryDrop({ kind: "tab", tabId: "tC" }, { kind: "merge", tabId: "tA" }));
  check(`C onto A: between A and B: ${tabsOf()} (${calls.join("; ")})`, tabsOf() === "tA+tC+tB,tN | tX" && calls.join("; ") === "changed A+C+B in:C out:");
  calls.length = 0;
  const link = () => ws.root.children[0].tabs[0].link;
  check("a plain tab between two members: refused (it would break the complex)", !ws.tryDrop({ kind: "tab", tabId: "tN" }, { kind: "tab", paneId: ws.root.children[0].id, index: 1 }) && !ws.tryDrop({ kind: "tab", tabId: "tA" }, { kind: "tab", paneId: ws.root.children[0].id, index: 2 }));
  check("joining a complex it can't merge with: refused", !ws.tryDrop({ kind: "tab", tabId: "tN" }, { kind: "tab", paneId: ws.root.children[0].id, index: 1, join: link() }));
  calls.length = 0; // (the refused drops above were computed: their previews told the type too)
  ws.commitDrop(ws.tryDrop({ kind: "tab", tabId: "tA" }, { kind: "tab", paneId: ws.root.children[0].id, index: 2, join: link() }));
  check(`reorder within the complex (A after C, joining it there): still merged: ${tabsOf()} (${calls.join("; ")})`, tabsOf() === "tC+tA+tB,tN | tX" && calls.join("; ") === "changed C+A+B in: out:");
  calls.length = 0;
  ws.commitDrop(ws.tryDrop({ kind: "tab", tabId: "tB" }, { kind: "tab", paneId: ws.root.children[0].id, index: 0, join: link() }));
  check(`B to the complex's start, joining it there: ${tabsOf()}`, tabsOf() === "tB+tC+tA,tN | tX");
  ws.commitDrop(ws.tryDrop({ kind: "tab", tabId: "tA" }, { kind: "tab", paneId: ws.root.children[0].id, index: 3 }));
  check(`A as a plain tab right after the complex: out of it, in the same pane: ${tabsOf()}`, tabsOf() === "tB+tC,tA,tN | tX");
  ws.undo();
  ws.undo();
  check(`(undone twice: ${tabsOf()})`, tabsOf() === "tC+tA+tB,tN | tX");
  calls.length = 0;
  ws.commitDrop(ws.tryDrop({ kind: "tab", tabId: "tA" }, { kind: "side", targetId: ws.root.children[1].id, side: "right" }));
  check(`drag A out: it leaves: ${tabsOf()} (${calls.join("; ")})`, tabsOf() === "tC+tB,tN | tX | tA" && calls.join("; ") === "changed C+B in: out:A");
  calls.length = 0;
  ws.commitDrop(ws.tryDrop({ kind: "tab", tabId: "tA" }, { kind: "merge", tabId: "tB" }));
  await ws.closeTab("tC");
  check(`close C (of C+B+A): told first, it leaves, then closes: ${tabsOf()} (${calls.join("; ")})`, tabsOf() === "tB+tA,tN | tX" && calls.join("; ") === "changed C+B+A in:A out:; closing C of C+B+A; changed B+A in: out:C");
  calls.length = 0;
  ws.commitDrop(ws.tryDrop({ kind: "tab", tabId: "tA" }, { kind: "tab", paneId: ws.root.children[0].id, index: 3 }));
  check(`A to the end, past N: the complex dissolves, B alone again: ${tabsOf()} (${calls.join("; ")})`, tabsOf() === "tB,tN,tA | tX" && calls.join("; ") === "changed B in: out:A" && !ws.root.children[0].tabs.some((t) => t.link));
  ws.undo();
  check("undo: merged again", tabsOf() === "tB+tA,tN | tX");
}
// Closing a focused merged tab: the member to its right, else the rightmost (as for tabs)
{
  const kt = (title) => ({ id: "t" + title, title, key: "t" });
  const ws = wsOf(row([pane([kt("A"), kt("B"), kt("C"), kt("D")]), pane(["X"])]));
  const p = () => ws.root.children[0];
  ws.commitDrop(ws.tryDrop({ kind: "tab", tabId: "tB" }, { kind: "merge", tabId: "tA" }));
  ws.commitDrop(ws.tryDrop({ kind: "tab", tabId: "tC" }, { kind: "merge", tabId: "tB" }));
  ws.commitDrop(ws.tryDrop({ kind: "tab", tabId: "tD" }, { kind: "merge", tabId: "tC" }));
  const activeTitle = () => p().tabs[p().active].title;
  ws.activateTab(p().id, p().tabs.findIndex((t) => t.id === "tB"));
  await ws.closeTab("tB");
  check(`merged: closing B (of A+B+C+D) goes to C: ${activeTitle()}`, activeTitle() === "C");
  ws.activateTab(p().id, p().tabs.findIndex((t) => t.id === "tD"));
  await ws.closeTab("tD");
  check(`merged: closing D, the last, goes to the rightmost left (C): ${activeTitle()}`, activeTitle() === "C");
}
// A new tab, by default, goes just after the focused one: into its complex if it can merge
{
  const { shape } = M;
  const kt = (title, key = "t") => ({ id: "t" + title, title, key });
  const mk = () => {
    const ws = wsOf(row([pane([kt("A"), kt("B"), kt("C"), kt("Z", null)]), pane(["X"])]));
    ws.commitDrop(ws.tryDrop({ kind: "tab", tabId: "tB" }, { kind: "merge", tabId: "tA" }));
    ws.commitDrop(ws.tryDrop({ kind: "tab", tabId: "tC" }, { kind: "merge", tabId: "tB" }));
    const p = ws.root.children[0];
    ws.activateTab(p.id, p.tabs.findIndex((t) => t.id === "tB"));
    return ws;
  };
  const tabsOf = (ws) => shape(ws.root.children[0]).replace(/^\[|\]$/g, "");
  let ws = mk();
  ws.place({ split: "tab" }, kt("N"));
  check(`new mergeable tab, B focused in A+B+C: joins just after B: ${tabsOf(ws)}`, tabsOf(ws) === "tA+tB+tN+tC,tZ");
  check("  and has the focus", ws.root.children[0].tabs[ws.root.children[0].active].id === "tN");
  ws = mk();
  ws.place({ split: "tab" }, kt("M", "other"));
  check(`new unmergeable tab: just after the complex: ${tabsOf(ws)}`, tabsOf(ws) === "tA+tB+tC,tM,tZ");
  ws = mk();
  ws.spawnTabInto(ws.root.children[0].id);
  check(`a new tab spawned from B (a plain new tab, unmergeable): after the complex: ${tabsOf(ws)}`, /^tA\+tB\+tC,t[^,+]+,tZ$/.test(tabsOf(ws)));
}
// Dragging a whole complex (by its link icon): a block of tabs, staying merged
{
  const { shape } = M;
  const kt = (title, key = "t") => ({ id: "t" + title, title, key });
  const ws = wsOf(row([pane([kt("A"), kt("B"), kt("N", null)]), pane([kt("C"), kt("D")]), pane([kt("E")])]));
  const tabsOf = () => [ws.root, ...ws.floating.map((w) => w.root)].map((t) => shape(t).replace(/\[|\]|row|\(|\)/g, "")).join(" ; ");
  const merge = (a, b) => ws.commitDrop(ws.tryDrop({ kind: "tab", tabId: "t" + a }, { kind: "merge", tabId: "t" + b }));
  merge("B", "A");
  merge("D", "C");
  const P = () => panes(ws.root);
  const linkOf = (title) => P().flatMap((p) => p.tabs).find((t) => t.title === title).link;
  const cx = { kind: "complex", link: linkOf("A") };
  check(`two complexes: ${tabsOf()}`, tabsOf() === "tA+tB,tN tC+tD tE");
  check("a complex swaps with nothing; nor goes into itself", !ws.tryDrop(cx, { kind: "swap", paneId: P()[2].id }) && !ws.tryDrop(cx, { kind: "tab", paneId: P()[0].id, index: 1 }));
  ws.commitDrop(ws.tryDrop(cx, { kind: "side", targetId: P()[2].id, side: "right" }));
  check(`A+B beside E: a new pane, still merged; N stays: ${tabsOf()}`, tabsOf() === "tN tC+tD tE tA+tB");
  ws.undo();
  ws.commitDrop(ws.tryDrop(cx, { kind: "tab", paneId: P()[2].id, index: 1 }));
  check(`A+B into E's tabs, after E: still merged: ${tabsOf()}`, tabsOf() === "tN tC+tD tE,tA+tB");
  ws.undo();
  ws.commitDrop(ws.tryDrop(cx, { kind: "tab", paneId: P()[1].id, index: 2, join: linkOf("C") }));
  check(`A+B joining C+D at its end: one complex: ${tabsOf()}`, tabsOf() === "tN tC+tD+tA+tB tE");
  ws.undo();
  ws.commitDrop(ws.tryDrop(cx, { kind: "merge", tabId: "tC" }));
  check(`A+B merged onto C: just after it: ${tabsOf()}`, tabsOf() === "tN tC+tA+tB+tD tE" && P()[1].tabs[P()[1].active].title === "B");
  ws.undo();
  ws.commitDrop(ws.tryDrop(cx, { kind: "float", paneId: P()[0].id }), undefined, { x: 10, y: 10, w: 200, h: 100 });
  check(`A+B floated (over its own pane): still merged: ${tabsOf()}`, tabsOf() === "tN tC+tD tE ; tA+tB");
}
// A scroll-column cell's size (set by dragging its bar, in the view): layout data
{
  const { deserialize, serialize } = M;
  const c = pane(["c"]);
  c.size = 180;
  const back = deserialize(JSON.parse(serialize({ root: scrollColumn([c, pane(["d"])]), floating: [] })));
  check("a cell's size survives serialization", back.root.children[0].size === 180);
  const r = row([pane(["e"]), pane(["f"])]);
  r.size = 120;
  check("so does a split cell's", deserialize(JSON.parse(serialize({ root: scrollColumn([r, pane(["g"])]), floating: [] }))).root.children[0].size === 120);
  let refused = false;
  try { deserialize({ root: { type: "pane", id: "p", weight: 1, active: 0, tabs: [], size: -3 }, floating: [] }); } catch { refused = true; }
  check("a bad size is refused on load", refused);
}
// Resizing the focus (keyboard: grow/shrink width/height)
{
  const { groupPane } = M;
  const share = (ws, i) => { const kids = ws.root.children; return kids[i].weight / kids.reduce((s, c) => s + c.weight, 0); };
  const ws = wsOf(row([pane(["A"]), pane(["B"]), pane(["C"])]));
  ws.select({ id: ws.root.children[0].id });
  ws.resizeFocus("row", 1);
  check(`wider: A's share 1/3 → ${share(ws, 0).toFixed(3)}, B and C even`, Math.abs(share(ws, 0) - (1 / 3 + 0.05)) < 1e-9 && Math.abs(share(ws, 1) - share(ws, 2)) < 1e-9);
  ws.resizeFocus("row", 1);
  ws.resizeFocus("row", -1);
  check(`twice wider, once narrower: ${share(ws, 0).toFixed(3)}`, Math.abs(share(ws, 0) - (1 / 3 + 0.05)) < 1e-9);
  ws.undo();
  check(`one undo step for the three: ${share(ws, 0).toFixed(3)}`, Math.abs(share(ws, 0) - 1 / 3) < 1e-9);
  for (let i = 0; i < 20; i++) ws.resizeFocus("row", 1);
  check(`at most 95%: ${share(ws, 0).toFixed(3)}`, Math.abs(share(ws, 0) - 0.95) < 1e-9 && !ws.resizeFocus("row", 1));
  check("no column around it: taller does nothing", !ws.resizeFocus("column", 1));
  check("the weights keep their total (no blank space)", Math.abs(ws.root.children.reduce((s, c) => s + c.weight, 0) - 3) < 1e-9);
  // Shrinking one as far as it goes, then the other: no blank space, no jump.
  const two = wsOf(row([pane(["alpha"]), pane(["beta"])]));
  two.select({ id: two.root.children[1].id });
  for (let i = 0; i < 20; i++) two.resizeFocus("row", -1);
  two.select({ id: two.root.children[0].id });
  two.resizeFocus("row", -1);
  const w = two.root.children.map((c) => c.weight);
  check(`beta at 5%, then alpha narrower: alpha ${(w[0] / (w[0] + w[1])).toFixed(2)}, weights summing to ${(w[0] + w[1]).toFixed(2)}`, Math.abs(w[0] / (w[0] + w[1]) - 0.9) < 1e-9 && Math.abs(w[0] + w[1] - 2) < 1e-9);
  // Through a group: inside it, its holder (in a column) gets taller.
  const g = wsOf(column([groupPane("G", row([pane(["x"]), pane(["y"])]), 1), pane(["z"])]));
  g.select({ id: panes(g.root).find((p) => p.tabs[0].title === "x").id });
  g.resizeFocus("column", 1);
  check(`from inside a group: its holder taller (${(g.root.children[0].weight / (g.root.children[0].weight + g.root.children[1].weight)).toFixed(2)})`, Math.abs(g.root.children[0].weight / (g.root.children[0].weight + g.root.children[1].weight) - 0.55) < 1e-9);
  // A scroll-column's cell: its height, from its measured size.
  const sc = wsOf(row([pane(["L"]), scrollColumn([pane(["c1"]), pane(["c2"])])]));
  const c1 = panes(sc.root).find((p) => p.tabs[0].title === "c1");
  sc.select({ id: c1.id });
  check("a cell with no size, nothing to measure it: nothing", !sc.resizeFocus("column", 1));
  sc.resizeFocus("column", 1, () => 100);
  sc.resizeFocus("column", 1, () => 100);
  check(`taller, from its measured 100px: ${sc.node(c1.id).size}px`, sc.node(c1.id).size === 148);
  sc.resizeFocus("row", 1);
  check("wider: in the row, the scroll column's holder", sc.root.children[1].weight > sc.root.children[0].weight);
}
// Pane names, and sending things to panes
{
  const { deserialize, serialize, groupPane } = M;
  const ws = wsOf(row([pane([{ id: "tA", title: "A" }, { id: "tA2", title: "A2" }]), pane([{ id: "tB", title: "B" }]), pane([{ id: "tC", title: "C" }])]));
  const [pA, pB, pC] = ws.root.children;
  const show = () => panes(ws.root).map((p) => (p.name ? p.name + ":" : "") + p.tabs.map((t) => t.title).join("+")).join(" ");
  check("name a pane", ws.namePane(pB.id, " logs ") && ws.node(pB.id).name === "logs");
  check("names are unique (ignoring case)", !ws.namePane(pC.id, "Logs") && ws.namePane(pB.id, "Logs"));
  check("reserved names: refused (default: the directions)", !ws.namePane(pC.id, "left") && !ws.namePane(pC.id, "UP"));
  ws.reservedNames = [...ws.reservedNames, "main"];
  check("configurable", !ws.canNamePane(pC.id, "main") && ws.canNamePane(pC.id, "side"));
  check("found by name", ws.paneByName("logs")?.id === pB.id);
  check("survives serialization", deserialize(JSON.parse(serialize(ws.data()))).root.children[1].name === "Logs");
  ws.undo();
  check("undoable", ws.node(pB.id).name === "logs");
  ws.namePane(pB.id, "");
  check("a blank name: no name", ws.node(pB.id).name === undefined);
  ws.namePane(pB.id, "logs");
  // Sending: by name, into its tabs; by side, into the neighbour's.
  ws.sendTo("tA2", "logs");
  check(`A2 sent to "logs": ${show()}`, show() === "A logs:B+A2 C");
  ws.sendTo("tA2", "right");
  check(`A2 sent right (from logs): into C's tabs: ${show()}`, show() === "A logs:B C+A2");
  check("to itself, or to nothing: refused", !ws.canSendTo("tB", "logs") && !ws.canSendTo("tB", "nope"));
  ws.sendTo(pC.id, "logs");
  check(`a whole pane sent to "logs": its tabs: ${show()}`, show() === "A logs:B+C+A2");
  ws.sendTo("tC", "up");
  check(`up, where there's nothing: where it would be (a new pane above): ${show()}`, show().includes("C ") && ws.root.type === "column");
  // A named pane showing a group: into its own tabs (not inside the group).
  const g = wsOf(row([pane([{ id: "tX", title: "X" }]), groupPane("G", row([pane(["g1"]), pane(["g2"])]), 1)]));
  g.namePane(g.root.children[1].id, "grp");
  g.sendTo("tX", "grp");
  check("into a named group holder's own tabs", g.root.tabs?.map((t) => t.title).join("+") === "G+X");
  // A path by name (for hosts).
  check("a path by name", ws.cellAt(ws.selection.id, { name: "logs" }) === ws.paneByName("logs").id);
}
// Named panes stay when emptied (until closed)
{
  const { deserialize, serialize } = M;
  const ws = wsOf(row([pane([{ id: "tA", title: "A" }]), pane([{ id: "tB", title: "B", status: "done" }]), pane([{ id: "tC", title: "C" }])]));
  const [pA, pB, pC] = ws.root.children.map((p) => p.id);
  ws.namePane(pA, "inbox");
  ws.namePane(pB, "done-stuff");
  const show = () => panes(ws.root).map((p) => (p.name ? p.name + ":" : "") + (p.tabs.map((t) => t.title).join("+") || "∅")).join(" ");
  ws.sendTo("tA", "right");
  check(`its only tab sent away: a named pane stays, empty: ${show()}`, show() === "inbox:∅ done-stuff:B+A C");
  ws.sendTo("tC", "inbox");
  check(`sent back in; C's (unnamed) pane goes: ${show()}`, show() === "inbox:C done-stuff:B+A");
  ws.select({ id: pA });
  await ws.closeTab("tC");
  check(`its last tab closed: still there, and focused: ${show()}`, show() === "inbox:∅ done-stuff:B+A" && ws.selection.id === pA);
  ws.select({ id: pB });
  await ws.clear();
  check(`cleared: still there: ${show()}`, show() === "inbox:∅ done-stuff:A");
  check("no swapping with an empty pane; dropping into it, yes", !ws.tryDrop({ kind: "tab", tabId: "tA" }, { kind: "swap", paneId: pA }) && !!ws.tryDrop({ kind: "tab", tabId: "tA" }, { kind: "tab", paneId: pA, index: 0 }));
  check("survives serialization", deserialize(JSON.parse(serialize(ws.data()))).root.children[0].tabs.length === 0);
  await ws.closePane(pA);
  check(`closed (Close pane): gone: ${show()}`, show() === "done-stuff:A");
  check("the main tree's last tab, in a named pane: closable (the pane stays)", ws.canCloseTab("tA"));
}
// Dropping a named pane into another pane's tabs: its name goes along (to an unnamed one)
{
  const t = (x) => ({ id: "t" + x, title: x });
  const ws = wsOf(row([pane([t("A")]), pane([t("B")]), pane([t("C")])]));
  const [pA, pB, pC] = ws.root.children.map((p) => p.id);
  ws.namePane(pA, "notes");
  ws.namePane(pC, "logs");
  const show = () => panes(ws.root).map((p) => (p.name ? p.name + ":" : "") + (p.tabs.map((x) => x.title).join("+") || "∅")).join(" ");
  ws.commitDrop(ws.tryDrop({ kind: "pane", paneId: pA }, { kind: "tab", paneId: pB, index: 1 }));
  check(`"notes" dropped into B's (unnamed) pane: the name goes along: ${show()}`, show() === "notes:B+A logs:C");
  ws.undo();
  ws.commitDrop(ws.tryDrop({ kind: "pane", paneId: pA }, { kind: "tab", paneId: pC, index: 1 }));
  check(`"notes" dropped into "logs": logs keeps its name; notes stays behind, empty: ${show()}`, show() === "notes:∅ B logs:C+A");
  ws.undo();
  ws.sendTo(pA, "right");
  check(`the same with Send to: ${show()}`, show() === "notes:B+A logs:C");
}
// Absorbing: what's put *into* a stream's cell goes into the stream, just after it
{
  const t = (x) => ({ id: "t" + x, title: x });
  const mk = () => wsOf(row([pane([t("L"), t("L2")]), scrollColumn([pane([t("c1")]), pane([t("c2")]), pane([t("c3")])])]));
  let ws = mk();
  const findCol = (n) => (n.type === "scroll-column" ? n : (n.children ?? n.tabs?.flatMap((x) => (x.group ? [x.group] : [])) ?? []).map(findCol).find(Boolean));
  const colOf = (w) => findCol(w.root);
  const cells = (w) => colOf(w).children.map((c) => c.tabs.map((x) => x.title).join("+")).join(",");
  const byTitle = (w, x) => panes(w.root).find((p) => p.tabs.some((y) => y.title === x));
  ws.lifecycle = { ...ws.lifecycle, spawn: (from) => ({ id: "t" + from.title + "'", title: from.title + "'" }) };
  ws.select({ id: byTitle(ws, "c2").id });
  ws.spawn({ split: "tab" });
  check(`insert into c2 (a cell): a new cell just after it: ${cells(ws)}`, cells(ws) === "c1,c2,c2',c3" && ws.node(ws.selection.id).tabs[0].title === "c2'");
  // …but the pane's OWN new tab (spawnTabInto, the pane menu's New → Tab) is the pane's, not the
  // stream's: the pane and its tabs are separate entities from the cell nav conflates.
  ws = mk();
  ws.lifecycle = { ...ws.lifecycle, spawn: (from) => ({ id: "t" + from.title + "'", title: from.title + "'" }) };
  ws.spawnTabInto(byTitle(ws, "c2").id);
  check(`new tab in c2 (a stream cell): its own tabs: ${cells(ws)}`, cells(ws) === "c1,c2+c2',c3" && ws.node(ws.selection.id).tabs[1].title === "c2'");
  // and from a given tab, just after it (the tab menu's New tab, whatever tab was clicked).
  const lpane = () => panes(ws.root).find((p) => p.tabs.some((x) => x.title === "L2"));
  const lp = lpane();
  ws.spawnTabInto(lp.id, lp.tabs[1].id);
  const lt = lpane().tabs.map((x) => x.title).join("+");
  check(`new tab after L2 (the tab menu's clicked tab): ${lt}`, lt === "L+L2+L2'");
  ws = mk();
  ws.select({ id: byTitle(ws, "L").id });
  ws.moveTab({ split: "tab", base: { id: byTitle(ws, "c1").id } });
  check(`a tab moved into c1: a cell after it: ${cells(ws)}`, cells(ws) === "c1,L,c2,c3");
  ws = mk();
  ws.select({ id: byTitle(ws, "L").id });
  ws.toggleMark();
  ws.activateTab(byTitle(ws, "L2").id, 1);
  ws.toggleMark();
  ws.select({ id: byTitle(ws, "c1").id });
  ws.moveMarked();
  check(`marks moved to c1: after it, in order: ${cells(ws)}`, cells(ws) === "c1,L,L2,c2,c3");
  // Into the pane showing the stream (its holder): after its most recently focused cell.
  ws = mk();
  ws.select({ id: byTitle(ws, "c3").id });
  ws.select({ id: byTitle(ws, "L").id });
  ws.moveTab({ split: "tab", base: { id: panes(ws.root).find((p) => p.tabs[0].group).id } });
  check(`a tab moved into the stream's holder: after its last focused cell (c3): ${cells(ws)}`, cells(ws) === "c1,c2,c3,L");
  // Into a plain pane: its tabs, just after its active one.
  ws = mk();
  ws.select({ id: byTitle(ws, "c1").id });
  ws.moveTab({ split: "tab", base: { id: byTitle(ws, "L").id } });
  check("into a plain pane: its tabs, after the active one", byTitle(ws, "L").tabs.map((x) => x.title).join("+") === "L+c1+L2");
  // A new cell as a floating window.
  ws = mk();
  ws.lifecycle = { ...ws.lifecycle, spawn: (from) => ({ id: "tnew", title: from.title + "'" }) };
  ws.select({ id: byTitle(ws, "c2").id });
  ws.spawnFloat({ x: 10, y: 10, w: 300, h: 200 });
  check(`a new cell, floating: ${ws.floating.length} window(s), focused`, ws.floating.length === 1 && ws.floating[0].root.tabs[0].title === "c2'" && ws.selection.id === ws.floating[0].root.id);
  ws.undo();
  check("undoable", ws.floating.length === 0);
}
// Next/previous tab from a lone tab in a group: up to the first pane with several tabs
{
  const { groupPane } = M;
  const inner = groupPane("G", column([pane(["x"]), pane(["y"])]), 1);
  inner.tabs.push({ id: "tH", title: "H", group: { type: "slot", id: "sH", weight: 1, children: [pane(["h1"])] } }, { id: "tT", title: "T" });
  const ws = wsOf(row([inner, pane(["other"])]));
  const pid = ws.root.children[0].id;
  const byTitle = (t) => panes(ws.root).find((p) => p.tabs.some((x) => x.title === t));
  ws.select({ id: byTitle("x").id });
  ws.cycleTab(1);
  check(`from x (alone in its pane, in group G): the holder's next tab, H, and the focus into it (${ws.node(ws.selection.id)?.tabs?.[0].title})`, ws.node(pid).tabs[ws.node(pid).active].title === "H" && ws.selection.id === byTitle("h1").id);
  ws.cycleTab(1);
  check("again (from h1): T, a content tab: the holder is focused", ws.node(pid).tabs[ws.node(pid).active].title === "T" && ws.selection.id === pid);
  ws.cycleTab(-1);
  check("back (from the holder itself, which has several tabs): H, focus unchanged", ws.node(pid).tabs[ws.node(pid).active].title === "H" && ws.selection.id === pid);
  ws.select({ id: byTitle("other").id });
  ws.cycleTab(1);
  check("a lone tab outside any group: nothing", ws.selection.id === byTitle("other").id && ws.node(pid).tabs[ws.node(pid).active].title === "H");
}
// A kept empty pane (buche's "New pane"): stays empty, unnamed, and takes what's put into it.
{
  const ep = { type: "pane", id: "pe", weight: 1, active: 0, tabs: [], keep: true };
  const ws = wsOf(row([ep, pane(["S"])]));
  check("a kept empty pane stays in the layout", ws.node("pe")?.type === "pane" && panes(ws.root).length === 2);
  const holder = { type: "pane", id: "gh", weight: 1, active: 0, tabs: [{ id: "gt", title: "G", group: { type: "slot", id: "gs", weight: 1, children: [{ ...structuredClone(ep), id: "pe2" }] } }] };
  const ws2 = wsOf(row([holder, pane(["S"])]));
  const t = ws2.absorbTarget(holder.id);
  check("a pane showing a kept empty pane absorbs into its tabs", !!t && t.kind === "tab" && t.paneId === "pe2" && t.index === 0);
  const src = panes(ws2.root).find((p) => p.tabs[0]?.title === "S");
  const r = ws2.tryDrop({ kind: "pane", paneId: src.id }, t);
  check("the drop is valid", !!r);
  if (r) ws2.commitDrop(r);
  const kept = ws2.node("pe2");
  check("dropped there, the pane's tabs fill the kept pane", !!kept && kept.tabs.map((x) => x.title).join() === "S" && ws2.root.type === "pane" && ws2.root.tabs[0].title === "G");
}

