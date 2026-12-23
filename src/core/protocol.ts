// What crosses between the host (the page's main thread: the full state, the
// DOM) and the workers (where components run, confined, one compartment per
// scope). Everything is plain data: structured-cloned by postMessage.
//
// Components draw *trees*: elements as data (`VEl`), text, and placeholders
// for other component boundaries (`VBoundary`). A boundary is one rendered
// node: its component's output, drawn by the host into a shadow root of its
// own. A parent's tree holds `{b: id}` where a child boundary goes; the child
// is sent on its own, and only when its output changed. So a change deep down
// redraws that boundary alone (and, within a scope, its ancestors re-run but
// send nothing if their output did not change). A nested scope is a boundary
// of another instance: its parent only ever holds its id.

import type { Definitions } from "./directory.ts";
import type { Patch } from "./json-patch.ts";
import type { Json } from "./types.ts";

// ── Trees ───────────────────────────────────────────────────────────────────

/** A node of a tree. (null: nothing.) */
export type VNode = string | VEl | VBoundary | VSame | null;

export interface VEl {
    /** The tag (`div`, `circle`...: SVG inside `svg`). */
    t: string;
    /** Attributes and properties: `class`, `style` (text or an object),
     *  `value`/`checked` (set when they change, not when the user types). */
    p?: Record<string, Json>;
    /** Event handlers, by event type. */
    on?: Record<string, VHandler>;
    /** A key among its siblings (moves keep the element, and what's in it). */
    k?: string | number;
    c?: VNode[];
    /** A memoized subtree's key (`ctx.memo`): unique in its boundary. A later render may send
     *  `{s: key}` in its place: "as drawn last time". */
    m?: string;
}

/** A memoized element, unchanged since the boundary was last drawn (where it was drawn then,
 *  or elsewhere in the boundary: it's moved). Only sent when the host has it. */
export interface VSame {
    s: string;
}

export interface VBoundary {
    /** The boundary's id: `<instance id>#<address>`. */
    b: string;
    /** For a nested scope's root: the size limit its parent gives it (see `limit`). */
    n?: number;
}

/**
 * A handler, by id (the function stays in the worker). What must be decided
 * as the event happens, before the worker hears of it, is said here:
 * `prevent` (true, or the keys or chords for which to: `["Enter", "Alt+KeyA"]`; `"ArrowUp@edge"`:
 * that key only with a text field's caret on that edge, its first or last visual line, see
 * `EventData.edge`), save for the chords in `except` (`["Meta+KeyC"]`: the system's copy still
 * works), and `stop`.
 */
export interface VHandler {
    id: string;
    prevent?: boolean | string[];
    except?: string[];
    stop?: boolean;
    /** Send the boundary's geometry with the event (`rects`). */
    rects?: boolean;
}

/**
 * A measured element's box (`data-measure="key"`), relative to its boundary's
 * host; `v`: the part of it not scrolled out of view (inside elements tagged
 * `data-measure-clip`), if that differs (null: none of it).
 */
export interface MRect {
    x: number;
    y: number;
    w: number;
    h: number;
    v?: { x: number; y: number; w: number; h: number } | null;
    /** What of its size is its borders (and scrollbars): its size less its inner (client) size,
     *  when it has any. (What a flex item's size has that its share of the space doesn't.) */
    edge?: { w: number; h: number };
}

/** One boundary, rendered. */
export interface Rendered {
    id: string;
    /** The component (for errors, and the style sheet). */
    comp: string;
    /** The components it specializes (`$base` definitions), nearest first: key bindings for
     *  them apply to it too. */
    bases?: string[];
    /** Its style sheet's key (see `sheets` in the render message), if any. */
    sheet?: string;
    /** What it draws (its root nodes). */
    tree: VNode[];
}

/** An event, as data (what of it a handler may know). */
export interface EventData {
    type: string;
    key?: string;
    code?: string;
    altKey?: boolean;
    ctrlKey?: boolean;
    metaKey?: boolean;
    shiftKey?: boolean;
    repeat?: boolean;
    button?: number;
    /** The buttons held (a bit each: 1 the main one, 2 the secondary, 4 the middle). */
    buttons?: number;
    /** Relative to the element the handler is on. */
    x?: number;
    y?: number;
    deltaX?: number;
    deltaY?: number;
    /** ArrowUp (ArrowDown) in a text field: whether its caret was on its first (last) visual
     *  line, wrapped lines counted. */
    edge?: boolean;
    /** A wheel's: 0 pixels, 1 lines, 2 pages. */
    deltaMode?: number;
    /** Of the element the handler is on (a field). */
    value?: string;
    checked?: boolean;
    selectedIndex?: number;
    /** Of a text field: the selection (UTF-16 offsets). */
    selStart?: number;
    selEnd?: number;
    data?: string | null;
    /** When it happened (ms, coarse: to the 16 ms). */
    time?: number;
    /** The `data-at` of the innermost element hit, from the target up to the handler's
     *  element (one handler on a table, which cell). */
    at?: string;
    /** The pointer, relative to the boundary's host (drags; pointer events). */
    px?: number;
    py?: number;
    /** Drags: how far the pointer went since the drag started. */
    dx?: number;
    dy?: number;
    /** Drags: the measured elements under the pointer, innermost first. */
    over?: string[];
    /** A drag with `anchor: "y"`: the half of the live element's visible part it started in. */
    half?: "top" | "bottom";
    /** The boundary's measured elements (drag starts, scrolls during a drag;
     *  handlers that ask, `ctx.on(fn, {rects: true})`). */
    rects?: Record<string, MRect>;
    /** A drag that ended without a drop (Escape, the pointer taken away). */
    cancelled?: boolean;
    /** `resize`: the element's new size. */
    width?: number;
    height?: number;
    /** `action` (`onAction`): a key binding's action for this component (the user's
     *  configuration: `when: component == NAME`), and its arguments. */
    action?: string;
    args?: Json;
}

// ── The overlay ─────────────────────────────────────────────────────────────

/** The overlay of one instance: address -> entry. */
export type Overlay = Record<string, OverlayEntry>;

export interface OverlayEntry {
    /** The component's own UI state (`ctx.local`): never seen by the process. */
    local?: Json;
    /** What the host keeps by itself for elements tagged `data-keep`:
     *  scroll positions and open `<details>`, by tag. */
    keep?: Record<string, { top?: number; left?: number; open?: boolean }>;
    /** The component's ephemeral state (`ctx.state`), what of it is plain data: kept with the
     *  overlay (a window reattaching to a session gets it back), and what a new instance starts
     *  with. */
    state?: Json;
}

// ── Host -> worker ──────────────────────────────────────────────────────────

/** Every message is a job, numbered (`job`): the worker says when it's done. */
export type ToWorker = { job: number } & (
    | {
          type: "init";
          inst: string;
          /** The instance's key (see core/scopes.ts). */
          key: string[];
          scopes: string[];
          defs: Definitions;
          state: Json;
          overlay: Overlay;
          ended: boolean;
          /** How many nodes (elements and texts) the instance may draw in all. */
          limit: number;
          /** Its boundaries' ephemeral state (`ctx.state`), handed over from the worker it
           *  was on (it moved: see `handoff`). */
          ephemeral?: [string, unknown][];
          /** Its boundaries' handler ids as last drawn by that worker (events on what it drew
           *  reach the handlers at the same places in what the new one draws). */
          handlers?: [string, string[]][];
      }
    | { type: "state"; inst: string; state: Json }
    | { type: "patch"; inst: string; patch: Patch }
    | { type: "defs"; inst: string; defs: Definitions }
    | { type: "event"; inst: string; boundary: string; handler: string; event: EventData }
    | { type: "ended"; inst: string; ended: boolean }
    | { type: "limit"; inst: string; limit: number }
    /** The instance's last render is drawn: it may render again (until then,
     *  it waits, and renders once, the latest, when told). */
    | { type: "drawn"; inst: string }
    /** A timer the instance asked for (`after`) is due. */
    | { type: "timer"; inst: string; id: number }
    /** A native component (trusted, on the page: see src/host/native) commits
     *  for the node of its boundary: done there, as `ctx.commit` would. */
    | { type: "native"; inst: string; boundary: string; change: { patch?: Json; message?: Json; local?: Json } }
    | { type: "drop"; inst: string }
    /** The instance moves to another worker: send its ephemeral state, then drop it. */
    | { type: "handoff"; inst: string }
);

// ── Worker -> host ──────────────────────────────────────────────────────────

export type FromWorker =
    | {
          type: "render";
          inst: string;
          /** Boundaries whose output changed (or are new). */
          boundaries: Rendered[];
          /** Boundaries that are no more. */
          gone: string[];
          /** Style sheets, by key, for keys this worker has not sent before. */
          sheets?: Record<string, string>;
      }
    | {
          /** What the user did: a change to the instance's state (applied in
           *  the worker already), a message for the scope, overlay entries. */
          type: "commit";
          inst: string;
          id: number;
          patch?: Patch;
          message?: Json;
          local?: Overlay;
      }
    | { type: "error"; inst: string; component?: string; path?: string; error: string }
    /** Wake the instance (a `timer` job) in about `ms`: the host adds a bit
     *  of randomness, and runs it as a job (watched, charged, paced). */
    | { type: "after"; inst: string; id: number; ms: number }
    | { type: "cancel"; inst: string; id: number }
    /** Put text on the clipboard (`ctx.copy`): done only shortly after the user did something
     *  in that instance (a component can't fill the clipboard on its own). */
    | { type: "copy"; inst: string; text: string }
    /** Boundaries' ephemeral states changed (by address; null: none to keep): for the overlay. */
    | { type: "kept"; inst: string; states: Record<string, Json | null> }
    /** A boundary's output went over its size limit: cut there. */
    | { type: "truncated"; inst: string; boundary: string; limit: number }
    /** The ephemeral state of a moving instance (what of it can be cloned). */
    | { type: "handoff"; inst: string; ephemeral: [string, unknown][]; handlers: [string, string[]][] }
    /** A job is done, and how long it took (ms). */
    | { type: "done"; job: number; ms: number };

/** The default size limit of an instance (nodes in all: elements and texts),
 *  unless its parent gives it another (`ctx.render(handle, {limit})`). */
export const DEFAULT_LIMIT = 100000;

/** Timers (`ctx.after`): the shortest delay, and how many an instance may have pending. */
export const TIMER_MIN_MS = 50;
/** How long after a user event in an instance it may still copy (ms). */
export const COPY_WINDOW_MS = 2000;
export const TIMER_MAX_PENDING = 64;

/** The id of an instance's boundary at `address`. (Never parsed back: who
 *  sent a boundary says which instance it is of.) */
export function boundaryId(inst: string, address: string): string {
    return `${inst}#${address}`;
}
