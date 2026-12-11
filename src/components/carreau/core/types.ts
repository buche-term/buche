// Plain data: everything here is JSON-serializable as-is. Behaviour lives in kinds.ts.

export type Orientation = "row" | "column";
export type Side = "left" | "right" | "top" | "bottom";

/**
 * Split types. Plain splits share their space according to weights; scroll splits let each
 * child take its natural size along the axis and scroll. A "slot" holds a single layout root
 * (a group tab's layout; also, internally, each tree's root). A "forest" (internal only)
 * holds the root slots of several trees, so that operations can span them.
 *
 * Open: a module can add split types (`declare module "./types" { interface SplitTypes
 * { "my-split": true } }`), and register their kind (`registerKind`).
 */
export interface SplitTypes {
  row: true;
  column: true;
  "scroll-row": true;
  "scroll-column": true;
  slot: true;
  forest: true;
}
export type SplitType = keyof SplitTypes;

/**
 * A cell, shown as a tab. What it shows is mostly its producer's (the view's `TabInfo`); its
 * own `title`, `accent` (a CSS color) and `status` ("done": faded, "error": red,
 * "unresponsive": blinking; anything else: normal) are the fallbacks.
 */
export interface Tab {
  id: string;
  /** Plain-text name. */
  title: string;
  accent?: string;
  status?: "done" | "error" | "unresponsive" | string;
  /** Arbitrary serializable data for the host app (e.g. what to embed). */
  data?: Record<string, unknown>;
  /** A group tab holds a whole layout instead of content: a slot holding the layout's root. */
  group?: SplitNode;
  /**
   * What it can merge with: tabs with the same key (null: nothing). Default: for a group tab,
   * its layout root's kind decides (`NodeKind.mergeKey`); otherwise, null. See complex.ts.
   */
  key?: string | null;
  /** Merged tabs: adjacent tabs of a pane with the same link form a tab complex (complex.ts). */
  link?: string;
}

export interface PaneNode {
  type: "pane";
  id: string;
  weight: number;
  tabs: Tab[];
  active: number;
  /** See `SplitNode.size`. */
  size?: number;
  /**
   * Its name, if it has one (most don't): shown left of its tabs, and a destination for
   * `Workspace.sendTo` ("Send to"). Unique (ignoring case), and not a reserved name.
   */
  name?: string;
  /**
   * Stays when it has no tabs (like a named pane, and like a split's `keep`), instead of
   * disappearing: e.g. an empty pane made to be filled later. No name, so no zone.
   */
  keep?: boolean;
  /**
   * The user's say on its tab bar (its ▾, its wedge): true folds it, false keeps it full.
   * Absent: automatic (see `barMode`). Part of the layout: it serializes, and undoes.
   */
  fold?: boolean;
}

export interface SplitNode {
  type: SplitType;
  id: string;
  weight: number;
  children: LayoutNode[];
  /**
   * Scroll splits only: stick to the end (bottom / right) instead of the start, like a
   * terminal or a chat. Short content sits at the end; scrolled to the end, it stays there as
   * content grows. The order of the children is unchanged.
   */
  reverse?: boolean;
  /**
   * A cell of a scroll-column (a pane, or a split: its direct child): its height in pixels,
   * set by dragging a bar of the cell (default: its natural height). Kept elsewhere, unused
   * (it applies again back in a scroll-column).
   */
  size?: number;
  /**
   * Stays when emptied (like a named pane), instead of disappearing: e.g. a stream made to be
   * filled later.
   */
  keep?: boolean;
}

/**
 * Node types, by `type` field. Open, like `SplitTypes`: a module can add leaf node types
 * (`interface NodeTypes { "my-leaf": MyLeafNode }`), with their kind (`registerKind`), and
 * the view draws them (view.ts, `nodeV`).
 */
export interface NodeTypes {
  pane: PaneNode;
  split: SplitNode;
}

export type LayoutNode = NodeTypes[keyof NodeTypes];

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A layout tree pulled out of the hierarchy, shown as a floating window. */
export interface FloatingWindow {
  root: LayoutNode;
  /** position and size in pixels, relative to the workspace */
  rect: Rect;
  /** No chrome: no title bar (it can't be moved), no tab bars, no resize handles. */
  bare?: boolean;
  /**
   * Its height is its content's (up to `rect.h`), its bottom staying where `rect` puts it (at
   * `rect.y + rect.h`): it grows upwards.
   */
  fit?: boolean;
}

/** Everything that is serialized: the tree, plus floating windows. */
export interface WorkspaceData {
  root: LayoutNode;
  floating: FloatingWindow[];
}
