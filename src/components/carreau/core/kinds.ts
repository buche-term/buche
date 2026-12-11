// Node kinds: what each kind of node knows about itself. The data stays plain (types.ts);
// code asks a node's kind instead of testing types and nesting all over the place.

import { SIDES } from "./geometry.ts";
import type { DropTarget } from "./model.ts";
import { type LayoutNode, type Orientation, type PaneNode, type Side, type SplitNode, type Tab } from "./types.ts";

/**
 * What a node learns from its parent about where it is. Computed top-down: each kind tells
 * its children their context (see `childContext`).
 */
export interface Ctx {
  /** Along which axes the node's size is decided by its content (inside scroll splits). */
  natural: Record<Orientation, boolean>;
  /** The node is sized by its content along this axis, its parent's (no weight, no splitter). */
  sizedAlong: Orientation | null;
  /** The node is a direct child of a scroll split along this axis: one of its "cells". */
  cellOf: Orientation | null;
  /**
   * The node is in a cell of a scroll split along this axis: the cell itself, or inside it
   * through splits (not through groups: a group's layout is its own).
   */
  inCell: Orientation | null;
  /** The node is in a floating window. */
  floating: boolean;
}

export const rootCtx = (floating = false): Ctx => ({
  natural: { row: false, column: false },
  sizedAlong: null,
  cellOf: null,
  inCell: null,
  floating,
});

/**
 * How the host closes tab contents (ending a process, saving a file...). Only the host knows;
 * nodes gather their tabs' closes through their kinds (`close`, `forceClose`).
 */
export interface Lifecycle {
  /** Close a content tab. Resolves once closed; rejecting refuses the close (the tab stays). */
  closeTab(tab: Tab): Promise<void>;
  /** Close it now, whatever its state. Not waited for. */
  forceCloseTab(tab: Tab): Promise<void>;
  /**
   * The new cell a cell creates (e.g. a shell cell: another shell), when the user inserts one
   * from it (`Workspace.spawn`). Null: it creates none. Default: an empty tab.
   */
  spawn?(from: Tab): Tab | null;
}

/** A lifecycle with nothing to wait for. */
export const instantLifecycle: Lifecycle = { closeTab: async () => {}, forceCloseTab: async () => {} };

export interface NodeKind {
  /**
   * Children, by index. For a pane, entry i is tab i's slot (undefined for content tabs), so
   * that indices match tabs.
   */
  children(n: LayoutNode): (LayoutNode | undefined)[];
  /** The axis along which children are laid out (and siblings can be inserted), if any. */
  axis: Orientation | null;
  /** Children size themselves along the axis, and the split scrolls. */
  scroll: boolean;
  /**
   * The sides on which something can be inserted (a `side` drop). Along the node's own axis,
   * that inserts into it as its first or last child; across, beside it (as a sibling, or by
   * wrapping it in a new split). A scroll split only takes insertions along its axis: across,
   * it would be wrapped in a split inside its group, which isn't what the line suggests.
   */
  sides: Side[];
  /** This node is a step when navigating (parent/child). See `isNavStep` for the rule. */
  navStep: boolean;
  /** No children of its own (a pane's are its group tabs' slots): not a split. */
  leaf?: boolean;
  /** It can hold the focus by itself, like a pane: a "cell" for navigation and selection. */
  cell?: boolean;
  /** It stays where it is: never moved, grouped, or kept outside a parent that wants it. */
  pinned?: boolean;
  /** Its last child stays last, and fixed (not scrolling): nothing is inserted after it. */
  lastFixed?: boolean;
  /** A scroll split that always sticks to its end (whatever its `reverse`). */
  alwaysSticky?: boolean;
  /** Title of the group tab holding it, if it must live in one (scroll splits). */
  groupTitle?: string;
  /** The merge key of a group tab whose layout's root is of this kind (see `mergeKey`). */
  mergeKey?: string;
  /**
   * Clicking the group tab whose layout's root it is: the child that takes the focus (the
   * selection, and with it the keyboard focus). Default: none
   * (the tab's pane is selected).
   */
  focusChild?(n: LayoutNode): LayoutNode | null;
  /**
   * Normalize its children (already normalized themselves), returning the new list. Default:
   * pinned children go (they only stay where their parent's kind keeps them).
   */
  normalizeChildren?(n: SplitNode, kids: LayoutNode[]): LayoutNode[];
  /**
   * Something put *into* this node (a new cell, a moved tab or pane): where it goes. A drop
   * target; or another node that takes it instead (`defer`), with the node it should go near
   * (e.g. a stream's cell defers to its stream, which inserts things next to it). `near`: the
   * node that deferred to this one, if any. Null: nowhere. See `Workspace.absorbTarget`.
   */
  absorb?(n: LayoutNode, near: LayoutNode | null, env: AbsorbEnv): Absorbed | null;
  childContext(n: LayoutNode, ctx: Ctx): Ctx;
  replaceChild(n: LayoutNode, i: number, child: LayoutNode): void;
  removeChild(n: LayoutNode, i: number): void;
  /** Close everything in the node: resolves once all of it is closed (rejects if any refuses). */
  close(n: LayoutNode, life: Lifecycle): Promise<void>;
  /** Close everything in the node now (forcefully). */
  forceClose(n: LayoutNode, life: Lifecycle): Promise<void>;
}

/** Close a tab: a group tab closes its layout, a content tab through the host. */
export function closeTabWith(t: Tab, life: Lifecycle, force = false): Promise<void> {
  if (t.group) return force ? kind(t.group).forceClose(t.group, life) : kind(t.group).close(t.group, life);
  return force ? life.forceCloseTab(t) : life.closeTab(t);
}

/** What a node does with something put into it: a drop target, or another node takes it. */
export type Absorbed = DropTarget | { defer: LayoutNode; near?: LayoutNode };

/** What absorbing needs to know about where a node is (see `NodeKind.absorb`). */
export interface AbsorbEnv {
  parent(n: LayoutNode): LayoutNode | null;
  ctx(n: LayoutNode): Ctx | undefined;
  /** A split's most recently focused child, if any. */
  recent(n: SplitNode): LayoutNode | undefined;
}

const gather = (ps: Promise<void>[]) => Promise.all(ps).then(() => {});

const splitBase = {
  children: (n: LayoutNode) => (n as SplitNode).children,
  close: (n: LayoutNode, life: Lifecycle) => gather((n as SplitNode).children.map((c) => kind(c).close(c, life))),
  forceClose: (n: LayoutNode, life: Lifecycle) => gather((n as SplitNode).children.map((c) => kind(c).forceClose(c, life))),
  replaceChild(n: LayoutNode, i: number, child: LayoutNode) {
    (n as SplitNode).children[i] = child;
  },
  removeChild(n: LayoutNode, i: number) {
    (n as SplitNode).children.splice(i, 1);
  },
};

export function splitKind(axis: Orientation, scroll: boolean): NodeKind {
  return {
    ...splitBase,
    axis,
    scroll,
    groupTitle: scroll ? (axis === "row" ? "Scroll row" : "Scroll column") : undefined,
    // A stream (scroll split) inserts things as cells, just after the cell they came to (else
    // after its most recently focused one); a plain split, into its most recently focused child.
    absorb(n, near, env) {
      const s = n as SplitNode;
      const after = near ?? env.recent(s);
      if (scroll) return { kind: "between", splitId: s.id, index: after ? s.children.indexOf(after) + 1 : s.children.length };
      const c = after ?? s.children[0];
      return c ? { defer: c } : null;
    },
    sides: scroll ? SIDES.filter((s) => (axis === "row") === (s === "left" || s === "right")) : SIDES,
    navStep: true,
    childContext(_n, ctx) {
      // Children of a scroll split, or of a plain split whose own size along its axis is
      // natural, size themselves along that axis.
      const byContent = scroll || ctx.natural[axis];
      return {
        natural: { ...ctx.natural, [axis]: byContent },
        sizedAlong: byContent ? axis : null,
        cellOf: scroll ? axis : null,
        inCell: scroll ? axis : ctx.inCell,
        floating: ctx.floating,
      };
    },
  };
}

/** Holds one layout root. Its child takes the holder's whole place. */
const slot: NodeKind = {
  ...splitBase,
  axis: null,
  scroll: false,
  sides: [],
  navStep: false,
  childContext: (_n, ctx) => ({ ...ctx, sizedAlong: null, cellOf: null, inCell: null }),
  // Removing the root leaves the slot empty (normalization then drops what held it).
  absorb: (n) => ((n as SplitNode).children[0] ? { defer: (n as SplitNode).children[0] } : null),
};

const pane: NodeKind = {
  // Group tabs' slots, indexed like the tabs.
  children: (n) => (n as PaneNode).tabs.map((t) => t.group),
  axis: null,
  scroll: false,
  sides: SIDES,
  navStep: true,
  leaf: true,
  cell: true,
  // A group's layout fills the holder's body, and inherits its natural-size context (inside
  // a scroll split the holder sizes to its content, so the group's parts must too).
  childContext: (_n, ctx) => ({ ...ctx, sizedAlong: null, cellOf: null, inCell: null }),
  replaceChild(n, i, child) {
    (n as PaneNode).tabs[i].group = child as SplitNode;
  },
  removeChild(n, i) {
    (n as PaneNode).tabs.splice(i, 1);
  },
  close: (n, life) => gather((n as PaneNode).tabs.map((t) => closeTabWith(t, life))),
  forceClose: (n, life) => gather((n as PaneNode).tabs.map((t) => closeTabWith(t, life, true))),
  // Into its tabs. But a cell of a stream defers to the stream (next to it), and a pane showing
  // a group, to the group's layout.
  absorb(n, _near, env) {
    const p = n as PaneNode;
    const parent = env.parent(p);
    if (env.ctx(p)?.cellOf && parent) return { defer: parent, near: p };
    const root = activeGroup(p)?.children[0];
    if (root) return { defer: root };
    return afterActive(p);
  },
};

/**
 * Where something added to a pane's tabs goes by default: just after its active tab. If that
 * tab is merged, what arrives joins its complex there if it can, else goes after the complex
 * (`near`: see `DropTarget`).
 */
export function afterActive(p: PaneNode): DropTarget {
  return { kind: "tab", paneId: p.id, index: p.tabs.length ? p.active + 1 : 0, near: true };
}

/** A leaf that holds nothing and closes instantly: a base for leaf kinds besides panes. */
export const leafKind: NodeKind = {
  children: () => [],
  axis: null,
  scroll: false,
  sides: [],
  navStep: true,
  leaf: true,
  childContext: (_n, ctx) => ctx,
  replaceChild() {},
  removeChild() {},
  close: async () => {},
  forceClose: async () => {},
  // Its parent takes things, next to it (a prompt: just before it, as its column keeps it last).
  absorb(n, _near, env) {
    const parent = env.parent(n);
    return parent ? { defer: parent, near: n } : null;
  },
};

const KINDS: Record<string, NodeKind> = {
  pane,
  row: splitKind("row", false),
  column: splitKind("column", false),
  "scroll-row": splitKind("row", true),
  "scroll-column": splitKind("column", true),
  slot,
  forest: { ...slot }, // holds root slots; never navigated, never inserted into
};

/** Add a node type (see `NodeTypes` and `SplitTypes` in types.ts). */
export function registerKind(type: LayoutNode["type"], k: NodeKind): void {
  KINDS[type] = k;
}

/** The kind of a node type, if it is registered. */
export function kindOf(type: string): NodeKind | undefined {
  return KINDS[type];
}

export function kind(n: LayoutNode): NodeKind {
  const k = KINDS[n.type];
  if (!k) throw new Error(`Unknown node type ${n.type}`);
  return k;
}

export function isScroll(n: LayoutNode): n is SplitNode {
  return kind(n).scroll;
}

/**
 * Whether a pane stays when it has no tabs (normalization keeps it, a drop doesn't count on its
 * leaving): a named or kept pane, until it's closed. The one place deciding it.
 */
export function staysEmpty(p: PaneNode): boolean {
  return !!p.name || !!p.keep;
}

/** A pane that has no tabs left and goes (see `staysEmpty`). */
export function vanishes(n: LayoutNode): boolean {
  return n.type === "pane" && n.tabs.length === 0 && !staysEmpty(n);
}

/** A node with children of its own (rows, columns, scroll splits, slots): not a leaf. */
export function isSplit(n: LayoutNode): n is SplitNode {
  return !kind(n).leaf;
}

/** A node that can hold the focus by itself (a pane, and leaf kinds that say so). */
export function isCell(n: LayoutNode): boolean {
  return !!kind(n).cell;
}

/** A scroll split that sticks to its end: a sticky (`reverse`) one, or one that always does. */
export function isSticky(n: LayoutNode): boolean {
  return isSplit(n) && (!!n.reverse || !!kind(n).alwaysSticky);
}

// ---------------------------------------------------------------------------
// Panes

/**
 * The index of the tab whose body a pane shows: its active tab's; but in a tab complex (a run
 * of linked tabs, see complex.ts), the complex's first tab's, whichever member is active.
 */
export function shownIndex(p: PaneNode): number {
  let i = p.active;
  const link = p.tabs[i]?.link;
  if (link) while (i > 0 && p.tabs[i - 1].link === link) i--;
  return i;
}

/** The shown group tab's slot, if a pane is showing a group (see `shownIndex`). */
export function activeGroup(p: PaneNode): SplitNode | null {
  return p.tabs[shownIndex(p)]?.group ?? null;
}

/**
 * What a tab can merge with: tabs with the same key (null: nothing). Its own `key` if set;
 * for a group tab, its layout root's kind's `mergeKey`.
 */
export function mergeKey(t: Tab): string | null {
  if (t.key !== undefined) return t.key;
  const root = t.group?.children[0];
  return (root && kind(root).mergeKey) ?? null;
}

/**
 * How a pane shows its tab bar: "full"; "folded" (2px: the tabs' top line, and a wedge as its
 * handle); "none" (no bar at all: a scroll cell, whose `long` strip is on top).
 * `pin`: the user's say (`PaneNode.fold`, or a caller holding the bar open: see
 * `View.ensureExpanded`): true takes the bar out of sight as the rule below would (hidden in
 * a scroll cell, folded elsewhere), false shows the full bar. Unpinned, the rule is one: a
 * lone unnamed tab has nothing to choose from, so its bar goes ("none" in a scroll cell,
 * "folded" elsewhere) until a tab joins it or the pane gets a name. A lone group tab keeps its
 * bar (it's a container whose name matters), unless it only holds a scroll split (the holder
 * normalization wraps around one: see `normalize`), which counts as a lone tab.
 */
export type BarMode = "full" | "folded" | "none";

export function barMode(p: PaneNode, ctx: Ctx, pin: boolean | undefined = p.fold): BarMode {
  // Out of sight: hidden in a scroll cell (its long strip is the handle), folded elsewhere.
  const away = isCellCtx(ctx) ? "none" : "folded";
  if (pin !== undefined) return pin ? away : "full";
  const lone = p.tabs[0];
  if (p.tabs.length !== 1 || p.name) return "full";
  const root = lone.group?.children[0];
  if (root && !isScroll(root)) return "full";
  return away;
}

/** Whether a context is a scroll split's cell's (see `paneDisplay`). */
function isCellCtx(ctx: Ctx): boolean {
  return ctx.natural.row || ctx.natural.column;
}

/**
 * How a pane displays its tabs, decided by the pane from the context its parent gave it.
 * Panes in scroll splits are "cells": the active cell's `long` shows on top. Its bar: see
 * `barMode` (`pin`: as there).
 */
export function paneDisplay(p: PaneNode, ctx: Ctx, pin: boolean | undefined = p.fold): { cell: boolean; bar: BarMode } {
  return { cell: isCellCtx(ctx), bar: barMode(p, ctx, pin) };
}

/** A pane whose only tab is a group can collapse into the group's layout (not a scroll split:
 *  those always live in a group tab). */
export function canCollapse(p: PaneNode): boolean {
  const root = p.tabs.length === 1 ? p.tabs[0].group?.children[0] : undefined;
  return !!root && !isScroll(root);
}
