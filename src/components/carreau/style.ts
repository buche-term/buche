// carreau's style sheet (from carreau's src/style.css), and what the confined version adds.

import { STYLED_CSS } from "../lib/styled.ts";

export const STYLE = `/* ---------- carreau ---------- */
/* (From carreau's src/style.css.) */
/* Colors: light-dark(light, dark) everywhere, following the inherited \`color-scheme\` (set it on
   the page, e.g. :root { color-scheme: light dark } to follow the system). Two colors are
   shared: the panes' background, and the color of the gaps inside a group. */
.carreau, .carreau-hold {
  --carreau-pane-bg: light-dark(#ffffff, #191a20);
  --carreau-group-bg: light-dark(#c3c7d1, #3f4250);
}
.carreau { position: relative; flex: 1; display: flex; min-width: 0; min-height: 0; }
/* (Text selection: none on the chrome (tabs, splitters, handles, menus: pressed and dragged, not read), nor anywhere while something is dragged or resized; cell contents are for their own components to make selectable.) */
.carreau-tabbar, .carreau-splitter, .carreau-wedge, .carreau-menu, .carreau-float-bar, .carreau-resize-n, .carreau-resize-s, .carreau-resize-e, .carreau-resize-w, .carreau-resize-ne, .carreau-resize-nw, .carreau-resize-se, .carreau-resize-sw, .carreau-gutter, .carreau-restore, .carreau-cell-close, .carreau.is-dragging, .carreau.is-resizing { user-select: none; }
.carreau-root { flex: 1; display: flex; min-width: 0; min-height: 0; }
.carreau-root > * { flex: 1 1 0 !important; }
.carreau-split { display: flex; min-width: 0; min-height: 0; }
.carreau-row { flex-direction: row; }
.carreau-column { flex-direction: column; }
.carreau-splitter { flex: 0 0 4px; }
.carreau-row > .carreau-splitter { cursor: col-resize; }
.carreau-column > .carreau-splitter { cursor: row-resize; }
.carreau-splitter:hover { background: light-dark(#c3c6cf, #3a3d4a); }

.carreau-pane {
  display: flex; flex-direction: column; min-width: 0; min-height: 0; overflow: hidden;
  background: var(--carreau-pane-bg); border: 1px solid light-dark(#d3d6de, #2c2e38); border-radius: 4px;
}
/* Header, at the bottom of the pane: tabs (scrollable), the empty handle area, the ⋯ button;
   a grey line separates it from the content above. */
.carreau-tabbar {
  display: flex; align-items: stretch; height: 27px; flex: 0 0 27px; box-sizing: border-box;
  background: var(--carreau-pane-bg); overflow: hidden; padding-left: 4px;
  box-shadow: inset 0 1px 0 light-dark(#d3d6de, #3a3d48); order: 1;
}
.carreau-tabs-wrap { position: relative; display: flex; flex: 0 1 auto; min-width: 0; }
.carreau-tabs { display: flex; overflow-x: auto; overflow-y: hidden; scrollbar-width: none; }
.carreau-tabs::-webkit-scrollbar { display: none; }
.carreau-tabs-wrap::before, .carreau-tabs-wrap::after {
  content: ""; position: absolute; top: 1px; bottom: 0; width: 14px; pointer-events: none;
  opacity: 0; z-index: 1;
}
.carreau-tabs-wrap::before { left: 0; background: linear-gradient(to right, light-dark(#0002, #000c), transparent); }
.carreau-tabs-wrap::after { right: 0; background: linear-gradient(to left, light-dark(#0002, #000c), transparent); }
.carreau-tabspace { flex: 1 0 24px; cursor: grab; }
/* The fold button (▾), at the bar's left end: it folds the bar to its 2px, the
   tabs' top line (the active tab's highlight, at the pane's bottom edge); the pane's wedge
   (below) brings it back. The tabs stay in the bar: the tab shortcuts keep working. */
.carreau-tabbar-fold {
  flex: none; display: flex; align-items: center; padding: 0 5px; cursor: pointer;
  color: light-dark(#8a8d96, #80838d); font-size: 14px; line-height: 1;
}
.carreau-tabbar-fold:hover { color: light-dark(#1d1e22, #eee); }
.carreau-tabbar.collapsed { height: 2px; flex-basis: 2px; }
/* Nothing of the tabs is painted but their box (they keep their width: the active tab's inset
   line, at the pane's bottom edge, marks it where it sits). */
.carreau-tabbar.collapsed .carreau-tab > *, .carreau-tabbar.collapsed .carreau-tab-link { visibility: hidden; }
.carreau-tabbar.collapsed .carreau-tabs-wrap::before, .carreau-tabbar.collapsed .carreau-tabs-wrap::after { display: none; }
/* What a pane shows of its own where its bar doesn't (see View.paneChrome): its × at the top
   right, and the wedge, its handle, at the bottom left (in a cell, right of its gutter): a
   right triangle in the active tab's accent. Click it to bring the full bar back, drag it to
   move the pane, rest a drag on it to unfold the bar. The triangle is the pseudo-element's:
   the box itself stays a plain, unclipped square (the hit area, so it doesn't reach along the
   pane's edges into the resize hitboxes). Its cursor stays a pointer (click first, drag
   second). */
.carreau-pane.has-chrome { position: relative; }
.carreau-wedge { position: absolute; left: 0; bottom: 0; z-index: 2; width: 16px; height: 16px; cursor: pointer; }
.carreau-wedge::before {
  content: ""; position: absolute; inset: 0;
  background: var(--focus-accent, light-dark(#8a8d96, #80838d)); clip-path: polygon(0 0, 0 100%, 100% 100%);
}
/* In a cell, a smaller wedge on the gutter's bar: its right angle on the bar's left edge, over
   the bar's lower end (above the gutter, which would otherwise take the clicks). */
.carreau-scrollcell > .carreau-wedge { left: 7px; width: 10px; height: 10px; z-index: 3; }
/* The gutter's bar reaches down into it (normal or bold, it meets the wedge's edge). */
.carreau-scrollcell:has(> .carreau-wedge) > .carreau-gutter::before { bottom: 0; }
.carreau-scrollcell > .carreau-wedge::before { background: var(--focus-accent, #8a8d96); }
.carreau-scrollcell[data-status="error"] > .carreau-wedge::before { background: #e5484d; }
/* Every tab's text is faded except the selected one (active tab of the focused pane). The
   active tab of each pane has a line on the header's grey line: mid grey, or the tab's
   accent when its pane is focused. */
.carreau-tab {
  display: flex; align-items: center; gap: 6px; padding: 0 6px 0 10px; line-height: 26px;
  color: light-dark(#80838c, #8a8d96); cursor: pointer; white-space: nowrap; flex: none;
}
.carreau-tab:hover { color: light-dark(#3f4148, #b8bac0); }
.carreau-tab-close {
  width: 16px; height: 16px; border-radius: 3px; display: flex; align-items: center; justify-content: center;
  color: light-dark(#a5a8b0, #5c5f69); cursor: pointer; font-size: 14px; line-height: 1;
}
.carreau-tab-close::before { content: "×"; }
.carreau-tab:hover .carreau-tab-close, .carreau-pane.selected .carreau-tab.active .carreau-tab-close { color: light-dark(#6c6f78, #8a8d96); }
.carreau-tab-close:hover { color: light-dark(#1d1e22, #eee) !important; background: light-dark(#e3e5ea, #3a3d48); }
.carreau-tab.closing .carreau-tab-short, .carreau-tab.closing .carreau-tab-icon { opacity: 0.55; }
.carreau-tab.active { box-shadow: inset 0 2px 0 light-dark(#a3a6af, #6f727c); }
/* (also the groups' holders, when the selection is inside them) */
.carreau-pane.selected > .carreau-tabbar .carreau-tab.active, .carreau-pane.focus-path > .carreau-tabbar .carreau-tab.active { color: light-dark(#1d1e22, #eee); box-shadow: inset 0 2px 0 var(--tab-accent); }
/* A lone tab has no other to be told apart from: no grey active line; its accent one only when its pane is selected (a folded bar shows nothing). */
.carreau-pane:not(.selected):not(.focus-path) > .carreau-tabbar .carreau-tabs > .carreau-tab.active:only-child, .carreau-tabbar.collapsed .carreau-tabs > .carreau-tab.active:only-child { box-shadow: none; }
/* The prompt selected in navigation mode (Alt+Q held): its top line brightens (custom properties reach into the prompt cell: see buche:prompt). */
.carreau.nav-mode .carreau-prompt-selected { --buche-prompt-line: 100%; --buche-prompt-line-default: light-dark(#6c6f78, #d6d8de); }
/* merged tabs (a tab complex): styled like any tab, with a link icon between them */
.carreau-tab-link {
  flex: none; display: flex; align-items: center; padding: 0 1px; color: light-dark(#8a8d98, #7a7d87); cursor: grab;
}
.carreau-tab-link:hover { color: light-dark(#1d1e22, #eee); }
.carreau-body { flex: 1; display: flex; flex-direction: column; padding: 10px; overflow: auto; }

/* maximization: CSS only */
.max-hidden { display: none !important; }
.carreau.is-maximized .max-path { flex: 1 1 0 !important; }
/* The way back: a corner button, up while maximized. Its icon: two offset squares (the
   "restore" one), the front punching through the back with the button's own background. */
.carreau-restore {
  position: absolute; top: 6px; right: 6px; z-index: 11; display: none;
  width: 20px; height: 20px; border-radius: 4px; cursor: pointer;
  border: 1px solid light-dark(#d2d5dc, #3a3d48); background: light-dark(#f6f7f9, #22242b);
  color: light-dark(#999, #777); box-shadow: 0 2px 8px light-dark(#0002, #0006);
}
.carreau.is-maximized .carreau-restore { display: block; }
.carreau-restore:hover { color: light-dark(#1d1e22, #eee); background: light-dark(#e6e8ee, #2c2e38); }
.carreau-restore::before, .carreau-restore::after {
  content: ""; position: absolute; box-sizing: border-box;
  width: 9px; height: 9px; border: 1.5px solid currentColor; border-radius: 2px;
}
.carreau-restore::before { top: 3px; right: 3px; }
.carreau-restore::after { bottom: 3px; left: 3px; background: inherit; }

/* selection */
.carreau-selection {
  position: absolute; pointer-events: none; display: none; border-radius: 5px;
  outline: 1.5px dashed light-dark(#8a8d98, #6a6d78); outline-offset: -1px; z-index: 5;
}
.carreau-selection[data-kind="row"], .carreau-selection[data-kind="column"], .carreau-selection[data-kind="range"] {
  background: light-dark(#0000000a, #ffffff08);
}

/* drag & drop */
.carreau-overlay { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; z-index: 10; overflow: visible; }
.carreau-drag-source { opacity: 0.35; filter: grayscale(1); }
.carreau.is-dragging, .carreau.is-dragging * { cursor: grabbing !important; }
.carreau-preview {
  fill: light-dark(#0000000f, #ffffff14);
  stroke: light-dark(#8a8d98, #7d808b); stroke-width: 1.5; stroke-dasharray: 6 4;
}
.carreau-indicator { transition: fill 80ms; }
/* the active mini line (a line's other choice, under the cursor): a shadow (same size, same outline) */
.carreau-mini.active { filter: drop-shadow(0 1px 2px rgb(0 0 0 / 0.6)) drop-shadow(0 0 4px rgb(0 0 0 / 0.35)); }
.carreau.is-dragging .carreau-selection { display: none !important; }

/* scroll splits: children take their natural size along the axis */
.carreau-scroll-column { overflow-y: auto; overflow-x: hidden; }
.carreau-scroll-row { overflow-x: auto; overflow-y: hidden; }
/* A scroll split always occupies its whole allocation: give it a panel of its own (on its
   frame, which doesn't scroll), so that the space left after short content reads as part of
   it (padding), not as a gap. */
.carreau-gap { flex: 0 0 4px; }
/* Sticky scroll splits: short content sits at the end. (An auto margin, not justify-content:
   flex-end, which would make overflowing content unreachable at the start.) */
.carreau-scroll-column.carreau-reverse > :first-child { margin-top: auto; }
.carreau-scroll-row.carreau-reverse > :first-child { margin-left: auto; }
.carreau-natural-column { flex: none !important; min-height: 60px; }
.carreau-natural-row { flex: none !important; min-width: 120px; }
.carreau-natural-column > .carreau-body, .carreau-natural-row > .carreau-body { overflow: visible; }

/* persistent tab contents */
.carreau-content { flex: 1; min-height: 0; display: flex; flex-direction: column; }
.carreau-content[hidden] { display: none; }

/* pane menu */
.carreau-menu, .carreau-submenu {
  position: absolute; display: flex; flex-direction: column; min-width: 110px; padding: 4px 0;
  background: light-dark(#ffffff, #2a2c36); border: 1px solid light-dark(#d3d6de, #3a3d4a); border-radius: 6px; box-shadow: 0 6px 20px light-dark(#0003, #0009);
}
.carreau-menu { z-index: 100; }
/* Items take the menu's whole width (no side padding: the buttons have their own): an item's
   hover zone reaches the menu's edge, and its submenu touches it — no pixel in between. */
.carreau-menu button {
  all: unset; padding: 4px 10px; border-radius: 4px; color: light-dark(#222, #ddd); cursor: pointer; font-size: 12px;
}
.carreau-menu button:hover:not(:disabled) { background: light-dark(#eceef3, #3a3e4e); }
.carreau-menu button:disabled { color: light-dark(#aaa, #666); cursor: default; }
/* Submenus ("New", "Send to"): open on hover (on the side where there's room), until another one
   is hovered, so a slow or crooked path still gets there. */
.carreau-menu-sub { position: relative; display: flex; flex-direction: column; }
.carreau-submenu { z-index: 30; display: none; right: 100%; bottom: -4px; min-width: 120px; }
.carreau-menu-sub.open > .carreau-submenu { display: flex; }
.carreau-menu-sub.open > .carreau-menu-subtitle { background: light-dark(#eceef3, #3a3e4e); }
.carreau-menu-sub.to-right > .carreau-submenu { right: auto; left: 100%; }
.carreau-menu-sub.to-bottom > .carreau-submenu { bottom: auto; top: -4px; }
.carreau-menu-arrows { display: flex; gap: 2px; padding-bottom: 3px; margin: 0 4px 3px; border-bottom: 1px solid light-dark(#e3e5ea, #3a3d4a); }
.carreau-menu .carreau-menu-arrow { flex: 1; text-align: center; padding: 4px 0; font-size: 13px; }
.carreau-menu-note { padding: 4px 10px; font-size: 12px; color: light-dark(#999, #777); font-style: italic; }
/* marks (stored selections): a numbered badge, on the tab, or a cell's strip */
.carreau-tab[data-mark]::before, .carreau-long[data-mark]::before {
  content: attr(data-mark); flex: none; display: inline-flex; align-items: center; justify-content: center; align-self: center;
  min-width: 15px; height: 15px; padding: 0 3px; box-sizing: border-box; border-radius: 8px; margin-right: 6px;
  font: 600 10px system-ui; font-style: normal; color: #fff; background: light-dark(#3a6fd8, #5a8cf0);
}
/* an empty pane (a named one stays, empty) */
.carreau-empty { margin: auto; font-size: 12px; font-style: italic; color: light-dark(#a5a8b0, #5c5f69); text-align: center; }
/* a pane's name, left of its tabs; and editing it */
.carreau-pane-name {
  flex: none; align-self: center; max-width: 30%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  padding: 0 8px 0 6px; font-style: italic; font-size: 12px; color: light-dark(#8a8d96, #80838d); cursor: grab;
}
.carreau-pane-name-edit {
  align-self: center; margin: 0 6px 0 4px; font: italic 12px system-ui; color: light-dark(#1d1e22, #eee); background: light-dark(#fff, #15161b);
  border: 1px solid light-dark(#9aa0b8, #5a5f78); border-radius: 3px; padding: 0 4px; height: 18px; outline: none;
}

/* floating windows */
.carreau-floats { position: absolute; inset: 0; pointer-events: none; z-index: 7; overflow: hidden; }
.carreau-float {
  position: absolute; left: var(--x); top: var(--y); width: var(--w); height: var(--h);
  display: flex; flex-direction: column; pointer-events: auto; border-radius: 6px;
  background: light-dark(#f6f7f9, #16171c);
  box-shadow: 0 12px 36px light-dark(#0004, #000c), 0 0 0 1px light-dark(#c3c6cf, #3a3d4a);
}
.carreau-float.docking { opacity: 0.35; pointer-events: none; }
/* Resize handles: 4 edges and 4 corners, overhanging the window's border a little. */
.carreau-float-resize { position: absolute; z-index: 2; }
.carreau-resize-n, .carreau-resize-s { left: 10px; right: 10px; height: 8px; cursor: ns-resize; }
.carreau-resize-e, .carreau-resize-w { top: 10px; bottom: 10px; width: 8px; cursor: ew-resize; }
.carreau-resize-n { top: -5px; }
.carreau-resize-s { bottom: -4px; }
.carreau-resize-e { right: -4px; }
.carreau-resize-w { left: -4px; }
.carreau-resize-ne, .carreau-resize-nw, .carreau-resize-se, .carreau-resize-sw { width: 14px; height: 14px; }
.carreau-resize-ne { top: -6px; right: -6px; cursor: nesw-resize; }
.carreau-resize-sw { bottom: -6px; left: -6px; cursor: nesw-resize; }
.carreau-resize-nw { top: -6px; left: -6px; cursor: nwse-resize; }
.carreau-resize-se { bottom: -6px; right: -6px; cursor: nwse-resize; }

/* hold-to-dock progress ring (placed in the workspace: fixed positioning would be relative to
   an enclosing boundary) */
.carreau-hold { position: absolute; width: 40px; height: 40px; margin: -20px 0 0 -20px; pointer-events: none; z-index: 1000; }
.carreau-hold circle {
  fill: none; stroke: light-dark(#55575e, #c8cad0); stroke-width: 4; stroke-linecap: round;
  stroke-dasharray: 100.5; stroke-dashoffset: 100.5; transform: rotate(-90deg); transform-origin: center;
  animation: carreau-hold 850ms linear forwards;
}
@keyframes carreau-hold { to { stroke-dashoffset: 0; } }
.carreau-more {
  width: 24px; flex: none; display: flex; align-items: center; justify-content: center; margin-right: 2px;
  color: light-dark(#999, #777); cursor: pointer; font-size: 15px; border-radius: 4px;
}
.carreau-more:hover, .carreau-more.open { color: light-dark(#1d1e22, #eee); background: light-dark(#e6e8ee, #2c2e38); }
.carreau-float-bar {
  flex: 0 0 12px; cursor: grab; border-radius: 6px 6px 0 0;
  background: linear-gradient(light-dark(#e4e6eb, #3a3d48), light-dark(#d2d5dc, #262830));
}
.carreau-float-bar:hover { background: linear-gradient(light-dark(#d8dbe2, #4a4e5a), light-dark(#c4c7cf, #2c2e37)); }
.carreau-selection.in-float { z-index: 8; }
/* bare windows: no chrome at all (see FloatingWindow.bare) */
.carreau-float-bare .carreau-tabbar, .carreau-float-bare .carreau-wedge { display: none; }
/* fit windows: as tall as their content (see FloatingWindow.fit) */
.carreau-float-fit { overflow: hidden; }
.carreau-float-fit .carreau-pane, .carreau-float-fit .carreau-body, .carreau-float-fit .carreau-content { flex: 0 1 auto; min-height: 0; }

/* navigation mode: the selected pane gets a brighter thin outline; panes can be dragged
   from anywhere */
.carreau.nav-mode .carreau-pane.selected { outline: 1px solid light-dark(#3a3c43, #d6d8de); outline-offset: -1px; }
.carreau.nav-mode .carreau-selection { outline: 1px solid light-dark(#3a3c43, #d6d8de); }
.carreau.nav-mode .carreau-pane, .carreau.nav-mode .carreau-float { cursor: grab; }

/* group tabs: a whole layout inside a pane */
/* A group fills its holder's body entirely; its background is lighter than the normal gaps,
   so the group shows through the gaps between its parts. */
.carreau-body.shows-group { padding: 0; background: var(--carreau-group-bg); }
.carreau-group { flex: 1; display: flex; min-width: 0; min-height: 0; background: var(--carreau-group-bg); }
.carreau-group[hidden] { display: none; }
.carreau-group > * { flex: 1 1 0 !important; }
/* cells: [icon][short][×]; the status changes the icon */
.carreau-tab-icon { display: inline-flex; align-items: center; font-size: 12px; line-height: 1; }
.carreau-tab-icon > img, .carreau-tab-icon > svg { width: 14px; height: 14px; }
.carreau-tab.status-done .carreau-tab-icon { opacity: 0.5; }
.carreau-tab.status-error .carreau-tab-icon {
  color: #f0524f; filter: brightness(0.75) sepia(1) saturate(9) hue-rotate(-38deg);
}
.carreau-tab.status-unresponsive .carreau-tab-icon { animation: carreau-unresponsive 1.1s steps(1, end) infinite; }
@keyframes carreau-unresponsive { 50% { opacity: 0.5; } }
/* a cell's "long" (e.g. the command or prompt behind it), at the top, tinted by its accent */
.carreau-long {
  position: relative; margin: -10px -10px 10px; padding: 6px 10px; flex: none; cursor: grab; user-select: text;
  font: 12px ui-monospace, monospace; color: light-dark(#23252b, #d7d9de); white-space: pre-wrap; overflow-wrap: anywhere;
  background: color-mix(in oklch, var(--cell-accent) 24%, var(--carreau-pane-bg));
  border-bottom: 1px solid color-mix(in oklch, var(--cell-accent) 40%, var(--carreau-pane-bg));
}

/* editing a tab's title in place */
.carreau-tab-edit {
  font: inherit; color: light-dark(#1d1e22, #eee); background: light-dark(#fff, #15161b); border: 1px solid light-dark(#9aa0b8, #5a5f78); border-radius: 3px;
  padding: 0 4px; margin: 0; height: 18px; outline: none;
}
/* maximizing something inside a group: the holder's tabs and outline go away */
.carreau-pane.max-through { border: 0; border-radius: 0; background: transparent; }
.carreau-pane.max-through > .carreau-tabbar, .carreau-pane.max-through > .carreau-wedge { display: none; }
.carreau-pane.max-through > .carreau-body { background: transparent; }
/* ...and a split it passes through (a stream: see \`splitV\`), its panel */
.carreau-split.max-through { background: transparent; box-shadow: none; border-radius: 0; }
/* a group inside a scroll split: its root sizes to its content along the scroll axis */
.carreau-group.natural-row > * { flex: none !important; }
.carreau-group.natural-column { flex-direction: column; }
.carreau-group.natural-column > * { flex: none !important; }
.carreau-tabbar[hidden] { display: none; }
/* scroll splits: a frame (the panel) holding the scroller and, after it, a fixed last child if
   any, which doesn't scroll (nor bounce) */
.carreau-framed { --carreau-scroll-bg: light-dark(#eef0f4, #141519); background: var(--carreau-scroll-bg); border-radius: 4px; box-shadow: inset 0 0 0 1px light-dark(#d3d6de, #2c2e38); }
.carreau-framed > .carreau-frame-inner { flex: 1 1 auto; min-width: 0; min-height: 0; }
.carreau-framed > :not(.carreau-frame-inner) { flex: none !important; }
/* Their edges fade out where there's more to see that way (like buche's scroll-fader): a mask
   on the scroller (only its content fades), sized while it's scrolled off before
   (--carreau-fade-start) or there's more after (--carreau-fade-end): see the scroll-driven
   animations below. Scrolling something into view keeps it clear of the fade. */
.carreau-scroll {
  --carreau-fade: 40px; --carreau-fade-start: 0px; --carreau-fade-end: 0px;
  --carreau-fade-mask: linear-gradient(var(--carreau-fade-dir), transparent 0, #000 var(--carreau-fade-start), #000 calc(100% - var(--carreau-fade-end)), transparent 100%);
  -webkit-mask-image: var(--carreau-fade-mask); mask-image: var(--carreau-fade-mask);
  scrollbar-width: none;
}
.carreau-scroll::-webkit-scrollbar { display: none; }
.carreau-scroll-column { --carreau-fade-dir: to bottom; scroll-padding-block: var(--carreau-fade); }
.carreau-scroll-row { --carreau-fade-dir: to right; scroll-padding-inline: var(--carreau-fade); }
/* Cells of scroll splits (like buche's echo-box): an accent bar on the left, with the status
   on top, and a close button at the top right. The card (background, border) is drawn behind,
   right of the bar, which sits on the scroll split's panel. In a scroll-column, the bar
   resizes the cell (a cell with a size of its own scrolls its content). */
.carreau-pane.carreau-scrollcell { position: relative; isolation: isolate; padding-left: 16px; background: none; border: 0; border-radius: 0; }
.carreau-scrollcell::before {
  content: ""; position: absolute; inset: 0 0 0 16px; z-index: -1; pointer-events: none;
  background: var(--carreau-pane-bg); border: 1px solid light-dark(#d3d6de, #2c2e38); border-radius: 4px;
}
/* the long strip reaches behind the bar's circle (the body's padding is 10px, the bar 16px) */
.carreau-scrollcell .carreau-long { margin-left: -26px; padding-left: 26px; border-radius: 3px 3px 0 0; padding-right: 28px; }
/* In a scroll-column: no card (no border, no background: the cells sit on the column's panel),
   and less padding (the long strip follows it: still reaching behind the bar's circle). */
.carreau-scrollcell-column::before { display: none; }
.carreau-scrollcell-column > .carreau-tabbar { background: transparent; }
.carreau-scrollcell-column > .carreau-body:not(.shows-group) { padding: 4px 6px; }
.carreau-scrollcell-column .carreau-long { margin: -4px -6px 4px -22px; padding-left: 22px; }
/* navigation mode: the selection outline (and the dotted secondary one) over everything in
   the cell, its long strip included */
.carreau.nav-mode .carreau-pane.carreau-scrollcell.selected, .carreau.nav-mode .carreau-pane.carreau-scrollcell.secondary { outline: none; }
.carreau.nav-mode .carreau-scrollcell.selected::after, .carreau.nav-mode .carreau-scrollcell.secondary::after {
  content: ""; position: absolute; inset: 0; z-index: 3; pointer-events: none; border-radius: 4px;
  border: 1px solid light-dark(#3a3c43, #d6d8de);
}
.carreau.nav-mode .carreau-scrollcell.secondary:not(.selected)::after { border: 1px dotted light-dark(#8a8d98, #80838d); }
/* a cell with a height of its own: its panes scroll their content */
/* (Their contents scroll, not their bodies: the long strip reaches out of the body, behind
   the bar's circle, and a scrolling body would clip it.) */
.carreau-pane.carreau-cell-sized > .carreau-body, .carreau-cell-sized .carreau-pane > .carreau-body { overflow: visible; min-height: 0; }
.carreau-pane.carreau-cell-sized > .carreau-body > :not(.carreau-long), .carreau-cell-sized .carreau-pane > .carreau-body > :not(.carreau-long) {
  flex: 1 1 auto; min-height: 0; overflow: auto;
}
.carreau-gutter { position: absolute; left: 0; top: 0; bottom: 0; width: 16px; z-index: 2; touch-action: none; }
.carreau-gutter.resizes { cursor: ns-resize; }
.carreau-gutter::before {
  content: ""; position: absolute; left: 50%; transform: translateX(-50%); top: 12px; bottom: 6px; width: 2px; border-radius: 1px;
  background: var(--focus-accent, #8a8d96);
}
/* The status circle, as in buche's echo-box: none without a status; done: empty; running:
   full; standby: half full; error: red; unresponsive: blinking. (An empty one is filled with
   the long strip's tint: it sits on the strip.) */
.carreau-gutter-status {
  display: none; position: absolute; left: 50%; top: 7px; transform: translateX(-50%); width: 10px; height: 10px; border-radius: 50%; box-sizing: border-box;
  border: 2px solid var(--focus-accent, #8a8d96);
  background: color-mix(in oklch, var(--focus-accent, #8a8d96) 24%, var(--carreau-pane-bg));
}
.carreau-scrollcell[data-status] .carreau-gutter-status { display: block; }
.carreau-scrollcell[data-status="running"] .carreau-gutter-status { background: var(--focus-accent, #8a8d96); }
/* standby: half full (the bottom half) */
.carreau-scrollcell[data-status="standby"] .carreau-gutter-status {
  background: linear-gradient(to top, var(--focus-accent, #8a8d96) 50%, color-mix(in oklch, var(--focus-accent, #8a8d96) 24%, var(--carreau-pane-bg)) 50%);
}
.carreau-scrollcell[data-status="error"] .carreau-gutter-status { border-color: #e5484d; background: #e5484d; }
.carreau-scrollcell[data-status="error"] .carreau-gutter::before { background: #e5484d; }
.carreau-scrollcell[data-status="unresponsive"] .carreau-gutter-status { animation: carreau-unresponsive 1.1s steps(1, end) infinite; }
.carreau-scrollcell.selected > .carreau-gutter::before, .carreau-scrollcell.focus-path > .carreau-gutter::before { width: 4px; }
.carreau-cell-close {
  position: absolute; top: 4px; right: 5px; z-index: 1; width: 18px; height: 18px; border-radius: 3px;
  display: flex; align-items: center; justify-content: center; cursor: pointer; font-size: 15px; line-height: 1;
  color: light-dark(#8a8d98, #6c6f78);
}
.carreau-cell-close::before { content: "×"; }
.carreau-cell-close:hover { color: light-dark(#1d1e22, #eee); background: light-dark(#e3e5ea, #3a3d48); }
/* a secondary focus: what cell operations act on, when not the selection (Workspace.operand) */
.carreau.nav-mode .carreau-pane.secondary { outline: 1px dotted light-dark(#8a8d98, #80838d); outline-offset: -2px; }
.carreau-long.empty { padding: 0; height: 7px; }
/* A cell whose content draws nothing (a command that printed nothing, a \`cd\`): its header
   alone, no space under it. */
/* (Nor the least height a cell is given: its header holds it open already.) */
.carreau-natural-column.carreau-scrollcell:has(> .carreau-body > .carreau-long:not(.empty)) { min-height: 0; }
.carreau-body:has(> .carreau-content:not([hidden]) > buche-b[data-empty]) { padding-bottom: 0; }
.carreau-body:has(> .carreau-content:not([hidden]) > buche-b[data-empty]) > .carreau-long { margin-bottom: 0; }
/* (Collapsed, not hidden: what's in it may still be measuring itself, a terminal starting.) */
.carreau-content > buche-b[data-empty] { flex: 0 0 0px; height: 0; overflow: hidden; }

/* ---------- buche: confined carreau ---------- */
/* Menus: a backdrop (a press outside closes) under the menu. */
.carreau-menu-backdrop { position: absolute; inset: 0; z-index: 99; }
/* What follows the pointer at once during a drag (the page sets --drag-dx/--drag-dy). A splitter: the children on both sides take their sizes from the offset (set on their split), within 30px of each end, as the weights committed on release will (their measured sizes are border boxes: so is the basis). */
.carreau-row > .carreau-split-a { box-sizing: border-box; flex: 0 0 clamp(30px, calc(var(--pa) + var(--drag-dx, 0px)), calc(var(--pa) + var(--pb) - 30px)) !important; }
.carreau-row > .carreau-split-b { box-sizing: border-box; flex: 0 0 clamp(30px, calc(var(--pb) - var(--drag-dx, 0px)), calc(var(--pa) + var(--pb) - 30px)) !important; }
.carreau-column > .carreau-split-a { box-sizing: border-box; flex: 0 0 clamp(30px, calc(var(--pa) + var(--drag-dy, 0px)), calc(var(--pa) + var(--pb) - 30px)) !important; }
.carreau-column > .carreau-split-b { box-sizing: border-box; flex: 0 0 clamp(30px, calc(var(--pb) - var(--drag-dy, 0px)), calc(var(--pa) + var(--pb) - 30px)) !important; }
.carreau-float.moving { left: calc(var(--x) + var(--drag-dx, 0px)); top: calc(var(--y) + var(--drag-dy, 0px)); }
.carreau-float.resize-e, .carreau-float.resize-ne, .carreau-float.resize-se { width: max(160px, calc(var(--w) + var(--drag-dx, 0px))); }
.carreau-float.resize-s, .carreau-float.resize-se, .carreau-float.resize-sw { height: max(100px, calc(var(--h) + var(--drag-dy, 0px))); }
.carreau-float.resize-w, .carreau-float.resize-nw, .carreau-float.resize-sw { left: min(calc(var(--x) + var(--drag-dx, 0px)), calc(var(--x) + var(--w) - 160px)); width: max(160px, calc(var(--w) - var(--drag-dx, 0px))); }
.carreau-float.resize-n, .carreau-float.resize-ne, .carreau-float.resize-nw { top: min(calc(var(--y) + var(--drag-dy, 0px)), calc(var(--y) + var(--h) - 100px)); height: max(100px, calc(var(--h) - var(--drag-dy, 0px))); }
.carreau-cell-resizing { height: max(40px, calc(var(--h0) + var(--drag-dy, 0px) * var(--sign))) !important; flex: none !important; }
/* A cell: its boundary fills its tab's content. */
.carreau-content > buche-b { flex: 1 1 auto; min-height: 0; overflow: auto; }
.carreau-tab .styled-text { white-space: nowrap; }
.carreau-tab.status-done .carreau-tab-short { opacity: 0.6; }
.carreau-tab.status-error .carreau-tab-short { color: light-dark(#c62828, #ef6b6b); }
.carreau-long .styled-text { white-space: pre; }

/* What read scroll positions, in CSS (scroll-driven animations: no script, no round trip). */
/* The tab bar's shadows: where tabs are scrolled off. */
.carreau-tabs { scroll-timeline: --carreau-tabs inline; }
.carreau-tabs-wrap { timeline-scope: --carreau-tabs; }
.carreau-tabs-wrap::before { animation: carreau-more-left linear both; animation-timeline: --carreau-tabs; }
.carreau-tabs-wrap::after { animation: carreau-more-right linear both; animation-timeline: --carreau-tabs; }
@keyframes carreau-more-left { from { opacity: 0; } 2% { opacity: 1; } to { opacity: 1; } }
@keyframes carreau-more-right { from { opacity: 1; } 98% { opacity: 1; } to { opacity: 0; } }
/* Scroll splits' edges fade where there's more to see that way. (In a shadow root, @property
   doesn't register: the custom properties switch rather than glide.) */
.carreau-scroll-column { animation: carreau-fade-start linear both, carreau-fade-end linear both; animation-timeline: scroll(self block), scroll(self block); }
.carreau-scroll-row { animation: carreau-fade-start linear both, carreau-fade-end linear both; animation-timeline: scroll(self inline), scroll(self inline); }
@keyframes carreau-fade-start { from { --carreau-fade-start: 0px; } 1% { --carreau-fade-start: var(--carreau-fade); } to { --carreau-fade-start: var(--carreau-fade); } }
@keyframes carreau-fade-end { from { --carreau-fade-end: var(--carreau-fade); } 99% { --carreau-fade-end: var(--carreau-fade); } to { --carreau-fade-end: 0px; } }

/* (buche: a pane's contents close to its edges: 2px; a cell's long strip follows.) */
.carreau-pane:not(.carreau-scrollcell) > .carreau-body:not(.shows-group) { padding: 2px; }
.carreau-pane:not(.carreau-scrollcell) > .carreau-body:not(.shows-group) > .carreau-long { margin: -2px -2px 4px; }

/* (buche: an empty slot (a new tab): what goes in it, to pick.) */
.carreau-slot-wrap { height: 100%; display: flex; align-items: center; justify-content: center; box-sizing: border-box; padding: 12px; }
.carreau-slot { display: flex; flex-direction: column; gap: 6px; padding: 14px 18px; width: min(420px, 100%); box-sizing: border-box; outline: none; font: 13px system-ui; color: light-dark(#23252b, #d7d9de); }
.carreau-slot-list { display: flex; flex-direction: column; gap: 2px; }
.carreau-slot-option { display: flex; gap: 10px; align-items: baseline; padding: 4px 8px; border-radius: 4px; cursor: pointer; }
.carreau-slot-option:hover { background: light-dark(#0000000a, #ffffff0d); }
.carreau-slot-option.on { background: light-dark(#3a6fd822, #5a8cf033); }
.carreau-slot-n { color: light-dark(#8a8d96, #80838d); font-size: 11px; min-width: 1ch; }
.carreau-slot-field { font: 13px ui-monospace, monospace; padding: 5px 8px; border-radius: 4px; color: inherit; background: light-dark(#fff, #15161b); border: 1px solid light-dark(#d3d6de, #3a3d4a); outline: none; }
.carreau-slot-field:focus { border-color: light-dark(#3a6fd8, #5a8cf0); }
.carreau-slot-hint, .carreau-slot-message { color: light-dark(#8a8d96, #80838d); font-size: 12px; text-align: center; }
.carreau-slot-message { font-style: italic; }
` + STYLED_CSS + `
/* Prompt columns (core/prompt.ts): the prompt, below the cells, draws its cell. */
.carreau-prompt { display: flex; flex-direction: column; padding: 0; min-height: 0; }
.carreau-prompt > * { flex: 1 1 auto; min-width: 0; }
/* (A stream is the size container its terminals size themselves on.) */
.carreau-frame-inner.carreau-scroll-column { container-type: size; }
/* A header (\`long\`) with a context line above it: a command, where it was typed (as buche's echo). */
.carreau-long:has(> .carreau-long-context) { padding-top: 2px; padding-bottom: 2px; }
.carreau-long-context { font-size: 11px; line-height: 14px; opacity: 0.9; }
.carreau-long-context + .carreau-long-command { padding-top: 2px; }
.carreau-long-context > .styled-text, .carreau-long-command > .styled-text { white-space: pre-wrap; }
.carreau-long-context .styled-text-spaced { display: flex; width: 100%; }
/* Whether a cell's content has a size of its own to fill (\`--buche-fill\`: custom properties cross
   shadow roots; a terminal reads it with a style query): in a pane of its own, yes; a cell of a
   stream sized by its content, no; one given a height (its gutter dragged), or maximized, yes. */
.carreau-pane { --buche-fill: 1; }
.carreau-natural-column, .carreau-natural-row { --buche-fill: 0; }
.carreau-cell-sized, .carreau.is-maximized .max-path { --buche-fill: 1; }
/* A pop (a bare window that fits its content): plain, its cell as tall as its content. */
.carreau-float-fit .carreau-pane { --buche-fill: 0; }
.carreau-float-bare .carreau-cell-close { display: none; }
/* (Not \`visibility\`: the boundaries inside reset what they inherit.) */
.carreau-float.carreau-unplaced { opacity: 0; pointer-events: none; }
/* A window that fits its content: its height is its content's, up to --h, growing upwards from
   the bottom of its rect. */
.carreau-float.carreau-float-fit { top: auto; bottom: calc(100% - var(--y) - var(--h)); height: auto; max-height: var(--h); }
`;
