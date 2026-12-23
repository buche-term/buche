// carreau's view, confined: the layout drawn as a tree (`ctx.h`), from the workspace's
// document. What needs the page (measuring, following a drag, keys whatever has the focus,
// focus itself) goes through buche's gestures (src/host/gestures.ts): `drag` props and
// `onDragStart`/`onDragMove`/`onDragEnd` handlers, `data-measure` keys (see dnd.ts), `keys`
// and `onKey`, `focus` tokens. During a drag, what must follow the pointer at once (a
// splitter, a window) does so through `--drag-dx` / `--drag-dy`; the drop indicators follow
// a round trip behind.
//
// The view lives in the boundary's ephemeral state (`ctx.state`): its workspace (whose
// undo history is the session's), the drag, the menu, what's being edited. It draws again
// when any of it changes (`bump`).

import { type ActionRef, type ActionRegistry, carreauActions, FALLBACK_FLOAT } from "./core/actions.ts";
import { cellAccent } from "./core/colors.ts";
import { type MenuAction, type MenuSpec, PANE_MENU, TAB_MENU } from "./core/menus.ts";
import {
    activeGroup,
    afterActive,
    allTabs,
    type BarMode,
    type Ctx as KindCtx,
    complexAt,
    deserialize,
    findTab,
    type FloatingWindow,
    genId,
    groupTab,
    find,
    isCell,
    isSplit,
    isSticky,
    kind,
    type LayoutNode,
    type PaneNode,
    panes,
    paneDisplay,
    pathTo,
    type Rect,
    rootCtx,
    type SplitNode,
    shownIndex,
    type Tab,
    treesOf,
    union,
    walk,
    type WorkspaceData,
} from "./core/model.ts";
import { randomName } from "./core/names.ts";
import { columnOf, nextOrder, type PromptColumnNode, promptTab, speakerOf } from "./core/prompt.ts";
import { type DocStore, docFor, freshNav, type Nav, type Selection, Workspace, type WsDoc } from "./core/workspace.ts";
import { type DndHost, DragDrop, LINK_PATHS, type Pointer, type Shape } from "./dnd.ts";
import { KeyHandler, type KeysConfig, setMod } from "./keys.ts";
import { clamp, resolveColor } from "../lib/color.ts";
import { icon, plainText, styled } from "../lib/styled.ts";
import { isRecord } from "../../core/types.ts";

/** What a tab shows, from its cell's producer: data, not HTML. */
export interface TabInfo {
    label?: unknown;
    /** What a stream cell's header (its draggable top) shows: e.g. the command it runs. */
    long?: unknown;
    /** A line above `long`, in small type: e.g. where the command was typed. */
    context?: unknown;
    icon?: unknown;
    accent?: string;
    status?: string;
    /** A prompt's: how many clears its producer was asked for (Ctrl+L, `clear`): see `sync`. */
    clear?: number;
}

interface MRect {
    x: number;
    y: number;
    w: number;
    h: number;
    v?: { x: number; y: number; w: number; h: number } | null;
    /** Its borders (and scrollbars): its size less its inner size, when it has any. */
    edge?: { w: number; h: number };
}

type H = (tag: string, props: Record<string, unknown> | null, ...children: unknown[]) => unknown;

const cx = (...parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(" ");
const MIN_CELL = 40;
const FLOAT_MIN_W = 160;
const FLOAT_MIN_H = 100;
const HOLD_TO_DOCK = 1000;
const HOLD_RING_DELAY = 150;
const HOLD_TOLERANCE = 4;
const DEFAULT_CELL_LIMIT = 20000;

/** The ids of a layout's tabs (group tabs too: a prompt's is its cell's). */
function tabIds(data: WorkspaceData): Set<string> {
    return new Set(treesOf(data).flatMap(allTabs).map((t) => t.id));
}

function deepFreeze<T>(x: T): T {
    if (x && typeof x === "object" && !Object.isFrozen(x)) {
        Object.freeze(x);
        for (const v of Object.values(x)) {
            deepFreeze(v);
        }
    }
    return x;
}

const plain = (x: unknown) => JSON.parse(JSON.stringify(x));
/** (The node's values, loosely typed.) */
const isObj = isRecord as (v: unknown) => v is Record<string, any>;

/** A drag gesture of the view's own (not a drop: those are dnd's). */
type Gesture =
    | { kind: "splitter"; parent: string; a: string; b: string; pa: number; pb: number; ea: number; eb: number; horiz: boolean; i: number }
    | { kind: "cell"; node: string; h0: number; sign: 1 | -1 }
    | { kind: "move"; win: string; x: number; y: number; anchor: [number, number]; docking: boolean; cancelHold: (() => void) | null; ring: [number, number] | null }
    | { kind: "resize"; win: string; dir: string };

/** Whether a tab's group holds a prompt column (as its root, through the slots wrapping it). */
function holdsPrompt(group: { children: LayoutNode[] }): boolean {
    let n: LayoutNode | undefined = group.children[0];
    while (n?.type === "slot") n = (n as { children: LayoutNode[] }).children[0];
    return n?.type === "prompt-column";
}

export class CarreauView implements DndHost {
    ws!: Workspace;
    dnd: DragDrop;
    keys: KeyHandler;
    /** The latest render's node and ctx (commits, timers, redraws go through it). */
    ctx: any;
    node: any;
    /** The boundary's geometry, as measured last. */
    rects: Record<string, MRect> = {};
    navMode: "off" | "held" = "off";
    menu: { spec: MenuSpec; mctx: { node?: string; tab?: string }; at: { x: number; y: number }; anchor?: string; sub?: number } | null = null;
    editing: { kind: "pane" | "tab"; id: string; value: string; sel?: number; onCancel?: () => void; release: () => void; token: number } | null = null;
    gesture: Gesture | null = null;
    private holds = new Map<string, number>();
    private holdsVersion = 0;
    /** Where the focus goes next (a tab's content), and a token that changes to say so. */
    private focus: { tab: string; n: number } | null = null;
    private version = 0;
    private tokens = 0;
    // The document, and what the state has.
    private doc!: WsDoc;
    private seenLayout = "";
    private sentLayout = "";
    private sentLocal = "";
    private sentTabs = new Set<string>();
    private ids = new Set<string>();
    private info: Record<string, TabInfo> = {};
    /** Each prompt's clear count, as last seen (see `sync`). */
    private clears = new Map<string, number>();
    private closing = new Set<string>();
    /** Cells kept off the layout on purpose (a shell started in a slot: its own cell, which shows
     *  nothing, its prompt being the slot's): no tab, and not taken as closed; closed once done. */
    private hidden = new Set<string>();
    /** Closes waiting for their cells to go (see the lifecycle, in `sync`). */
    private closes = new Map<string, { ok: () => void; fail: () => void; refused: number }>();
    /** Messages for the producer, sent with the next commit. */
    private outbox: unknown[] = [];
    private lifted: Record<string, boolean> = {};
    private started = false;

    constructor() {
        this.dnd = new DragDrop(this);
        this.keys = new KeyHandler(this);
    }

    // ── The document ────────────────────────────────────────────────────────

    private store: DocStore = {
        get: () => this.doc,
        set: (next) => {
            this.doc = deepFreeze(next);
            this.flush();
        },
    };

    /** Draw again (the view's own state changed). */
    bump(): void {
        this.version++;
        this.ctx.setState({ view: this, v: this.version });
    }

    /** Commit what changed: the layout (state), the overlay entry, and messages for closes. */
    private flush(): void {
        if (!this.started) {
            return;
        }
        const layoutJson = JSON.stringify(this.doc.layout);
        const now = tabIds(this.doc.layout);
        const closed = [...this.sentTabs].filter((id) => !now.has(id) && this.ids.has(id) && !this.closing.has(id) && !this.hidden.has(id));
        const reopened = [...now].filter((id) => this.closing.has(id));
        for (const id of closed) this.closing.add(id);
        for (const id of reopened) this.closing.delete(id);
        this.sentTabs = now;
        const change: Record<string, unknown> = {};
        if (layoutJson !== this.sentLayout) {
            change.patch = [{ op: "add", path: "/layout", value: plain(this.doc.layout) }];
            this.sentLayout = layoutJson;
        }
        const local = { nav: this.doc.nav, closing: [...this.closing], hidden: [...this.hidden], lifted: this.lifted };
        const localJson = JSON.stringify(local);
        if (localJson !== this.sentLocal) {
            change.local = plain(local);
            this.sentLocal = localJson;
        }
        const messages: unknown[] = this.outbox.splice(0);
        if (closed.length) messages.push({ carreau: "close", cells: closed });
        if (reopened.length) messages.push({ carreau: "reopen", cells: reopened });
        if (!messages.length) {
            if (change.patch || change.local) this.ctx.commit(change);
        } else {
            messages.forEach((message, i) => this.ctx.commit(i === 0 ? { ...change, message } : { message }));
        }
    }

    private layoutOf(node: any): WorkspaceData {
        if (node.layout !== undefined && node.layout !== null) {
            try {
                return deserialize(node.layout);
            } catch {
                // (a bad layout: start over)
            }
        }
        const tabs: Tab[] = [...this.ids].filter((id) => !this.closing.has(id)).map((id) => ({ id, title: id }));
        return { root: { type: "pane", id: "main", weight: 1, active: 0, keep: true, tabs }, floating: [] };
    }

    /** A cell's closing state, as its producer says (`closing`, in the node: the host's copy of
     *  the cells' `$closing` and `$refused`, which it can read and we may not). */
    private closingOf(id: string): { closing: boolean; refused: number } {
        const cell = isObj(this.node?.cells) && !this.ctx.isHandle(this.node.cells) ? this.node.cells[id] : undefined;
        // (A cell we can read says it itself.)
        const c = isObj(cell) && !this.ctx.isHandle(cell) ? { closing: cell.$closing, refused: cell.$refused } : isObj(this.node?.closing) ? this.node.closing[id] : undefined;
        return { closing: isObj(c) && c.closing === true, refused: isObj(c) && typeof c.refused === "number" ? c.refused : 0 };
    }

    /** Take in the node (and the overlay): the first time, or what changed elsewhere. */
    private sync(node: any, ctx: any): void {
        const cells = isObj(node.cells) && !ctx.isHandle(node.cells) ? node.cells : {};
        const next = new Set(Object.keys(cells));
        this.info = {};
        for (const id of next) {
            const c = cells[id];
            const own = isObj(c) && !ctx.isHandle(c) ? c.$tab : undefined;
            const given = isObj(node.tabs) ? node.tabs[id] : undefined;
            if (own ?? given) this.info[id] = (own ?? given) as TabInfo;
        }
        const gone = [...this.ids].filter((id) => !next.has(id));
        this.ids = next;
        if (!this.started) {
            const local = isObj(ctx.local) ? ctx.local : {};
            for (const id of Array.isArray(local.closing) ? local.closing : []) this.closing.add(String(id));
            for (const id of Array.isArray(local.hidden) ? local.hidden : []) this.hidden.add(String(id));
            this.lifted = isObj(local.lifted) ? { ...local.lifted } : {};
            const layout = this.layoutOf(node);
            const nav = { ...freshNav(layout.root), ...(isObj(local.nav) ? local.nav : {}) } as Nav;
            this.doc = deepFreeze(docFor(layout, nav));
            this.seenLayout = JSON.stringify(node.layout ?? null);
            this.sentLayout = node.layout ? JSON.stringify(this.doc.layout) : "";
            this.sentLocal = JSON.stringify(ctx.local ?? null);
            this.sentTabs = node.layout ? tabIds(this.doc.layout) : new Set();
            this.ws = new Workspace(this.store);
            // (Closing a cell: its producer is told, and the tab shows as closing until the cell is
            // gone from the state (the producer's word that it closed), or until its `$closing` goes
            // back to false (refused: the tab stays). Forced: told so, and gone now.)
            this.ws.lifecycle = {
                closeTab: (tab) => new Promise<void>((ok, fail) => {
                    if (!this.ids.has(tab.id)) return ok();
                    this.closes.set(tab.id, { ok, fail, refused: this.closingOf(tab.id).refused });
                    this.outbox.push({ carreau: "close", cells: [tab.id] });
                    this.flush();
                }),
                forceCloseTab: async (tab) => {
                    const pending = this.closes.get(tab.id);
                    this.closes.delete(tab.id);
                    pending?.ok();
                    if (!this.ids.has(tab.id)) return;
                    // (Its cell may stay a moment: its tab doesn't come back meanwhile.)
                    this.closing.add(tab.id);
                    // (Sent as the tab goes: the workspace removes it right after this, and commits.)
                    this.outbox.push({ carreau: "close", cells: [tab.id], force: true });
                },
                // (A new tab (insert: Mod+T, Alt+Q I): an empty slot, asking what goes in it (see
                // `slotV`).)
                spawn: () => ({ ...groupTab(randomName()), data: { slot: true } }),
            };
            // (Finished cells, for "clear": by their producers' statuses.)
            this.ws.statusOf = (t: Tab) => this.infoOf(t).status;
            this.ws.onChange(() => {
                this.selectHeldPrompt();
                this.followShown();
                this.bump();
            });
            this.started = true;
            this.ws.validateNav();
            if (node.mod === "Meta" || node.mod === "Ctrl") setMod(node.mod);
            this.keys.configure(node.keys === null ? { activation: null } : isObj(node.keys) ? (node.keys as KeysConfig) : undefined);
        } else {
            const layoutJson = JSON.stringify(node.layout ?? null);
            if (node.layout && layoutJson !== this.seenLayout && layoutJson !== this.sentLayout) {
                // A layout from elsewhere (the producer): it replaces ours, and our history.
                this.doc = deepFreeze(docFor(this.layoutOf(node), this.doc.nav));
                this.sentLayout = JSON.stringify(this.doc.layout);
                this.sentTabs = tabIds(this.doc.layout);
                this.ws.forget();
                this.ws.validateNav();
            }
            this.seenLayout = layoutJson;
        }
        // (Hidden cells: gone, forgotten; done (their process ended), closed.)
        for (const id of [...this.hidden]) {
            if (!next.has(id)) this.hidden.delete(id);
            else if (["done", "error"].includes(String(this.info[id]?.status ?? ""))) {
                this.hidden.delete(id);
                this.closing.add(id);
                this.outbox.push({ carreau: "close", cells: [id] });
            }
        }
        if (this.outbox.length) this.flush();
        // (Closes pending: done once the cell is gone; refused once it has refused one more.)
        for (const [id, c] of this.closes) {
            if (!next.has(id)) {
                this.closes.delete(id);
                c.ok();
            } else if (this.closingOf(id).refused > c.refused) {
                this.closes.delete(id);
                c.fail();
            }
        }
        this.reconcile(gone, cells);
        // (A prompt asked to clear (its `$tab.clear` counts them; its producer cleared its own
        // cells): its column's finished cells go, those of the prompts merged with it too. Counts
        // seen the first time (a window opening): only taken note of.)
        for (const id of gone) this.clears.delete(id);
        for (const id of next) {
            const n = typeof this.info[id]?.clear === "number" ? this.info[id]!.clear! : 0;
            const was = this.clears.get(id);
            this.clears.set(id, n);
            const col = was !== undefined && n > was ? this.shownColumnOf(id) : null;
            if (col) void this.ws.clear({ id: col.id });
        }
    }

    /** Tabs for cells that have none (unless closing): where their `$place` says, else in the
     *  focused pane; none for cells gone. */
    private reconcile(gone: string[], cells: Record<string, any>): void {
        // (The pop's window went some other way: its cell closed, ✕...)
        if (this.pop && !this.ws.node(this.pop.paneId)) this.pop = null;
        let changed = false;
        for (const id of gone) changed = this.closing.delete(id) || changed;
        for (const id of gone) this.slotted.delete(id);
        const have = tabIds(this.doc.layout);
        const fresh = [...this.ids].filter((id) => !have.has(id) && !this.closing.has(id) && !this.hidden.has(id));
        const places = isObj(this.node?.places) ? this.node.places : {};
        const added = fresh.filter((id) => {
            const place = places[id] ?? (isObj(cells[id]) && !this.ctx.isHandle(cells[id]) ? cells[id].$place : undefined);
            return !(isObj(place) && this.placeHint(id, place));
        });
        // (A tab whose close was pending goes with its close (the focus moves as closes move it).
        // The others, gone on their own (a prompt that ended), go as if closed: the focus, if it
        // was there, moves as a close moves it (to the tab on its right, in its pane...).)
        const removed = gone.filter((id) => have.has(id) && !this.ws.isClosing(id));
        if (removed.length) this.ws.hostRemoveTabs(removed);
        if (added.length) {
            const sel = this.ws.node(this.ws.selection.id);
            const target = sel?.type === "pane" ? sel.id : panes(this.ws.root)[0]?.id;
            this.ws.hostChange((forest) => {
                for (const { node: n } of walk(forest)) {
                    if (n.type === "pane" && n.id === target && added.length) {
                        n.tabs.push(...added.map((id) => ({ id, title: id })));
                        n.active = n.tabs.length - 1;
                        break;
                    }
                }
            });
        } else if (changed) {
            this.flush();
        }
    }

    // ── Pop ──────────────────────────────────────────────────────────────────
    // `@pop`: a cell in a floating window of its own, over the prompt it was run from, for a quick
    // look or interaction (as buche had it). One at a time: a new pop closes the previous one. The
    // window has no chrome; its height is the cell's, its bottom just above the prompt. Once it
    // had the focus, the focus leaving it closes it (its tab closes: its producer stops what runs
    // there). Escape in it, once what runs there is done: back to the prompt (which closes it).

    /** The pop shown: its window's pane, its cell, whether it had the focus, whether it's where
     *  it goes (it waits for the geometry, hidden), what it goes over. */
    private pop: { paneId: string; tab: string; focused: boolean; placed: boolean; base: string; anchorTab: string | null } | null = null;
    /** Asks for the geometry (`measure`): a pop to place. */
    private measureToken = 0;

    /** Show a cell (its pane: `node`) as the pop, over the anchor's pane (`base`): hidden until
     *  the geometry comes (`placePop`). */
    private popUp(tab: string, node: PaneNode, base: PaneNode, anchorTab: string | null): boolean {
        this.dismissPop();
        if (!this.ws.hostFloat(node, { ...FALLBACK_FLOAT, w: 480 }, { bare: true, fit: true })) return false;
        this.pop = { paneId: node.id, tab, focused: false, placed: false, base: base.id, anchorTab };
        this.measureToken++;
        return true;
    }

    /** The pop, where it goes: across its pane, its bottom just above the prompt it was run from
     *  (the anchor's, a prompt's or that of the stream it is in), as tall as it may be (its
     *  content decides: it fits). */
    private placePop(): void {
        const pop = this.pop;
        if (!pop || pop.placed) return;
        const r = this.pxRect(pop.base);
        const stream = pop.anchorTab ? (this.columnOf(pop.anchorTab) ? pop.anchorTab : this.streamTab(pop.anchorTab)) : null;
        const col = stream ? this.shownColumnOf(stream) : null;
        const prompt = col?.children[col.children.length - 1];
        const p = prompt ? this.pxRect(prompt.id) : null;
        const margin = 8;
        if (r) {
            // (A prompt not shown: no edge to keep clear, so within the pane.)
            const bottom = p?.h ? p.y - 4 : r.y + r.h - margin;
            const h = Math.max(60, bottom - (r.y + margin));
            const rect = { x: r.x + margin, y: bottom - h, w: Math.max(240, r.w - 2 * margin), h };
            this.ws.edit(() => {
                const win = this.ws.floating.find((w) => w.root.id === pop.paneId);
                if (win) win.rect = rect;
            });
        }
        pop.placed = true;
        this.ws.emit();
    }

    /** The focus moved: into the pop (it has had it), or out of it (then it closes). */
    private focusMoved(paneId: string | null): void {
        // (`paneId`: the pane, or the prompt, the focus is in.)
        // (The selection follows the focus, as it does the pointer: what Mod+W closes, say, is
        // the tab of what has the focus, a cell of the prompt's column, not the column's tab.)
        const n = paneId ? this.ws.node(paneId) : null;
        // (The focus is there already: nothing for `followShown` to do.)
        if (n && this.ws.selection.id !== n.id) {
            this.focusing = true;
            try {
                this.ws.select({ id: n.id });
            } finally {
                this.focusing = false;
            }
        }
        if (!this.pop) return;
        if (paneId !== null && paneId === this.pop.paneId) this.pop.focused = true;
        else if (this.pop.focused) this.dismissPop();
    }

    /** Close the pop, if any: its window goes, and its tab with it (its producer is told). */
    private dismissPop(): void {
        const pop = this.pop;
        if (!pop) return;
        this.pop = null;
        this.ws.hostChange((forest) => {
            for (const sl of forest.children as SplitNode[]) {
                if (sl.children[0] && find(sl.children[0], pop.paneId)) {
                    sl.children = [];
                    return;
                }
            }
            return false;
        });
    }

    /** Escape in the pop: once what runs there is done, back to the prompt (which closes it). */
    private popEscape(): void {
        const tab = this.pop && this.ws.findTab(this.pop.tab)?.pane.tabs.find((t) => t.id === this.pop!.tab);
        const status = tab ? this.infoOf(tab).status : undefined;
        if (status === "done" || status === "error") this.focusPrompt();
    }

    /** The pane holding a node, out of any scroll stream it is in (the stream's own tab's). */
    private outerPane(id: string): PaneNode | null {
        const idx = this.ws.index();
        let n: LayoutNode | null = idx.node(id);
        for (;;) {
            const parent: LayoutNode | null = n && idx.parent(n.id);
            if (!n || !parent) return n?.type === "pane" ? n : null;
            if (n.type === "pane" && !kind(parent).scroll) return n;
            n = parent.type === "slot" ? idx.parent(parent.id) : parent;
        }
    }

    /** A new tab, in the pane holding what's focused, past the streams it may be in (a prompt, a
     *  cell of a prompt's stream): as old buche's Cmd+T. */
    spawnTabOuter(): boolean {
        const sel = this.ws.node(this.ws.selection.id);
        if (!sel) return false;
        // (A split: its most recently focused pane, as `spawn` goes; then out of streams.)
        const start = isSplit(sel) ? this.ws.descend(sel) ?? sel.id : sel.id;
        const p = this.outerPane(start);
        if (!p) return false;
        // (In a new tab's group, empty (its slot showing): a new tab in it (Mod+T twice: a group, and
        // what goes in it).)
        const front = p.tabs[p.active];
        const inner = !p.tabs.length && this.slotTabOf(p.id) ? p : front?.data?.slot ? this.emptyRootOf(front) : null;
        if (inner) return this.newTabIn(inner);
        return !!this.ws.spawnTabInto(p.id);
    }

    /** The focused cell's tab, moved out of the streams it is in (a prompt's, a scroll split's)
     *  to a tab of its own in the pane holding them: beside the prompt's tab. (A cell in no
     *  stream: nothing.) The focus stays as for any cell operation (from a prompt: there). */
    moveTabOuter(): boolean {
        return this.ws.withOperand(() => {
            const sel = this.ws.node(this.ws.selection.id);
            const tab = sel?.type === "pane" && !this.ws.selection.range ? sel.tabs[sel.active] : undefined;
            const dest = sel && this.outerPane(sel.id);
            if (!tab || !dest || dest.id === sel.id) return false;
            const result = this.ws.tryDrop({ kind: "tab", tabId: tab.id }, afterActive(dest));
            if (!result) return false;
            this.ws.commitDrop(result);
            return true;
        }, false);
    }

    /** A new tab's group (a slot) that `paneId` is the empty root of. */
    private slotTabOf(paneId: string): Tab | null {
        const at = this.ws.index().holderTab(paneId);
        const t = at?.pane.tabs[at.index];
        return t?.data?.slot ? t : null;
    }

    /** A group tab's root pane, if it's empty. */
    private emptyRootOf(t: Tab): PaneNode | null {
        const root = t.group?.children[0];
        return root?.type === "pane" && !root.tabs.length ? (this.ws.node(root.id) as PaneNode) : null;
    }

    /** A new tab (an empty slot) in `pane`, which may have none to make it from. */
    private newTabIn(pane: PaneNode): boolean {
        const tab = this.ws.lifecycle.spawn?.(pane.tabs[pane.active] ?? { id: "", title: "" });
        if (!tab) return false;
        return !!this.ws.hostDrop({ kind: "external", node: { type: "pane", id: genId("p"), weight: 1, active: 0, tabs: [tab] } as PaneNode }, { kind: "tab", paneId: pane.id, index: pane.tabs.length });
    }

    /** The prompt-column a tab holds, if any. */
    private columnOf(tabId: string): PromptColumnNode | null {
        const at = this.ws.findTab(tabId);
        return at ? columnOf(at.pane.tabs[at.index]) : null;
    }

    /** The prompt-column a tab's cells go into: its own; merged, the shown one (its complex's
     *  first member's: the others' are hidden). */
    private shownColumnOf(tabId: string): PromptColumnNode | null {
        const at = this.ws.findTab(tabId);
        const first = at ? complexAt(at.pane, at.index).tabs[0] : undefined;
        return (first && this.columnOf(first.id)) ?? this.columnOf(tabId);
    }

    /** The tab holding the stream (prompt-column) a cell is in, if it is in one. */
    private streamTab(tabId: string): string | null {
        const idx = this.ws.index();
        const at = this.ws.findTab(tabId);
        let n: LayoutNode | null = at ? at.pane : null;
        while (n) {
            const parent: LayoutNode | null = idx.parent(n.id);
            if (!parent) return null;
            const at = parent.type === "slot" && n.type === "prompt-column" ? idx.holderTab(n.id) : null;
            if (at) return at.pane.tabs[at.index].id;
            n = parent;
        }
        return null;
    }

    /** Where things go when nothing says: the pane named "main", or the one it started with
     *  (id "main", unnamed), or the first one. */
    private defaultPane(): PaneNode | null {
        const first = this.ws.node("main");
        return this.ws.paneByName("main") ?? (first?.type === "pane" ? first : null) ?? panes(this.ws.root)[0] ?? null;
    }

    /**
     * Put a new cell where its producer would like it, as buche's zones did (`$place`, or the
     * workspace's `places[id]`: `{zone?, anchor?, prompt?, focus?}`). A prompt (`prompt: true`)
     * is a tab holding a prompt-column (the cell drawn in its prompt); started from a stream
     * (its anchor is in one), it goes beside the stream's tab. A cell, `inline` (the default)
     * with an anchor: into its anchor's stream (a prompt's: just above the prompt; a cell's: just
     * after it); `tab`: beside the anchor; `left`/`right`/`up`/`down` (`l`...): into the pane on
     * that side of the anchor's (out of streams; made if none); `sleft`... (`sl`...): a new pane
     * on that side; `float`/`pop` (`f`): a floating window; any other name: the pane of that
     * name (made, on the right, if none). False: not placed (then, the focused pane).
     * `outer: true`: the anchor, if in a stream, is the stream's tab (`tab`: beside it, not in it).
     */
    private placeHint(id: string, place: Record<string, unknown>): boolean {
        const ALIAS: Record<string, string> = { l: "left", r: "right", u: "up", d: "down", sl: "sleft", sr: "sright", su: "sup", sd: "sdown", f: "float" };
        const SPLIT: Record<string, "left" | "right" | "top" | "bottom"> = { sleft: "left", sright: "right", sup: "top", sdown: "bottom" };
        const zone = ALIAS[String(place.zone ?? "inline")] ?? String(place.zone ?? "inline");
        const isPrompt = place.prompt === true;
        const title = plainText(this.info[id]?.label ?? "") || id;
        const tab: Tab = isPrompt ? promptTab(id, title) : { id, title };
        const anchored = typeof place.anchor === "string" && this.ws.findTab(place.anchor) ? place.anchor : null;
        let anchorTab = anchored;
        for (let up = anchorTab && place.outer === true ? this.streamTab(anchorTab) : null; up && up !== anchorTab; up = this.streamTab(up)) anchorTab = up;
        const at = anchorTab ? this.ws.findTab(anchorTab) : null;
        const focus = place.focus !== false;
        const newPane = (): PaneNode => ({ type: "pane", id: `p-${id}`, weight: 1, active: 0, tabs: [structuredClone(tab)] }) as PaneNode;
        const show = (tabId: string) => {
            const f = focus && this.ws.findTab(tabId);
            if (f) this.ws.activateTab(f.pane.id, f.index);
        };
        const into = (p: PaneNode, index = p.tabs.length) => {
            const was = p.tabs[p.active]?.id;
            const ok = this.ws.hostDrop({ kind: "external", node: newPane() }, { kind: "tab", paneId: p.id, index });
            // (Not to be shown: what the pane showed stays in front; a drop shows what it drops.)
            if (ok && !focus && was) {
                this.ws.hostChange((forest) => {
                    const f = findTab(forest, was);
                    if (!f) return false;
                    f.pane.active = f.index;
                });
            }
            if (ok) show(id);
            return !!ok;
        };

        // (The prompt of a shell started in a slot (anchored at the cell that took it): the slot is
        // its; that cell goes where it would have from the prompt, into the stream.)
        if (isPrompt && anchorTab && this.slotted.has(anchorTab)) {
            this.slotted.delete(anchorTab);
            // (The shell's own cell shows nothing (what it runs shows under its prompt): kept off the
            // layout (hidden, not closed: closed once it's done).)
            if (this.ids.has(anchorTab)) this.hidden.add(anchorTab);
            const ok = this.ws.hostChange((forest) => {
                const f = findTab(forest, anchorTab);
                if (!f) return false;
                f.pane.tabs[f.index] = structuredClone(tab);
                f.pane.active = f.index;
            });
            if (ok) {
                show(id);
                return true;
            }
            this.hidden.delete(anchorTab);
        }
        // (Into an empty slot (`~<its tab>`: a command run from it): in its place.)
        if (zone.startsWith("~") && this.ws.findTab(zone.slice(1))) {
            const slotId = zone.slice(1);
            this.slots.delete(slotId);
            this.slotted.add(id);
            // (Its group took something meanwhile (a tab dropped in): in there instead.)
            const slotTab = this.ws.findTab(slotId)!;
            const st = slotTab.pane.tabs[slotTab.index];
            const root = st.group?.children[0];
            if (st.group && !this.emptyRootOf(st)) {
                const first = root ? [...walk(root)].map((x) => x.node).find((x): x is PaneNode => x.type === "pane") : undefined;
                if (first) return into(first);
            }
            const ok = this.ws.hostChange((forest) => {
                const f = findTab(forest, slotId);
                if (!f) return false;
                f.pane.tabs[f.index] = structuredClone(tab);
                f.pane.active = f.index;
            });
            if (ok) show(id);
            return !!ok;
        }
        if (zone === "inline" && !isPrompt && anchorTab) {
            // Into the stream the anchor is in (its own, for a prompt; merged, the one shown: the
            // cell remembers where it came from).
            const col = this.shownColumnOf(anchorTab);
            if (col) {
                return this.ws.hostChange((forest) => {
                    const c = find(forest, col.id)?.node as PromptColumnNode | undefined;
                    if (c?.type !== "prompt-column") return false;
                    const n = newPane();
                    c.children.splice(c.children.length - 1, 0, n);
                    (c.cells ??= {})[n.id] = { order: Math.max(nextOrder(), ...Object.values(c.cells ?? {}).map((x) => x.order + 1)), origin: anchorTab };
                });
            }
            if (at && kind(this.ws.index().parent(at.pane.id) ?? at.pane).scroll) {
                return !!this.ws.hostDrop({ kind: "external", node: newPane() }, { kind: "side", targetId: at.pane.id, side: "bottom" });
            }
        }
        if (zone === "inline" || zone === "tab") {
            // A prompt goes out of streams: beside the stream's own tab.
            const stream = isPrompt && anchorTab ? this.streamTab(anchorTab) ?? (this.columnOf(anchorTab) ? anchorTab : null) : null;
            const beside = stream ? this.ws.findTab(stream) : at;
            const dest = beside?.pane ?? this.defaultPane();
            if (!dest) return false;
            return into(dest, beside ? beside.index + 1 : dest.tabs.length);
        }
        const base = (at ? this.outerPane(at.pane.id) : null) ?? this.defaultPane();
        if (!base) return false;
        if (zone === "left" || zone === "right" || zone === "up" || zone === "down") {
            // Into the neighbour pane's tabs (not into a stream it shows); none there: a new pane.
            const next = this.ws.cellAt(base.id, zone);
            const dest = next ? this.outerPane(next) : null;
            if (dest) return into(dest);
            const made = this.ws.hostPlace({ split: "tab", base: [{ id: base.id }, zone], force: true, focus: false }, tab);
            if (made) show(id);
            return !!made;
        }
        if (SPLIT[zone]) {
            const made = this.ws.hostPlace({ split: SPLIT[zone], base: { id: base.id }, focus: false }, tab);
            if (made) show(id);
            return !!made || into(base);
        }
        if (zone === "pop") return this.popUp(id, newPane(), base, anchorTab) || into(base);
        if (zone === "float") {
            return this.ws.hostFloat(newPane(), this.newWindowRect(base.id)) || into(base);
        }
        const named = this.ws.paneByName(zone);
        if (named) return into(named);
        const made = this.ws.hostPlace({ split: "right", base: { id: base.id }, focus: false }, tab);
        if (made) {
            this.ws.namePane(made, zone);
            show(id);
        }
        return !!made;
    }

    // ── Empty slots ─────────────────────────────────────────────────────────
    //
    // A new tab (insert) is an empty slot, offering what goes in it (as old buche's): a shell, or a
    // command to run there (or a tab dragged in: a group of it). Its field has the keyboard (nothing typed is lost to a focus moving): ↑/↓ move the
    // highlight, Enter runs what's typed (nothing: picks the highlighted), 1…9 pick (the field
    // empty), Esc cancels (the slot goes). What's run is the shell's to run, from the slot
    // (`zone`: `~<its tab>`): its cell takes the slot's place (see `placeHint`).

    private slots = new Map<string, { index: number; text: string; running: string | null }>();
    /** Cells that took an empty slot's place (a shell's prompt, coming next, takes it from them). */
    private slotted = new Set<string>();

    private slotOf(id: string) {
        let st = this.slots.get(id);
        if (!st) this.slots.set(id, (st = { index: 0, text: "", running: null }));
        return st;
    }

    private slotOptions(tabId: string): { label: string; pick: () => void }[] {
        return [{ label: "Shell", pick: () => this.runInSlot(tabId, { shell: true }, "a shell") }];
    }

    private runInSlot(tabId: string, what: { shell: true } | { command: string }, label: string): void {
        this.slotOf(tabId).running = label;
        this.outbox.push({ carreau: "run", zone: `~${tabId}`, ...what });
        this.flush();
        this.bump();
    }

    private slotV(h: H, t: Tab): unknown {
        const ctx = this.ctx;
        const st = this.slotOf(t.id);
        const options = this.slotOptions(t.id);
        const cancel = () => void this.ws.closeTab(t.id);
        const redraw = () => this.bump();
        if (st.running) {
            return h("div", { class: "carreau-slot", tabindex: 0, onKeyDown: ctx.on((e: any) => e.key === "Escape" && cancel()) },
                h("div", { class: "carreau-slot-message" }, `Starting ${st.running}…`));
        }
        const empty = !st.text.trim();
        const onKey = ctx.on((e: any) => {
            if (e.ctrlKey || e.metaKey || e.altKey) return;
            if (e.key === "ArrowDown") {
                st.index = Math.min(options.length - 1, st.index + 1);
                redraw();
            } else if (e.key === "ArrowUp") {
                st.index = Math.max(0, st.index - 1);
                redraw();
            } else if (e.key === "Enter") {
                const text = st.text.trim();
                if (text) this.runInSlot(t.id, { command: text }, text);
                else options[st.index]?.pick();
            } else if (e.key === "Escape") {
                cancel();
            } else if (empty && /^[1-9]$/.test(e.key) && Number(e.key) <= options.length) {
                options[Number(e.key) - 1].pick();
            }
        }, { prevent: empty ? ["ArrowUp", "ArrowDown", "Enter", "Escape", "1", "2", "3", "4", "5", "6", "7", "8", "9"] : ["ArrowUp", "ArrowDown", "Enter", "Escape"], stop: true });
        return h("div", { class: "carreau-slot" },
            h("div", { class: "carreau-slot-list" }, options.map((o, i) =>
                h("div", {
                    key: o.label,
                    class: cx("carreau-slot-option", empty && i === st.index && "on"),
                    onClick: ctx.on(() => o.pick(), { stop: true }),
                }, h("span", { class: "carreau-slot-n" }, String(i + 1)), o.label))),
            h("input", {
                class: "carreau-slot-field",
                placeholder: "…or a command to run here",
                spellcheck: false,
                value: st.text,
                focus: `slot:${t.id}`,
                onKeyDown: onKey,
                onInput: (e: any) => {
                    const was = !st.text.trim();
                    st.text = e.value ?? "";
                    // (Typing or not: what Enter and the digits do changes.)
                    if (was !== !st.text.trim()) redraw();
                },
            }),
            h("div", { class: "carreau-slot-hint" }, "Drag an existing tab here to create a new group."),
        );
    }

    // ── Geometry (DndHost) ──────────────────────────────────────────────────

    rect(key: string): Rect | null {
        const r = this.rects[key];
        return r ? { x: r.x, y: r.y, w: r.w, h: r.h } : null;
    }

    pxRect(id: string): Rect | null {
        return this.rect(`n:${id}`);
    }

    visRect(id: string): Rect | null {
        const r = this.rects[`n:${id}`];
        if (!r) return null;
        return r.v === undefined ? { x: r.x, y: r.y, w: r.w, h: r.h } : r.v;
    }

    floatRect(paneId: string): Rect | null {
        const r = this.pxRect(paneId);
        if (!r) return null;
        const w = Math.max(240, r.w * 0.8);
        const h = Math.max(160, r.h * 0.8);
        return { x: r.x + (r.w - w) / 2, y: r.y + (r.h - h) / 2, w, h };
    }

    newWindowRect(paneId?: string | null): Rect {
        return (paneId ? this.floatRect(paneId) : null) ?? FALLBACK_FLOAT;
    }

    after(ms: number, fn: () => void): () => void {
        return this.ctx.after(ms, () => fn());
    }

    ensureExpanded(paneId: string): () => void {
        this.holds.set(paneId, (this.holds.get(paneId) ?? 0) + 1);
        this.holdsVersion++;
        this.bump();
        let released = false;
        return () => {
            if (released) return;
            released = true;
            const n = (this.holds.get(paneId) ?? 1) - 1;
            if (n > 0) this.holds.set(paneId, n);
            else this.holds.delete(paneId);
            this.holdsVersion++;
            this.bump();
        };
    }

    /** Take in the geometry an event brought. */
    private measured(e: { rects?: Record<string, MRect> }): void {
        if (e.rects) this.rects = e.rects;
    }

    // ── What actions and keys ask of the view ───────────────────────────────

    floatTab(node: PaneNode, t: Tab): void {
        const result = this.ws.tryDrop({ kind: "tab", tabId: t.id }, { kind: "float", paneId: node.id });
        if (result) this.ws.commitDrop(result, undefined, this.newWindowRect(node.id));
    }

    floatPane(paneId: string): boolean {
        const r = this.floatRect(paneId);
        return !!r && this.ws.float(paneId, r);
    }

    groupAndName(selection?: Selection | { tab: string }): void {
        const name = randomName();
        if (!(selection && "tab" in selection ? this.ws.groupTab(name, selection.tab) : this.ws.group(name, selection))) return;
        const holder = this.ws.node(this.ws.selection.id);
        if (holder?.type !== "pane") return;
        this.editTabTitle(holder.tabs[holder.active].id, () => this.ws.discardLastStep());
    }

    editPaneName(paneId: string): void {
        const p = this.ws.node(paneId);
        if (p?.type !== "pane") return;
        this.editing?.release();
        this.editing = { kind: "pane", id: paneId, value: p.name ?? "", release: this.ensureExpanded(paneId), token: ++this.tokens };
        this.bump();
    }

    /** Whether a tab takes a name: only the workspace's own group tabs (a cell's tab shows what
     *  its producer says, over any name given here). */
    canRenameTab(tabId: string): boolean {
        const t = this.ws.findTab(tabId)?.pane.tabs.find((x) => x.id === tabId);
        return !!t?.group && !this.ids.has(tabId);
    }

    editTabTitle(tabId: string, onCancel?: () => void): void {
        const ft = this.ws.findTab(tabId);
        if (!ft || !this.canRenameTab(tabId)) return;
        this.editing?.release();
        const t = ft.pane.tabs[ft.index];
        const value = this.info[tabId] ? plainText(this.info[tabId].label) || t.title : t.title;
        // (All of it selected: typing replaces it, Enter keeps it.)
        this.editing = { kind: "tab", id: tabId, value, sel: value.length, onCancel, release: this.ensureExpanded(ft.pane.id), token: ++this.tokens };
        this.bump();
    }

    private finishEdit(commit: boolean): void {
        const ed = this.editing;
        if (!ed) return;
        this.editing = null;
        const value = ed.value.trim();
        if (ed.kind === "pane") {
            if (commit && (!value || this.ws.canNamePane(ed.id, value))) this.ws.namePane(ed.id, value || null);
        } else if (ed.onCancel && (!commit || !value)) ed.onCancel();
        else if (commit && value) this.ws.renameTab(ed.id, value);
        ed.release();
        this.bump();
    }

    /** Leaving navigation mode: the selected cell takes the keyboard focus. */
    commitFocus(): void {
        const n = this.ws.selection.range ? null : this.ws.node(this.ws.selection.id);
        if (n?.type !== "pane" || !n.tabs.length) return;
        const shown = n.tabs[shownIndex(n)];
        if (shown && !shown.group) {
            this.focus = { tab: shown.id, n: ++this.tokens };
            this.bump();
        }
    }

    /** The tab shown where the selection is (the innermost pane on its path), if any. */
    private shownAtSelection(): Tab | null {
        const s = this.ws.selection;
        const tree = s.range ? null : this.ws.treeOf(s.id);
        const panes = ((tree && pathTo(tree, s.id)) ?? []).filter((n): n is PaneNode => n.type === "pane" && n.tabs.length > 0);
        const leaf = panes[panes.length - 1];
        return leaf ? (leaf.tabs[shownIndex(leaf)] ?? null) : null;
    }

    /** The tab `followShown` saw last. */
    private shownSeen: string | null = null;
    /** Whether the node is being taken in (`sync`): changes then aren't the user's. */
    private syncing = false;
    /** Whether the selection follows the focus (`focusMoved`): it's where it's going already. */
    private focusing = false;

    /**
     * The focus follows what's shown: whatever the user does that brings another tab to the
     * front where the selection is (a click, Mod+Left/Right, Ctrl+Tab, a drop), its cell takes
     * the focus (a prompt's tab: its prompt). Not for what comes from the node (`syncing`: a
     * restored arrangement, cells coming, which have their own rules for the focus); not while
     * navigating (the mode puts the focus where it ends); and where the focus already is in it
     * (the user clicked into it), it stays put (focus tokens leave a focus already inside alone).
     */
    private followShown(): void {
        const tab = this.shownAtSelection();
        const before = this.shownSeen;
        this.shownSeen = tab?.id ?? null;
        if (!tab || tab.id === before || before === null) return;
        // (A focus token armed for another tab: dropped, so that it can't fire later, when that
        // tab's element is drawn anew (a token is applied as its element is created).)
        if (this.focus && this.focus.tab !== tab.id) this.focus = null;
        if (this.syncing || this.focusing || this.navMode !== "off") return;
        if (!tab.group) {
            this.focus = { tab: tab.id, n: ++this.tokens };
        } else if (holdsPrompt(tab.group)) {
            this.promptFocus++;
        }
    }

    /**
     * Out of navigation, the pane whose shown tab is a prompt's isn't the selection: its prompt
     * is. The prompt has the keyboard then (`promptSelected`), so what acts on the selection must
     * act on it: Mod+W closes the cell above it, not the prompt's own tab. (A click on the
     * prompt's tab, a close handing the focus to its pane, select the pane; with the keyboard
     * already in the prompt, no focus event comes to put the selection back.) In navigation, the
     * pane is selectable: `w` there closes the prompt's tab, as asked.
     */
    private selectHeldPrompt(): void {
        if (this.navMode !== "off") return;
        const sel = this.ws.selection;
        const n = sel.range ? null : this.ws.node(sel.id);
        if (n?.type !== "pane") return;
        const col = activeGroup(n)?.children[0];
        const prompt = col?.type === "prompt-column" ? (col as SplitNode).children.at(-1) : undefined;
        if (prompt?.type === "prompt") this.ws.select({ id: prompt.id });
    }

    setNavMode(mode: "off" | "held"): void {
        if (mode === this.navMode) return;
        this.navMode = mode;
        if (mode === "off") {
            this.ws.clearMultiSelection();
            this.ws.clearMarks();
            this.commitFocus();
            this.selectHeldPrompt();
        }
        this.bump();
    }

    run(action: string | ActionRef): void {
        let ref: ActionRef;
        try {
            ref = typeof action === "string" ? carreauActions.resolve(action) : carreauActions.resolve(action.id, action.args);
        } catch {
            return;
        }
        carreauActions.run({ ws: this.ws, view: this as never }, ref);
    }

    /** The prompt typed in last (or the one where the focus is, or any), selected: it takes the
     *  keyboard. */
    focusPrompt(): void {
        const prompts: string[] = [];
        for (const tree of this.ws.trees()) for (const { node } of walk(tree)) if (node.type === "prompt") prompts.push(node.id);
        const sel = this.ws.selection.id;
        const here = prompts.find((p) => p === sel || this.promptSelected(p));
        let id = here ?? (this.lastPrompt && prompts.includes(this.lastPrompt) ? this.lastPrompt : prompts[0]);
        if (!id) return;
        this.setNavMode("off");
        this.promptFocus++;
        const idx = this.ws.index();
        const col = idx.parent(id);
        const at = col && idx.holderTab(col.id);
        if (at && at.pane.active !== at.index) {
            // (Its pane shows another prompt's tab (merged prompt tabs): that one, as it is. Else
            // its tab in front: a new tab beside it, say.)
            const shown = activeGroup(at.pane)?.children[0];
            const other = shown?.type === "prompt-column" ? (shown as SplitNode).children.at(-1) : undefined;
            if (other?.type === "prompt") id = other.id;
            else this.ws.activateTab(at.pane.id, at.index);
        }
        this.ws.select({ id });
        this.bump();
    }

    /** Tell the producer of a cell (`tab`, else the focused one's: from a prompt, the cell above
     *  it) to do something with it: `{carreau: what, cells: [id]}`. */
    tellProducer(what: string, tab?: string): void {
        let id = tab;
        if (id === undefined) {
            const op = this.ws.operand();
            const n = op ? this.ws.node(op.id) : null;
            id = n?.type === "pane" ? n.tabs[n.active]?.id : undefined;
        }
        if (id && this.ids.has(id)) this.ctx.commit({ message: { carreau: what, cells: [id] } });
    }

    toggleLimit(tab: string): void {
        this.lifted = { ...this.lifted, [tab]: !this.lifted[tab] };
        if (!this.lifted[tab]) delete this.lifted[tab];
        this.flush();
        this.bump();
    }

    isLifted(tab: string): boolean {
        return !!this.lifted[tab];
    }

    // ── Drawing ─────────────────────────────────────────────────────────────

    /** What a tab shows: its producer's info over the layout's own (a group's, a renamed one's). */
    infoOf(t: Tab): TabInfo & { title: string } {
        // (A group tab that is a cell's, a prompt's: the cell's info.)
        const i = t.group && !this.ids.has(t.id) ? undefined : this.info[t.id];
        const label = i?.label ?? t.title;
        return { ...i, label, title: plainText(label) || t.title || t.id, accent: i?.accent ?? t.accent, status: i?.status ?? t.status };
    }

    private accentOf(t: Tab): string {
        // (An accent as buche's styles say colors, "H173", or a CSS color.)
        const accent = this.infoOf(t).accent;
        return cellAccent({ id: t.id, ...(accent ? { accent: resolveColor(accent) } : {}) });
    }

    render(node: any, ctx: any): unknown {
        this.ctx = ctx;
        this.node = node;
        // (What comes from the node (a layout from elsewhere, an arrangement restored, cells
        // coming, closes done): not the user's doing, so the focus doesn't follow it (see
        // `followShown`).)
        this.syncing = true;
        try {
            this.sync(node, ctx);
        } finally {
            this.syncing = false;
        }
        const h: H = ctx.h;
        const deco = this.decorations();
        this.decorationsCache = deco;
        const height = ctx.params.height ?? node.height ?? 480;
        const ws = this.ws;
        const dragging = !!this.dnd.state;
        return h(
            "div",
            {
                class: cx("carreau", this.navMode !== "off" && "nav-mode", dragging && "is-dragging", ws.maximized && "is-maximized", this.gesture && "is-resizing"),
                style: { height: typeof height === "number" ? `${height}px` : String(height) },
                "data-measure": "root",
                keys: { chords: this.keys.chords(), hold: this.keys.holds(), all: this.keys.capturing() },
                // (Bars unfolded or folded back during a drag move tabs: the drag needs their new places.)
                remeasure: this.holdsVersion,
                onKey: ctx.on((e: any) => {
                    this.measured(e);
                    this.keys.key(e);
                }, { rects: true }),
                // (Where the focus goes: into the pop, or out of it, which closes it.)
                onFocusIn: ctx.on((e: any) => this.focusMoved(typeof e.at === "string" && e.at.startsWith("node:") ? e.at.slice(5) : null)),
                // (Geometry asked for: a pop to place.)
                ...(this.measureToken ? { measure: this.measureToken } : {}),
                onMeasure: ctx.on((e: any) => {
                    this.measured(e);
                    this.placePop();
                }, { rects: true }),
            },
            h("div", { class: "carreau-root", key: "root" }, this.nodeV(h, ws.root, rootCtx(), deco)),
            this.selectionV(h),
            h("div", { class: "carreau-floats", key: "floats" }, ws.floating.map((w) => this.floatV(h, w, deco))),
            h("svg", { class: "carreau-overlay", key: "overlay" }, this.dnd.shapes.map((s, i) => shape(h, s, i))),
            this.gesture?.kind === "move" && this.gesture.ring
                ? h("div", { class: "carreau-hold", key: "hold", style: { left: `${this.gesture.ring[0]}px`, top: `${this.gesture.ring[1]}px` } },
                      h("svg", { viewBox: "0 0 40 40" }, h("circle", { cx: 20, cy: 20, r: 16 })))
                : null,
            h("div", { class: "carreau-restore", key: "restore", title: "Unmaximize", onClick: () => ws.restore() }),
            this.menu ? this.menuV(h) : null,
        );
    }

    /**
     * The selection's box, for what isn't a cell (a split, a range of children: a cell shows its
     * own focus), over its visible parts: from the geometry the last event brought (keys, menus
     * and drags bring it; a selection changing doesn't move anything).
     */
    private selectionV(h: H): unknown {
        const ws = this.ws;
        const sel = ws.selection;
        const selNode = ws.node(sel.id);
        if (!selNode || (!sel.range && isCell(selNode))) return null;
        const rs = ws.selectedNodes().map((n) => this.visRect(n.id));
        const r = rs.some((x) => !x) ? null : union(rs as Rect[]);
        if (!r) return null;
        return h("div", {
            key: "selection",
            class: cx("carreau-selection", !find(ws.root, sel.id) && "in-float"),
            "data-kind": sel.range ? "range" : selNode.type,
            style: { display: "block", left: `${r.x}px`, top: `${r.y}px`, width: `${r.w}px`, height: `${r.h}px` },
        });
    }

    /** Selection & maximization, as classes (computed here, not by looking at the DOM). */
    private decorations() {
        const ws = this.ws;
        const maxHidden = new Set<string>();
        const maxPath = new Set<string>();
        const maxThrough = new Set<string>();
        const max = ws.maximized;
        if (max) {
            const path = pathTo(ws.root, max.id) ?? [];
            const keep = new Set(path.map((n) => n.id));
            const target = path[path.length - 1];
            if (target && isSplit(target) && max.range) target.children.forEach((c, i) => (i < max.range![0] || i > max.range![1]) && maxHidden.add(c.id));
            for (const n of path.slice(0, -1)) {
                if (n.type === "pane") maxThrough.add(n.id);
                else if (isSplit(n)) {
                    maxThrough.add(n.id);
                    for (const c of n.children) if (!keep.has(c.id)) maxHidden.add(c.id);
                }
            }
            for (const n of path) maxPath.add(n.id);
        }
        const selected = new Set(ws.selectedNodes().map((n) => n.id));
        const sel = ws.selection;
        const tree = ws.treeOf(sel.id);
        const focusPath = new Set(((tree && pathTo(tree, sel.id)?.slice(0, -1)) ?? []).filter((n) => n.type === "pane").map((n) => n.id));
        const secondary = new Set<string>();
        const op = ws.operand();
        if (op && (op.id !== sel.id || op.range?.join() !== sel.range?.join())) for (const n of ws.selectedNodes(op)) secondary.add(n.id);
        const marks = new Map<string, number>();
        ws.validMarks().forEach((id, i) => marks.set(id, i + 1));
        return { maxHidden, maxPath, maxThrough, selected, focusPath, secondary, marks };
    }

    private classesOf(id: string, deco: ReturnType<CarreauView["decorations"]>): string {
        return cx(
            deco.maxHidden.has(id) && "max-hidden",
            deco.maxPath.has(id) && "max-path",
            deco.maxThrough.has(id) && "max-through",
            deco.selected.has(id) && "selected",
            deco.focusPath.has(id) && "focus-path",
            deco.secondary.has(id) && "secondary",
        );
    }

    private nodeV(h: H, node: LayoutNode, c: KindCtx, deco: ReturnType<CarreauView["decorations"]>, cell?: { node: PaneNode | SplitNode; axis: "row" | "column" }, flex?: string): unknown {
        let sized = false;
        if (c.cellOf && (node.type === "pane" || isSplit(node))) {
            cell = { node: node as PaneNode | SplitNode, axis: c.cellOf };
            sized = c.cellOf === "column" && !!node.size;
        }
        const g = this.gesture;
        const resizing = g?.kind === "cell" && g.node === node.id;
        // (One of the two children around a splitter being dragged: sized live from the offset.)
        const split = g?.kind === "splitter" && (g.a === node.id || g.b === node.id) ? g : null;
        const base = {
            key: node.id,
            "data-id": node.id,
            "data-measure": `n:${node.id}`,
            classes: cx(
                c.sizedAlong === "row" && "carreau-natural-row",
                c.sizedAlong === "column" && "carreau-natural-column",
                isCell(node) && "carreau-cell",
                sized && "carreau-cell-sized",
                resizing && "carreau-cell-resizing",
                split && (split.a === node.id ? "carreau-split-a" : "carreau-split-b"),
                this.classesOf(node.id, deco),
            ),
            style: {
                flex: flex ?? (c.sizedAlong ? "none" : `${node.weight} 1 0`),
                ...(sized ? { height: `${node.size}px` } : {}),
                ...(resizing ? { "--h0": `${(g as { h0: number }).h0}px`, "--sign": String((g as { sign: number }).sign) } : {}),
                ...(split ? { "--pa": `${split.pa}px`, "--pb": `${split.pb}px` } : {}),
            } as Record<string, string>,
        };
        if (node.type === "pane") return this.paneV(h, node, c, base, deco, cell);
        if (isSplit(node)) return this.splitV(h, node, c, base, deco, cell);
        if (node.type === "prompt") return this.promptV(h, node, base);
        const other = node as LayoutNode;
        return h("div", { key: other.id }, `no renderer for ${other.type}`);
    }

    /** A prompt: the cell of the tab holding its column (merged: of the member typing). */
    private promptV(h: H, node: LayoutNode, base: Base): unknown {
        const ctx = this.ctx;
        const speaker = speakerOf(this.ws, node.id);
        const id = speaker?.id;
        return h(
            "div",
            {
                key: base.key,
                "data-id": base["data-id"],
                "data-measure": base["data-measure"],
                "data-at": `node:${node.id}`,
                class: cx(base.classes, "carreau-prompt", this.promptSelected(node.id) && "carreau-prompt-selected"),
                style: base.style,
                onPointerDown: () => this.ws.selection.id !== node.id && this.ws.select({ id: node.id }),
                // (Selected, the prompt takes the keyboard: what it holds, its field.)
                // (Again on Mod+P, whatever had the keyboard meanwhile: a new token.)
                // (And when who types in it changes: merged, switching members, by key or click.)
                focus: this.promptSelected(node.id) && this.navMode === "off" ? `selected:${this.promptFocus}:${id ?? ""}` : null,
            },
            id && this.ids.has(id) ? ctx.render("cells", id) : h("div", { class: "carreau-empty" }, "(no prompt)"),
        );
    }

    /** The prompt selected last (where Mod+P goes back to), and how many times one was asked for. */
    private lastPrompt: string | null = null;
    private promptFocus = 0;

    /** Whether a prompt is selected: itself, or the pane showing its column. */
    private promptSelected(id: string): boolean {
        const sel = this.ws.selection.id;
        if (sel === id) {
            this.lastPrompt = id;
            return true;
        }
        const idx = this.ws.index();
        const col = idx.parent(id);
        const holder = col && idx.holder(col.id);
        return !!holder && holder.id === sel && activeGroup(holder)?.children[0] === col;
    }

    private splitV(h: H, node: SplitNode, c: KindCtx, base: Base, deco: ReturnType<CarreauView["decorations"]>, cell?: { node: PaneNode | SplitNode; axis: "row" | "column" }): unknown {
        const k = kind(node);
        // (Something inside maximized: the split only passes it through, its other children
        // hidden. It lays it out as the root would: a stream's cell, maximized, is a pane like
        // any other (no cell chrome, its whole height), not a cell sized by its content. Same
        // elements, other classes: what it shows isn't remounted.)
        const through = deco.maxThrough.has(node.id);
        if (through) cell = undefined;
        const childCtx = through ? rootCtx(c.floating) : k.childContext(node, c);
        const fixed = k.lastFixed ? node.children[node.children.length - 1] : undefined;
        const kids = fixed ? node.children.slice(0, -1) : node.children;
        const framed = !!(k.scroll || fixed);
        const axis = k.axis === "row" ? "carreau-row" : k.axis === "column" ? "carreau-column" : "";
        const scroll = k.scroll && !through;
        const scrollCls = cx(scroll && "carreau-scroll", scroll && k.axis === "row" && "carreau-scroll-row", scroll && k.axis === "column" && "carreau-scroll-column", scroll && isSticky(node) && "carreau-reverse");
        // (A splitter of this split being dragged: the two children around it are sized from the
        // offset, and the others share what's left. Their weights are flex-grow factors: summing
        // to less than 1, they'd only take that fraction of it and leave the rest blank. Same
        // ratios, rescaled to sum to 1.)
        const g = this.gesture;
        const dragging = g?.kind === "splitter" && g.parent === node.id && !childCtx.sizedAlong ? g : null;
        const rest = dragging ? kids.reduce((s, ch) => (ch.id === dragging.a || ch.id === dragging.b ? s : s + ch.weight), 0) : 0;
        const flexOf = (ch: LayoutNode) => (dragging && rest > 0 && ch.id !== dragging.a && ch.id !== dragging.b ? `${ch.weight / rest} 1 0` : undefined);
        const children = kids.flatMap((ch, i) => [
            ...(i === 0 ? [] : [childCtx.sizedAlong ? h("div", { key: `gap:${ch.id}`, class: "carreau-gap" }) : this.splitterV(h, node, ch, deco)]),
            this.nodeV(h, ch, childCtx, deco, cell, flexOf(ch)),
        ]);
        const cls = cx(base.classes, "carreau-split", axis, framed && "carreau-framed", !framed && scrollCls);
        const attrs = { key: base.key, "data-id": base["data-id"], "data-measure": base["data-measure"], class: cls, style: base.style };
        if (!framed) return h("div", attrs, children);
        return h(
            "div",
            attrs,
            h("div", {
                key: "inner",
                class: cx("carreau-split carreau-frame-inner", axis, scrollCls),
                "data-measure": `s:${node.id}`,
                "data-measure-clip": "",
                "data-keep": `scroll:${node.id}`,
                // (A sticky scroll split stays at its end while it's there: a terminal, a chat.)
                stick: k.scroll && isSticky(node) ? (k.axis === "row" ? "right" : "bottom") : null,
            }, children),
            fixed ? this.nodeV(h, fixed, childCtx, deco) : null,
        );
    }

    /** The splitter before a child: dragging it resizes the children on both sides at once (CSS,
     *  from the drag's offset set on their split: `carreau-split-a` / `-b`); their weights are
     *  committed on release. */
    private splitterV(h: H, parent: SplitNode, child: LayoutNode, deco: ReturnType<CarreauView["decorations"]>): unknown {
        const i = parent.children.indexOf(child);
        const [a, b] = [parent.children[i - 1], parent.children[i]];
        const hidden = !!this.ws.maximized && (deco.maxHidden.has(a.id) || deco.maxHidden.has(b.id));
        const horiz = kind(parent).axis === "row";
        const ctx = this.ctx;
        return h("div", {
            key: `splitter:${child.id}`,
            class: cx("carreau-splitter", hidden && "max-hidden"),
            drag: { threshold: 1, live: `n:${parent.id}` },
            onDragStart: ctx.on((e: any) => {
                this.measured(e);
                const ra = this.pxRect(a.id);
                const rb = this.pxRect(b.id);
                if (!ra || !rb) return;
                // (What of each size doesn't flex (borders): the weights share out the rest.)
                const edge = (id: string) => this.rects[`n:${id}`]?.edge?.[horiz ? "w" : "h"] ?? 0;
                this.gesture = { kind: "splitter", parent: parent.id, a: a.id, b: b.id, pa: horiz ? ra.w : ra.h, pb: horiz ? rb.w : rb.h, ea: edge(a.id), eb: edge(b.id), horiz, i };
                this.bump();
            }),
            onDragEnd: ctx.on((e: any) => {
                const g = this.gesture;
                this.gesture = null;
                if (g?.kind !== "splitter" || e.cancelled) return this.bump();
                const na = clamp(g.pa + (g.horiz ? e.dx : e.dy), 30, g.pa + g.pb - 30);
                const token = this.ws.beginResize(`${g.parent}:${g.i}`);
                const A = this.ws.node(g.a)!;
                const B = this.ws.node(g.b)!;
                const wTot = A.weight + B.weight;
                // (The weights share out what flexes: the sizes less their borders, so that the
                // children come out as they were dragged to, to the pixel.)
                const flex = g.pa + g.pb - g.ea - g.eb;
                A.weight = flex > 0 ? (wTot * Math.max(0, na - g.ea)) / flex : (wTot * na) / (g.pa + g.pb);
                B.weight = wTot - A.weight;
                this.ws.emit();
                this.ws.endResize(token);
            }),
            // (Double-click: all the split's children share its space equally (the weights keep
            // their total).)
            onDblClick: () => {
                const split = this.ws.node(parent.id) as SplitNode | undefined;
                if (!split) return;
                const each = split.children.reduce((s, c) => s + c.weight, 0) / split.children.length;
                if (split.children.every((c) => c.weight === each)) return;
                const token = this.ws.beginResize(`equalize:${parent.id}`);
                for (const c of (this.ws.node(parent.id) as SplitNode).children) c.weight = each;
                this.ws.emit();
                this.ws.endResize(token);
            },
        });
    }

    private paneV(h: H, node: PaneNode, c: KindCtx, base: Base, deco: ReturnType<CarreauView["decorations"]>, cell?: { node: PaneNode | SplitNode; axis: "row" | "column" }): unknown {
        const ctx = this.ctx;
        const pin = this.holds.has(node.id) ? false : node.fold;
        const display = paneDisplay(node, c, pin);
        const mode = display.bar;
        const activeTab = node.tabs[node.active];
        const status = cell && activeTab ? this.infoOf(activeTab).status : undefined;
        const chrome = this.paneChrome(h, node, mode, !!cell);
        const dragging = this.dnd.state?.subject;
        const isSource = (dragging?.kind === "pane" && dragging.paneId === node.id);
        const cls = cx(base.classes, "carreau-pane", chrome.length > 0 && "has-chrome", cell && "carreau-scrollcell", cell && `carreau-scrollcell-${cell.axis}`, isSource && "carreau-drag-source");
        return h(
            "div",
            {
                key: base.key,
                "data-id": node.id,
                "data-at": `node:${node.id}`,
                "data-measure": base["data-measure"],
                "data-status": status || null,
                class: cls,
                style: { ...base.style, "--focus-accent": activeTab ? this.accentOf(activeTab) : "" },
                onPointerDown: ctx.on(() => {
                    if (this.ws.selection.id !== node.id) this.ws.select({ id: node.id });
                }, { stop: true }),
                onContextMenu: ctx.on((e: any) => {
                    this.measured(e);
                    this.openMenu(PANE_MENU, { node: node.id }, e.px, e.py);
                }, { prevent: true, stop: true, rects: true }),
                // (In navigation mode, a press anywhere in a pane drags it.)
                ...(this.navMode !== "off" ? this.dragProps({ kind: "pane", paneId: node.id }, activeTab ? this.infoOf(activeTab).title : (node.name ?? "pane")) : {}),
            },
            cell ? this.gutterV(h, cell) : null,
            chrome,
            this.tabBarV(h, node, c, mode),
            this.bodyV(h, node, c, display.cell, mode, activeTab, deco),
        );
    }

    /** Props that make an element drag a subject (a tab, a pane, a complex) to a drop. */
    private dragProps(subject: Parameters<DragDrop["start"]>[0], label: string): Record<string, unknown> {
        const ctx = this.ctx;
        const pointer = (e: any): Pointer => ({ px: e.px, py: e.py, over: e.over ?? [] });
        return {
            drag: { label },
            onDragStart: ctx.on((e: any) => {
                this.measured(e);
                this.dnd.start(subject);
                this.dnd.move(pointer(e));
            }),
            onDragMove: ctx.on((e: any) => {
                if (!this.dnd.state) return;
                if (e.rects) {
                    this.measured(e);
                    this.dnd.refresh();
                }
                this.dnd.move(pointer(e));
            }),
            onDragEnd: ctx.on((e: any) => {
                if (!this.dnd.state) return;
                if (!e.cancelled) this.dnd.move(pointer(e));
                const subject = this.dnd.state.subject;
                this.dnd.end(!e.cancelled);
                // (A prompt's tab dropped (merged with another, say): into its prompt, typing.)
                const f = !e.cancelled && subject.kind === "tab" && this.columnOf(subject.tabId) ? this.ws.findTab(subject.tabId) : null;
                if (f) {
                    this.ws.activateTab(f.pane.id, f.index);
                    this.promptFocus++;
                    this.bump();
                }
            }),
        };
    }

    private bodyV(h: H, node: PaneNode, c: KindCtx, showLong: boolean, mode: BarMode, activeTab: Tab | undefined, deco: ReturnType<CarreauView["decorations"]>): unknown {
        const ctx = this.ctx;
        const kids: unknown[] = [];
        const info = activeTab ? this.infoOf(activeTab) : undefined;
        if (activeTab && ((showLong && info?.long) || mode === "none")) {
            const text = showLong ? info?.long : undefined;
            const mark = deco.marks.get(activeTab.id);
            kids.push(h(
                "div",
                {
                    key: "long",
                    class: cx("carreau-long", !text && "empty"),
                    title: "Drag to move this pane",
                    "data-mark": mode === "none" && mark ? String(mark) : null,
                    style: { "--cell-accent": this.accentOf(activeTab) },
                    ...this.dragProps({ kind: "pane", paneId: node.id }, info!.title),
                    onContextMenu: ctx.on((e: any) => {
                        this.measured(e);
                        this.openMenu(TAB_MENU_PLUS, { node: node.id, tab: activeTab.id }, e.px, e.py);
                    }, { prevent: true, stop: true, rects: true }),
                },
                // (Where it was typed, in small type, above: a command's context.)
                text && info?.context
                    ? [h("div", { key: "ctx", class: "carreau-long-context" }, styled(h, info.context)), h("div", { key: "cmd", class: "carreau-long-command" }, styled(h, text))]
                    : text
                      ? styled(h, text)
                      : null,
            ));
        }
        const childCtx = kind(node).childContext(node, c);
        const shown = shownIndex(node);
        node.tabs.forEach((t, i) => {
            const inner = t.group?.children[0];
            if (!inner) return;
            const innerCtx = kind(t.group!).childContext(t.group!, childCtx);
            kids.push(h("div", { key: `group:${t.id}`, hidden: i !== shown, class: cx("carreau-group", c.natural.row && "natural-row", c.natural.column && "natural-column") }, this.nodeV(h, inner, innerCtx, deco)));
        });
        if (!node.tabs.length) {
            // (A new tab's group, empty: what goes in it, to pick (a tab dropped in takes its place).)
            const slot = this.slotTabOf(node.id);
            kids.push(slot ? h("div", { key: "slot", class: "carreau-slot-wrap" }, this.slotV(h, slot)) : h("div", { key: "hint", class: "carreau-empty" }, "Empty: drop tabs here, or send them here"));
        }
        // Each content tab's cell: drawn on its own (a boundary), under its size limit.
        const limit = ctx.params.cellLimit ?? this.node.cellLimit ?? DEFAULT_CELL_LIMIT;
        node.tabs.forEach((t, i) => {
            if (t.group) return;
            const focus = this.focus?.tab === t.id ? this.focus.n : null;
            kids.push(h(
                "div",
                { key: `content:${t.id}`, class: "carreau-content", hidden: i !== shown, "data-tab": t.id, style: { "--accent": this.accentOf(t) }, focus },
                this.ids.has(t.id)
                    ? ctx.render("cells", t.id, this.lifted[t.id] ? {} : { limit })
                    : h("div", { class: "carreau-empty" }, "(gone)"),
            ));
        });
        const holder = !!activeGroup(node);
        return h("div", { key: "body", class: cx("carreau-body", holder && "shows-group"), ...(holder ? { "data-measure": `g:${node.id}` } : {}) }, kids);
    }

    private gutterV(h: H, cell: { node: PaneNode | SplitNode; axis: "row" | "column" }): unknown {
        const ctx = this.ctx;
        const resizes = cell.axis === "column";
        const id = cell.node.id;
        return h(
            "div",
            {
                key: "gutter",
                class: cx("carreau-gutter", resizes && "resizes"),
                title: resizes ? "Drag to resize; double-click: natural height" : null,
                ...(resizes
                    ? {
                          drag: { live: `n:${id}`, threshold: 1, anchor: "y" },
                          onDragStart: ctx.on((e: any) => {
                              this.measured(e);
                              const r = this.pxRect(id);
                              if (!r) return;
                              // (Which half: the page says, from what's visible of the cell (its
                              // top may be scrolled away); grabbed by the top, its bottom stays put.)
                              const top = e.half ? e.half === "top" : e.py - e.dy < r.y + r.h / 2;
                              this.gesture = { kind: "cell", node: id, h0: this.ws.node(id)?.size ?? r.h, sign: top ? -1 : 1 };
                              this.bump();
                          }),
                          onDragEnd: ctx.on((e: any) => {
                              const g = this.gesture;
                              this.gesture = null;
                              if (g?.kind !== "cell" || e.cancelled) return this.bump();
                              const size = Math.max(MIN_CELL, Math.round(g.h0 + e.dy * g.sign));
                              const token = this.ws.beginResize(`cell:${id}`);
                              (this.ws.node(id) as PaneNode | SplitNode).size = size;
                              this.ws.emit();
                              this.ws.endResize(token);
                          }),
                          onDblClick: () => {
                              if (this.ws.node(id)?.size === undefined) return;
                              const token = this.ws.beginResize(`cell-reset:${id}`);
                              delete (this.ws.node(id) as PaneNode | SplitNode).size;
                              this.ws.emit();
                              this.ws.endResize(token);
                          },
                      }
                    : {}),
            },
            h("div", { class: "carreau-gutter-status" }),
        );
    }

    private paneChrome(h: H, node: PaneNode, mode: BarMode, cell: boolean): unknown[] {
        const kids: unknown[] = [];
        const bare = mode !== "full";
        const corner = cell || (bare && !activeGroup(node));
        // (The corner's close, with the tab bar collapsed: the tab in front, as its ✕ would (again, on
        // a tab already closing: at once: see `Workspace.closeTab`); the pane only when it holds none.)
        const front = node.tabs[node.active];
        if (corner && (front ? this.ws.canCloseTab(front.id) || this.ws.isClosing(front.id) : this.ws.canClosePane(node.id))) {
            kids.push(this.iconButton(h, "cell-close", "carreau-cell-close", front ? "Close tab" : "Close", () => {
                if (!front) void this.ws.closePane(node.id);
                else void this.ws.closeTab(front.id);
            }));
        }
        if (mode !== "full") {
            const ctx = this.ctx;
            const active = node.tabs[node.active];
            kids.push(h("div", {
                key: "wedge",
                class: "carreau-wedge",
                title: "Click to expand the tab bar, drag to move this pane",
                "data-measure": `w:${node.id}`,
                ...this.dragProps({ kind: "pane", paneId: node.id }, active ? this.infoOf(active).title : "pane"),
                onClick: ctx.on(() => this.ws.foldPane(node.id, false), { stop: true }),
            }));
        }
        return kids;
    }

    private iconButton(h: H, key: string, cls: string, title: string, run: () => void): unknown {
        const ctx = this.ctx;
        return h("span", { key, class: cls, title, onPointerDown: ctx.on(() => {}, { stop: true }), onClick: ctx.on(run, { stop: true }) });
    }

    private tabBarV(h: H, node: PaneNode, c: KindCtx, mode: BarMode): unknown {
        const ctx = this.ctx;
        const collapsed = mode !== "full";
        const ed = this.editing;
        const editingName = ed?.kind === "pane" && ed.id === node.id;
        const fold = !collapsed && h("div", { key: "fold", class: "carreau-tabbar-fold", title: "Collapse the tab bar", onPointerDown: ctx.on(() => {}, { stop: true }), onClick: ctx.on(() => this.ws.foldPane(node.id, true), { stop: true }) }, "▾");
        const name = editingName
            ? this.inputV(h, "carreau-pane-name-edit", 6, "Name")
            : node.name && !collapsed && h("span", {
                  key: "name",
                  class: "carreau-pane-name",
                  title: `${node.name} (double-click to rename)`,
                  ...this.dragProps({ kind: "pane", paneId: node.id }, node.name),
                  onDblClick: () => this.editPaneName(node.id),
              }, node.name);
        const tabs = node.tabs.flatMap((t, i) => [
            ...(i > 0 && t.link && t.link === node.tabs[i - 1].link ? [this.linkV(h, node, t, i)] : []),
            this.tabV(h, node, t, i, c),
        ]);
        const open = this.menu?.anchor === node.id;
        return h(
            "div",
            { key: "bar", class: cx("carreau-tabbar", collapsed && "collapsed"), hidden: mode === "none", "data-measure": `bar:${node.id}` },
            fold,
            name,
            h("div", { key: "tabs", class: "carreau-tabs-wrap" }, h("div", { class: "carreau-tabs", "data-measure": `tabs:${node.id}`, "data-keep": `tabs:${node.id}`, wheel: "horizontal" }, tabs)),
            !collapsed && h("div", { key: "space", class: "carreau-tabspace", title: "Drag to move this pane", ...this.dragProps({ kind: "pane", paneId: node.id }, node.tabs[node.active] ? this.infoOf(node.tabs[node.active]).title : (node.name ?? "pane")) }),
            !c.floating && !collapsed && h("div", {
                key: "more",
                class: cx("carreau-more", open && "open"),
                title: "Pane options",
                onPointerDown: ctx.on(() => {}, { stop: true }),
                onClick: ctx.on((e: any) => {
                    this.measured(e);
                    if (open) return this.closeMenu();
                    this.openMenu(PANE_MENU, { node: node.id }, e.px, e.py, node.id);
                }, { stop: true, rects: true }),
            }, "⋯"),
        );
    }

    private linkV(h: H, node: PaneNode, t: Tab, i: number): unknown {
        const svg = h("svg", { viewBox: "0 0 16 16", width: 12, height: 12, fill: "none", stroke: "currentColor", "stroke-width": 1.8, "stroke-linecap": "round" }, LINK_PATHS.map((d, k) => h("path", { d, key: k })));
        const members = complexAt(node, i).tabs;
        return h("span", { key: `link:${t.id}`, class: "carreau-tab-link", title: "Merged: drag to move them together", ...this.dragProps({ kind: "complex", link: t.link! }, members.map((m) => this.infoOf(m).title).join(" + ")) }, svg);
    }

    private tabV(h: H, node: PaneNode, t: Tab, i: number, c: KindCtx): unknown {
        const ctx = this.ctx;
        const info = this.infoOf(t);
        const ed = this.editing;
        const editing = ed?.kind === "tab" && ed.id === t.id;
        const dragging = this.dnd.state?.subject;
        const isSource = dragging?.kind === "tab" && dragging.tabId === t.id;
        const mark = this.decorationsCache?.marks.get(t.id);
        const cls = cx(
            "carreau-tab",
            i === node.active && "active",
            info.status && `status-${info.status}`,
            this.ws.isClosing(t.id) && "closing",
            isSource && "carreau-drag-source",
        );
        return h(
            "div",
            {
                key: `tab:${t.id}`,
                class: cls,
                "data-tab": t.id,
                "data-measure": `t:${t.id}`,
                "data-mark": mark ? String(mark) : null,
                title: info.title,
                style: { "--tab-accent": this.accentOf(t) },
                ...(editing ? {} : this.dragProps({ kind: "tab", tabId: t.id }, info.title)),
                onAuxClick: (e: any) => e.button === 1 && void this.ws.closeTab(t.id),
                onClick: () => {
                    this.ws.activateTab(node.id, i);
                    // (A prompt's tab: into its prompt, typing, even if its pane was selected already.)
                    if (t.group && holdsPrompt(t.group)) {
                        this.promptFocus++;
                        this.bump();
                    } else if (!t.group) {
                        // (A cell's tab: into the cell (a terminal, a frame: its own focus target),
                        // as navigating to it does.)
                        this.focus = { tab: t.id, n: ++this.tokens };
                        this.bump();
                    }
                },
                onContextMenu: ctx.on((e: any) => {
                    this.measured(e);
                    this.openMenu(TAB_MENU_PLUS, { node: node.id, tab: t.id }, e.px, e.py);
                }, { prevent: true, stop: true, rects: true }),
                onDblClick: () => {
                    if (c.floating) return;
                    this.ws.select({ id: node.id });
                    if (this.ws.maximized?.id === node.id && !this.ws.maximized.range) this.ws.restore();
                    else this.ws.maximize();
                },
            },
            info.icon ? h("span", { key: "icon", class: "carreau-tab-icon" }, icon(h, info.icon)) : t.group ? h("span", { key: "icon", class: "carreau-tab-icon" }, "▦") : null,
            editing ? this.inputV(h, "carreau-tab-edit", 4) : h("span", { key: "short", class: "carreau-tab-short" }, styled(h, info.label)),
            this.ws.isClosing(t.id)
                ? this.iconButton(h, "close", "carreau-tab-close", "Closing: close now", () => void this.ws.closeTab(t.id))
                : this.ws.canCloseTab(t.id) ? this.iconButton(h, "close", "carreau-tab-close", "Close tab", () => void this.ws.closeTab(t.id)) : null,
        );
    }

    private decorationsCache: ReturnType<CarreauView["decorations"]> | null = null;

    /** The field of what's being edited in place. */
    private inputV(h: H, cls: string, minSize: number, placeholder?: string): unknown {
        const ctx = this.ctx;
        const ed = this.editing!;
        return h("input", {
            key: "edit",
            class: cls,
            value: ed.value,
            placeholder: placeholder ?? "",
            spellcheck: false,
            size: Math.max(minSize, ed.value.length + 1),
            focus: ed.token,
            ...(ed.sel !== undefined ? { selectionStart: 0, selectionEnd: ed.sel } : {}),
            onInput: (e: any) => {
                ed.value = e.value ?? "";
            },
            onPointerDown: ctx.on(() => {}, { stop: true }),
            onClick: ctx.on(() => {}, { stop: true }),
            onKeyDown: ctx.on((e: any) => {
                if (e.key === "Enter") this.finishEdit(true);
                else if (e.key === "Escape") this.finishEdit(false);
            }, { prevent: ["Enter", "Escape"], stop: true }),
            onBlur: () => this.editing === ed && this.finishEdit(true),
        });
    }

    // ── Menus ───────────────────────────────────────────────────────────────

    private openMenu(spec: MenuSpec, mctx: { node?: string; tab?: string }, x: number, y: number, anchor?: string): void {
        this.menu = { spec, mctx, at: { x, y }, ...(anchor ? { anchor } : {}) };
        this.bump();
    }

    closeMenu(): void {
        if (!this.menu) return;
        this.menu = null;
        this.bump();
    }

    private menuV(h: H): unknown {
        const m = this.menu!;
        const ctx = this.ctx;
        const items = this.menuItems(h, m.spec, m.mctx, true);
        const { left, top } = this.menuBox(items.length);
        return [
            h("div", { key: "menu-backdrop", class: "carreau-menu-backdrop", onPointerDown: ctx.on(() => this.closeMenu(), { stop: true }), onContextMenu: ctx.on(() => this.closeMenu(), { prevent: true }) }),
            h("div", { key: "menu", class: "carreau-menu", style: { left: `${left}px`, top: `${top}px` } }, items),
        ];
    }

    /** Where the menu goes, kept inside the workspace: a guess at its size (`count` items), from
     *  where it opened. */
    private menuBox(count: number): { left: number; top: number; W: number; H: number } {
        const m = this.menu!;
        const root = this.rects.root;
        const W = root?.w ?? 1e9;
        const H = root?.h ?? 1e9;
        const estH = count * MENU_ITEM + 8;
        const left = Math.max(0, Math.min(m.at.x, W - MENU_W - 4));
        const top = m.anchor ? Math.max(0, m.at.y - estH - 4) : Math.max(0, Math.min(m.at.y, H - estH - 4));
        return { left, top, W, H };
    }

    private menuItems(h: H, spec: MenuSpec, mctx: { node?: string; tab?: string }, top: boolean): unknown[] {
        const items: unknown[] = [];
        spec.forEach((it, n) => {
            if ("action" in it) {
                const b = this.actionButton(h, it, mctx, false, n);
                if (b) items.push(b);
            } else if ("row" in it) {
                const buttons = it.row.map((a, j) => this.actionButton(h, a, mctx, true, j)).filter((b) => b !== null);
                if (buttons.length) items.push(h("div", { key: n, class: "carreau-menu-arrows" }, buttons));
            } else if ("submenu" in it) {
                const sub = this.menuItems(h, it.items, mctx, false);
                if (!sub.length) return;
                const open = top && this.menu?.sub === n;
                // (On the side where there's room: left of the menu, else right; growing up from
                // its row, else down. Guessed, as the menu's own place is.)
                let side: string | false = false;
                let down: string | false = false;
                if (open) {
                    const box = this.menuBox(spec.length);
                    const leftRoom = box.left;
                    const rightRoom = box.W - box.left - MENU_W;
                    if (leftRoom < MENU_W && (rightRoom >= MENU_W || rightRoom > leftRoom)) side = "to-right";
                    const rowBottom = box.top + 4 + (items.length + 1) * MENU_ITEM;
                    if (rowBottom - (sub.length * MENU_ITEM + 8) < 0) down = "to-bottom";
                }
                items.push(h(
                    "div",
                    {
                        key: n,
                        class: cx("carreau-menu-sub", open && "open", side, down),
                        onPointerEnter: () => {
                            if (this.menu && this.menu.sub !== n) {
                                this.menu.sub = n;
                                this.bump();
                            }
                        },
                    },
                    h("button", { class: "carreau-menu-subtitle" }, `${it.submenu}  ▸`),
                    h("div", { class: "carreau-submenu" }, sub),
                ));
            } else {
                const { action, arg, args } = it.namedPanes;
                const id = mctx.tab ?? mctx.node;
                const names = this.ws.trees().flatMap((t) => panes(t)).filter((p) => p.name && p.id !== id && !p.tabs.some((x) => x.id === id)).map((p) => p.name!).sort((a, b) => a.localeCompare(b));
                for (const name of names) {
                    const b = this.actionButton(h, { action, args: { ...args, [arg]: name }, label: name }, mctx, false, `${n}:${name}`);
                    if (b) items.push(b);
                }
                if (!names.length) items.push(h("div", { key: n, class: "carreau-menu-note" }, "No named panes"));
            }
        });
        return items;
    }

    private actionButton(h: H, item: MenuAction, mctx: { node?: string; tab?: string }, small: boolean, key: unknown): unknown {
        const reg = carreauActions as ActionRegistry<unknown>;
        const actx = { ws: this.ws, view: this, ...mctx };
        let ref: ActionRef;
        try {
            ref = reg.resolve(item.action, item.args);
        } catch {
            return null;
        }
        if (!reg.visible(actx, ref)) return null;
        const label = item.label ?? reg.label(actx, ref);
        const d = reg.description(ref);
        return h("button", {
            key: String(key),
            class: small ? "carreau-menu-arrow" : null,
            disabled: !reg.enabled(actx, ref),
            title: small ? reg.title(ref) : d !== label ? d : null,
            onClick: this.ctx.on(() => {
                this.menu = null;
                reg.run(actx, ref);
                this.bump();
            }, { stop: true }),
        }, label);
    }

    // ── Floating windows ────────────────────────────────────────────────────

    private floatV(h: H, win: FloatingWindow, deco: ReturnType<CarreauView["decorations"]>): unknown {
        const ctx = this.ctx;
        const id = win.root.id;
        const g = this.gesture;
        const moving = g?.kind === "move" && g.win === id;
        const resizing = g?.kind === "resize" && g.win === id ? g.dir : null;
        const r = win.rect;
        const style: Record<string, string> = { "--x": `${r.x}px`, "--y": `${r.y}px`, "--w": `${r.w}px`, "--h": `${r.h}px` };
        return h(
            "div",
            {
                key: id,
                class: cx("carreau-float", win.bare && "carreau-float-bare", win.fit && "carreau-float-fit", this.pop?.paneId === id && !this.pop.placed && "carreau-unplaced", moving && "moving", moving && (g as { docking: boolean }).docking && "docking", resizing && `resizing resize-${resizing}`),
                "data-measure": `f:${id}`,
                style,
                onPointerDown: () => this.raise(id),
                ...(this.pop?.paneId === id
                    ? { onKeyDown: ctx.on((e: any) => e.key === "Escape" && this.popEscape()) }
                    : {}),
            },
            !win.bare && h("div", {
                key: "bar",
                class: "carreau-float-bar",
                title: "Drag to move; hold still for a second to dock",
                drag: { live: `f:${id}`, threshold: 1 },
                onDragStart: ctx.on((e: any) => {
                    this.measured(e);
                    this.gesture = { kind: "move", win: id, x: r.x, y: r.y, anchor: [e.px, e.py], docking: false, cancelHold: null, ring: null };
                    this.startHold(e.px, e.py);
                    this.bump();
                }),
                onDragMove: ctx.on((e: any) => this.moveWindow(e)),
                onDragEnd: ctx.on((e: any) => this.endMove(e)),
            }),
            this.nodeV(h, win.root, rootCtx(true), deco, undefined, win.fit ? "0 1 auto" : "1 1 0"),
            !win.bare && ["n", "s", "e", "w", "ne", "nw", "se", "sw"].map((dir) => h("div", {
                key: `resize:${dir}`,
                class: `carreau-float-resize carreau-resize-${dir}`,
                drag: { live: `f:${id}`, threshold: 1 },
                onDragStart: ctx.on(() => {
                    this.gesture = { kind: "resize", win: id, dir };
                    this.bump();
                }),
                onDragEnd: ctx.on((e: any) => this.endResize(id, dir, e)),
            })),
        );
    }

    private raise(id: string): void {
        const f = this.ws.floating;
        if (f[f.length - 1]?.root.id === id) return;
        this.ws.edit(() => {
            const fl = this.ws.floating;
            const i = fl.findIndex((w) => w.root.id === id);
            fl.push(...fl.splice(i, 1));
        });
    }

    /** Holding a moving window still for a second: docking (the drop indicators show). */
    private startHold(px: number, py: number): void {
        const g = this.gesture;
        if (g?.kind !== "move") return;
        g.cancelHold?.();
        g.ring = null;
        if (g.docking) return;
        const ring = this.after(HOLD_RING_DELAY, () => {
            if (this.gesture === g) {
                g.ring = [px, py];
                this.bump();
            }
        });
        const dock = this.after(HOLD_TO_DOCK, () => {
            if (this.gesture !== g) return;
            g.ring = null;
            g.docking = true;
            const win = this.ws.floating.find((w) => w.root.id === g.win);
            if (win) {
                this.dnd.start({ kind: "external", node: win.root }, win);
                this.dnd.move({ px: g.anchor[0], py: g.anchor[1], over: [] });
            }
            this.bump();
        });
        g.cancelHold = () => {
            ring();
            dock();
        };
    }

    private moveWindow(e: any): void {
        const g = this.gesture;
        if (g?.kind !== "move") return;
        if (e.rects) this.measured(e);
        if (g.docking) {
            if (this.dnd.state) this.dnd.move({ px: e.px, py: e.py, over: e.over ?? [] });
            return;
        }
        if (Math.hypot(e.px - g.anchor[0], e.py - g.anchor[1]) > HOLD_TOLERANCE) {
            g.anchor = [e.px, e.py];
            const hadRing = !!g.ring;
            this.startHold(e.px, e.py);
            if (hadRing) this.bump();
        }
    }

    private endMove(e: any): void {
        const g = this.gesture;
        this.gesture = null;
        if (g?.kind !== "move") return this.bump();
        g.cancelHold?.();
        if (g.docking && this.dnd.state) {
            if (!e.cancelled) this.dnd.move({ px: e.px, py: e.py, over: e.over ?? [] });
            this.dnd.end(!e.cancelled);
            return this.bump();
        }
        if (e.cancelled) return this.bump();
        const W = this.rects.root?.w;
        const Hh = this.rects.root?.h;
        this.ws.edit(() => {
            const win = this.ws.floating.find((w) => w.root.id === g.win);
            if (!win) return;
            const r = { ...win.rect, x: g.x + e.dx, y: g.y + e.dy };
            if (W && Hh) {
                r.x = clamp(r.x, 0, Math.max(0, W - r.w));
                r.y = clamp(r.y, 0, Math.max(0, Hh - r.h));
            }
            win.rect = r;
            this.ws.emit();
        });
    }

    private endResize(id: string, dir: string, e: any): void {
        this.gesture = null;
        if (e.cancelled) return this.bump();
        this.ws.edit(() => {
            const win = this.ws.floating.find((w) => w.root.id === id);
            if (!win) return;
            const s = win.rect;
            const r = { ...s };
            if (dir.includes("e")) r.w = Math.max(FLOAT_MIN_W, s.w + e.dx);
            if (dir.includes("s")) r.h = Math.max(FLOAT_MIN_H, s.h + e.dy);
            if (dir.includes("w")) {
                r.x = Math.min(s.x + e.dx, s.x + s.w - FLOAT_MIN_W);
                r.w = s.x + s.w - r.x;
            }
            if (dir.includes("n")) {
                r.y = Math.min(s.y + e.dy, s.y + s.h - FLOAT_MIN_H);
                r.h = s.y + s.h - r.y;
            }
            win.rect = r;
            this.ws.emit();
        });
    }
}

/** Context menus: a guess at their width and at their rows' height (to keep them in view). */
const MENU_W = 200;
const MENU_ITEM = 26;

type Base = { key: string; "data-id": string; "data-measure": string; classes: string; style: Record<string, string> };

/** The tab menu, with the size limit's item. */
const TAB_MENU_PLUS: MenuSpec = [...TAB_MENU, { action: "toggleCellLimit" }];

let defined = false;
/** carreau's actions, plus the cell size limit's (once per compartment). */
export function defineActions(): void {
    if (defined) return;
    defined = true;
    const viewOf = (c: { view: unknown }) => c.view as unknown as CarreauView;
    carreauActions.define({
        id: "leaveMode",
        title: "Leave navigation mode",
        description: "Back to typing",
        categories: ["focus"],
        run: (c) => viewOf(c).setNavMode("off"),
    });
    carreauActions.define({
        id: "focusPrompt",
        title: "Focus a prompt",
        description: "Into the prompt typed in last (or the one where the focus is)",
        categories: ["focus"],
        run: (c) => viewOf(c).focusPrompt(),
    });
    carreauActions.define({
        id: "kill",
        title: "Kill",
        description: "Stop the cell's process, keeping the cell (from a prompt: the cell above it)",
        categories: ["cells"],
        run: (c) => viewOf(c).tellProducer("kill", c.tab),
    });
    carreauActions.define({
        id: "rerun",
        title: "Run again",
        description: "Run the cell's process again, from the start, in the same cell",
        categories: ["cells"],
        run: (c) => viewOf(c).tellProducer("rerun", c.tab),
    });
    carreauActions.define({
        id: "toggleCellLimit",
        title: "Lift the size limit",
        description: "Let this cell draw as much as it likes (or put its size limit back)",
        categories: ["tabs"],
        visible: (c) => c.tab !== undefined,
        label: (c) => (c.tab !== undefined && viewOf(c).isLifted(c.tab) ? "Put the size limit back" : "Lift the size limit"),
        run: (c) => {
            if (c.tab !== undefined) viewOf(c).toggleLimit(c.tab);
        },
    });
}

/** An overlay shape, drawn. */
function shape(h: H, s: Shape, key: number | string): unknown {
    return h(s.t, { ...s.a, key, ...(s.style ? { style: s.style } : {}) }, (s.c ?? []).map((c, i) => shape(h, c, i)));
}

export type { KindCtx };
