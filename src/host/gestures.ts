// What confined components can't do themselves, done on the page for them,
// generically (no knowledge of what they draw):
//
// - **Drags.** An element with `drag: {label?, live?, threshold?}` and
//   `onDragStart` / `onDragMove` / `onDragEnd` handlers: the page follows the
//   gesture (threshold, capture, a ghost with the label, Escape to cancel) and
//   sends events with where the pointer is (`px`, `py`: relative to the
//   boundary; `dx`, `dy`: since the start), what measured elements are under
//   it (`over`, innermost first; not the element following the pointer) and, at
//   the start (and after a scroll, or a redraw of the boundary), the
//   boundary's geometry (`rects`). Moves go at most once a frame (the latest).
//   While dragging, `--drag-dx` / `--drag-dy` are set on the element (or on the
//   measured element named by `live`): CSS follows the pointer with no round
//   trip (a splitter, a window), until the component draws again.
// - **Geometry.** Elements tagged `data-measure="key"` are measured, relative
//   to their boundary's host (`MRect`); `data-measure-clip` marks scrolling
//   containers (what they scroll out is not `v`isible).
// - **Sizes.** `onResize` on an element: its size, when it changes (a PTY
//   tells its program). Throttled.
// - **Keys.** `keys: {chords: ["Alt+KeyA"], all?}` and `onKey`: those chords
//   (or, with `all`, every key, down and up) go to the element whatever has
//   the focus, cancelled as they happen (a mode held while a modifier is).
//   With `within: true`, only with the focus in the element (through the
//   boundaries inside it: a terminal drawn in it, say), the innermost such
//   element first.
// - **Actions.** Key bindings for a component (`when: component == NAME` in
//   the user's configuration): with the focus in a boundary that component
//   draws, the chord is its: an `onAction` on the way from the focus to the
//   boundary gets `{action, args}`; without one, `{action, args}` goes to the
//   program, as if the component had sent it (`ctx.send`).
// - **Focus.** `focus: token`: when the token changes, the element (or the
//   first thing that takes the focus in it, through the boundaries inside)
//   gets the focus.
// - **Scrolling.** `stick: "bottom" | "right"` keeps a scroller at its end as
//   its content grows, while it's there (scrolled away, it stays put: a
//   terminal, a chat). `wheel: "horizontal"` turns a plain wheel's vertical
//   motion into horizontal scrolling (a tab bar).
// - **Revealing.** `reveal: token`: when the token changes, the element is
//   scrolled into view (as little as needed): a table's cursor.
// - **Measuring.** `measure: token`: when it changes, `onMeasure` gets the boundary's geometry,
//   once it's drawn (e.g. to place something by what's there).
// - **Re-measuring.** `remeasure: token` changing during a drag sends the new
//   geometry (the component moved things: a bar it unfolded).

import { chordOf } from "../core/chords.ts";
import type { EventData, MRect, VHandler } from "../core/protocol.ts";
import type { Json } from "../core/types.ts";

/** A key binding for a component: its chord (canonical, `Mod` resolved), the component (by name),
 *  and the action, with its arguments. */
export interface ActionBinding {
    chord: string;
    component: string;
    action: string;
    args?: Json;
}

export interface DragSpec {
    label?: string;
    /** The measured element that gets `--drag-dx` / `--drag-dy` (default: the dragged one). */
    live?: string;
    threshold?: number;
    /** `"y"`: a vertical resize of the live element, by whichever edge is nearer where it was
     *  grabbed (the half of its visible part: `half` in `dragstart`). Grabbed in its top half, its
     *  bottom edge stays where it is on screen (its scroller scrolls as it grows or shrinks), so
     *  that its top edge follows the pointer. */
    anchor?: "y";
}

/** What the page's `keys` elements want, together: what a frame (which keeps its keys from the
 *  page) must hand over (see natives/frame.ts). */
export interface KeySummary {
    chords: string[];
    hold: string[];
    all: boolean;
}

export interface KeysSpec {
    chords?: string[];
    all?: boolean;
    /** Chords that start a mode held as long as their modifiers are: from the chord on,
     *  every key is captured (here, at once: no key is lost to the round trip), until the
     *  modifiers are released. */
    hold?: string[];
    /** Only with the focus in the element (through the boundaries inside it): the innermost
     *  element with the chord gets it (`chords` only: no `all`, no `hold`). */
    within?: boolean;
}

type El = Element & {
    __on?: Record<string, VHandler>;
    __drag?: DragSpec;
    __keys?: KeysSpec;
    /** The modifiers a held mode lasts for (see `KeysSpec.hold`). */
    __held?: string[];
    __stick?: { side: "bottom" | "right"; atEnd: boolean; observer: MutationObserver; resize: ResizeObserver; onScroll: () => void };
    __wheel?: (e: WheelEvent) => void;
    __gestureRec?: GRec;
};

/** What gestures need of a boundary. */
export interface GRec {
    id: string;
    host: HTMLElement;
    root: HTMLElement;
    /** The component that draws it. */
    comp?: string;
    /** What it specializes (`$base`), nearest first. */
    bases?: string[];
}

export type Emit = (el: Element, rec: GRec, type: string, data: EventData) => void;

/** What gestures need of the page, besides emitting events: a boundary by its host element, and a
 *  message sent from a boundary to its program (an action no `onAction` took). */
export interface GestureHost {
    boundaryOf(host: Element): GRec | undefined;
    send(rec: GRec, message: Json): void;
}

const RESIZE_MS = 100;
const DRAG_FRAME_MS = 16;
const FOCUSABLE = "input, textarea, select, button, a[href], [tabindex], [contenteditable], iframe, webview";

export const SPECIAL_PROPS = new Set(["drag", "keys", "focus", "remeasure", "measure", "stick", "wheel", "reveal"]);

/** The focused element, through shadow roots, if it's a text field: blurred (and returned). */
function blurEditable(): HTMLElement | null {
    let a: Element | null = document.activeElement;
    while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement;
    if (a instanceof HTMLElement && (a instanceof HTMLInputElement || a instanceof HTMLTextAreaElement || a.isContentEditable)) {
        a.blur();
        return a;
    }
    return null;
}

let quiet = false;

/** Whether the focus is moving quietly (see `quietFocus`): its `focusin` isn't for components. */
export function focusIsQuiet(): boolean {
    return quiet;
}

/** Focus `el` without components hearing of it (their `onFocusIn`). */
function quietFocus(el: HTMLElement): void {
    quiet = true;
    try {
        el.focus({ preventScroll: true });
    } finally {
        quiet = false;
    }
}

let watchingFrames = false;

/**
 * The focus going into a frame (an iframe, a webview: a click in it, its own document's): the
 * page hears no `focusin` for that, only its window's `blur`, so one from the frame's element, as
 * if, for what's around it (carreau: its pane, its tab) to follow. Whatever the frame is (a frame
 * component, a webpage, an html cell's), and whatever is in it.
 */
function watchFrameFocus(): void {
    if (watchingFrames) return;
    watchingFrames = true;
    window.addEventListener("blur", () => {
        // (The page's focus is moved by then; `activeElement` may only follow after: a tick.)
        setTimeout(() => {
            let a: Element | null = document.activeElement;
            while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement;
            if (!a || (a.tagName !== "IFRAME" && a.tagName !== "WEBVIEW")) return;
            a.dispatchEvent(new FocusEvent("focusin", { bubbles: true, composed: true }));
        });
    });
}

/** The boundary's measured elements, relative to its host. */
export function snapshot(rec: GRec): Record<string, MRect> {
    const root = rec.root.getRootNode() as ShadowRoot | Document;
    const origin = rec.host.getBoundingClientRect();
    const out: Record<string, MRect> = {};
    for (const el of root.querySelectorAll<HTMLElement>("[data-measure]")) {
        if (!el.getClientRects().length) {
            continue; // (hidden: not there)
        }
        const r = el.getBoundingClientRect();
        const box: MRect = { x: r.left - origin.left, y: r.top - origin.top, w: r.width, h: r.height };
        let vis: { x: number; y: number; w: number; h: number } | null = { x: box.x, y: box.y, w: box.w, h: box.h };
        for (let p = el.parentElement; p && vis; p = p.parentElement) {
            if (p.hasAttribute("data-measure-clip")) {
                const c = p.getBoundingClientRect();
                vis = intersect(vis, { x: c.left - origin.left, y: c.top - origin.top, w: p.clientWidth, h: p.clientHeight });
            }
        }
        if (!vis || vis.x !== box.x || vis.y !== box.y || vis.w !== box.w || vis.h !== box.h) {
            box.v = vis;
        }
        const ew = r.width - el.clientWidth;
        const eh = r.height - el.clientHeight;
        if (ew > 0.5 || eh > 0.5) box.edge = { w: Math.max(0, ew), h: Math.max(0, eh) };
        out[el.getAttribute("data-measure")!] = box;
    }
    return out;
}

function intersect(a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }) {
    const x = Math.max(a.x, b.x);
    const y = Math.max(a.y, b.y);
    const w = Math.min(a.x + a.w, b.x + b.w) - x;
    const h = Math.min(a.y + a.h, b.y + b.h) - y;
    return w > 0 && h > 0 ? { x, y, w, h } : null;
}

/** The nearest element around `el` (through shadow roots) that scrolls vertically. */
function scrollerOf(el: Element): HTMLElement | null {
    const up = (n: Element): Element | null => n.parentElement ?? ((n.getRootNode() as ShadowRoot).host ?? null);
    for (let n = up(el); n; n = up(n)) {
        if (n instanceof HTMLElement && n.scrollHeight > n.clientHeight && /auto|scroll/.test(getComputedStyle(n).overflowY)) return n;
    }
    return null;
}

/** Whether the focus is in `el` (or is `el`), through shadow roots and into frames (an iframe in
 *  it that has the focus). */
export function holdsFocus(el: Element): boolean {
    for (let a: Element | null = document.activeElement; a; a = a.shadowRoot?.activeElement ?? null) {
        if (a === el || el.contains(a)) return true;
    }
    return false;
}

/** Focus `el`: whether it took it (one hidden, disabled, or not drawn doesn't). */
function tryFocus(el: Element): boolean {
    if (!(el instanceof HTMLElement)) return false;
    el.focus({ preventScroll: true });
    return holdsFocus(el);
}

/** Focus `el`, or the first thing in it that takes the focus (through shadow roots). */
export function focusDeep(el: Element): boolean {
    if (el.matches?.(FOCUSABLE) && tryFocus(el)) {
        return true;
    }
    // (Not merely the first that matches: it may be hidden (a webpage's address bar, closed).)
    for (const found of el.querySelectorAll(FOCUSABLE)) {
        if (tryFocus(found)) return true;
    }
    for (const host of el.querySelectorAll("*")) {
        if (host.shadowRoot && focusDeep(host.shadowRoot as unknown as Element)) {
            return true;
        }
    }
    return false;
}

interface Session {
    el: El;
    rec: GRec;
    spec: DragSpec;
    pointer: number;
    x0: number;
    y0: number;
    active: boolean;
    ghost: HTMLElement | null;
    live: HTMLElement | null;
    /** (`anchor: "y"`, grabbed by its top half: the scroller, and where the live element's
     *  bottom edge is to stay.) */
    anchored: { scroller: HTMLElement; bottom: number } | null;
    half: "top" | "bottom" | null;
    last: PointerEvent | null;
    timer: ReturnType<typeof setTimeout> | null;
    lastSent: number;
    rectsDirty: boolean;
    onScroll: () => void;
}

export class Gestures {
    private emit: Emit;
    private session: Session | null = null;
    private keyEls = new Set<El>();
    private resize: ResizeObserver;
    private resizeState = new WeakMap<Element, { timer: ReturnType<typeof setTimeout> | null; last: number; size: string; sent: number }>();
    /** Elements whose live variables wait for their boundary to draw again. */
    private stale = new Map<string, HTMLElement[]>();

    private gh: GestureHost;
    /** Key bindings for components (see `setActions`), by chord. */
    private actions = new Map<string, ActionBinding[]>();

    constructor(emit: Emit, gh: GestureHost) {
        this.emit = emit;
        this.gh = gh;
        this.resize = new ResizeObserver((entries) => {
            for (const e of entries) {
                this.resized(e.target, Math.round(e.contentRect.width), Math.round(e.contentRect.height));
            }
        });
        window.addEventListener("keydown", this.onKey, { capture: true });
        window.addEventListener("keyup", this.onKey, { capture: true });
        watchFrameFocus();
    }

    /** The special props of an element: set (or changed). */
    props(el: El, old: Record<string, unknown>, next: Record<string, unknown>, creating: boolean, rec: GRec): void {
        el.__gestureRec = rec;
        const drag = next.drag as DragSpec | undefined;
        if (drag && typeof drag === "object") {
            if (!el.__drag) {
                el.addEventListener("pointerdown", this.press as EventListener);
            }
            el.__drag = drag;
        } else if (el.__drag) {
            el.removeEventListener("pointerdown", this.press as EventListener);
            delete el.__drag;
        }
        const keys = next.keys as KeysSpec | undefined;
        if (keys && typeof keys === "object") {
            el.__keys = keys;
            this.keyEls.add(el);
            this.keysChanged();
        } else if (el.__keys) {
            delete el.__keys;
            this.keyEls.delete(el);
            this.keysChanged();
        }
        this.stick(el, next.stick);
        this.wheel(el, next.wheel);
        // A component that moved things during its drag (a bar it unfolded) asks for the new
        // geometry: a move goes with it, even if the pointer rests. (Not on every redraw: its
        // drop indicators redraw on every move.)
        const s = this.session;
        if (!creating && next.remeasure !== old.remeasure && s?.active && s.rec.id === rec.id && s.last) {
            s.rectsDirty = true;
            if (!s.timer) {
                s.timer = setTimeout(() => this.sendMove(s), DRAG_FRAME_MS);
            }
        }
        // `measure: token`: when it changes, the boundary's geometry, once drawn (`onMeasure`).
        const measure = next.measure;
        if (measure !== undefined && measure !== null && measure !== false && (creating || measure !== old.measure)) {
            // (Once it's in the page, as the focus, below.)
            let frames = 0;
            const attempt = () => {
                if (el.isConnected) this.emit(el, rec, "measure", { type: "measure", rects: snapshot(rec) });
                else if (++frames < 30) requestAnimationFrame(attempt);
            };
            requestAnimationFrame(attempt);
        }
        const focus = next.focus;
        if (focus === undefined || focus === null || focus === false) {
            // (A focus still waiting for the element to come into the page: not any more.)
            (el as El & { __focus?: unknown }).__focus = undefined;
        } else if (creating || focus !== old.focus) {
            // (Once it's in the document: drawn in a boundary another instance places, it may come
            // in a few frames later. Not if the token changed meanwhile.)
            (el as El & { __focus?: unknown }).__focus = focus;
            let frames = 0;
            const attempt = () => {
                if ((el as El & { __focus?: unknown }).__focus !== focus) return;
                // (The focus already in it (the user clicked into it, say): it stays where it is.)
                if (el.isConnected) {
                    if (!holdsFocus(el)) focusDeep(el);
                } else if (++frames < 30) requestAnimationFrame(attempt);
            };
            requestAnimationFrame(attempt);
        }
        const reveal = next.reveal;
        if (reveal !== undefined && reveal !== null && reveal !== false && (creating || reveal !== old.reveal)) {
            requestAnimationFrame(() => el.isConnected && el.scrollIntoView({ block: "nearest", inline: "nearest" }));
        }
    }

    // ── Scrolling ───────────────────────────────────────────────────────────

    private stick(el: El, value: unknown): void {
        const side = value === "bottom" || value === "right" ? value : null;
        const st = el.__stick;
        if (st && st.side === side) {
            return;
        }
        if (st) {
            st.observer.disconnect();
            st.resize.disconnect();
            el.removeEventListener("scroll", st.onScroll);
            delete el.__stick;
        }
        if (!side) {
            return;
        }
        const h = el as unknown as HTMLElement;
        const atEnd = () =>
            side === "bottom" ? h.scrollTop >= h.scrollHeight - h.clientHeight - 1 : h.scrollLeft >= h.scrollWidth - h.clientWidth - 1;
        const toEnd = () => {
            if (side === "bottom") h.scrollTop = h.scrollHeight;
            else h.scrollLeft = h.scrollWidth;
        };
        // (While at its end, it stays there as its content, or it, changes size.)
        const keep = () => {
            if (s.atEnd) {
                toEnd();
            }
        };
        const resize = new ResizeObserver(keep);
        const observer = new MutationObserver(() => {
            for (const c of h.children) resize.observe(c);
            keep();
        });
        const s: NonNullable<El["__stick"]> = {
            side,
            atEnd: true,
            observer,
            resize,
            onScroll: () => {
                s.atEnd = atEnd();
            },
        };
        el.__stick = s;
        el.addEventListener("scroll", s.onScroll, { passive: true });
        observer.observe(h, { childList: true });
        resize.observe(h);
        for (const c of h.children) resize.observe(c);
        requestAnimationFrame(keep);
    }

    private wheel(el: El, value: unknown): void {
        if (value === "horizontal" && !el.__wheel) {
            const h = el as unknown as HTMLElement;
            el.__wheel = (e: WheelEvent) => {
                if (e.deltaX !== 0 || h.scrollWidth <= h.clientWidth) return;
                h.scrollLeft += e.deltaY;
                e.preventDefault();
            };
            el.addEventListener("wheel", el.__wheel as EventListener, { passive: false });
        } else if (value !== "horizontal" && el.__wheel) {
            el.removeEventListener("wheel", el.__wheel as EventListener);
            delete el.__wheel;
        }
    }

    /** Handlers: whether the page handles that event type itself (not a DOM listener). */
    handles(type: string): boolean {
        return type === "resize" || type === "key" || type === "action" || type === "measure" || type === "dragstart" || type === "dragmove" || type === "dragend";
    }

    /** An element has (or no longer has) an `onResize`. */
    watchResize(el: Element, on: boolean): void {
        if (on) {
            this.resize.observe(el);
        } else {
            this.resize.unobserve(el);
        }
    }

    /** A boundary drew again: what it set live is its own to show now. */
    drew(rec: GRec): void {
        for (const el of this.stale.get(rec.id) ?? []) {
            clearLive(el);
        }
        this.stale.delete(rec.id);
    }

    // ── Sizes ───────────────────────────────────────────────────────────────

    private resized(el: Element, width: number, height: number): void {
        const rec = (el as El).__gestureRec;
        if (!rec) {
            this.resize.unobserve(el);
            return;
        }
        // (Not in the page yet: drawn in a boundary another instance places, which may come a few
        // frames later. Still observed: the observer tells its size once it's there. One gone for
        // good goes with its observation.)
        if (!el.isConnected) return;
        const key = `${width}x${height}`;
        const st = this.resizeState.get(el) ?? { timer: null, last: 0, size: "", sent: 0 };
        this.resizeState.set(el, st);
        if (st.size === key) {
            // (Back to the size last sent before a pending one went: that one is stale.)
            if (st.timer) {
                clearTimeout(st.timer);
                st.timer = null;
            }
            return;
        }
        const send = () => {
            st.timer = null;
            st.last = performance.now();
            st.size = key;
            st.sent++;
            this.emit(el, rec, "resize", { type: "resize", width, height });
        };
        if (st.timer) {
            clearTimeout(st.timer);
        }
        // (At once after a quiet while; else, once it settles. And its first two at once: a new
        // boundary is seen empty, then as its first render made it, which is what it's measured
        // for: a terminal's process waits for it to start.)
        if (st.sent < 2 || performance.now() - st.last > RESIZE_MS * 2) {
            send();
        } else {
            st.timer = setTimeout(send, RESIZE_MS);
        }
    }

    // ── Keys ────────────────────────────────────────────────────────────────

    private keyWatchers = new Set<(s: KeySummary) => void>();
    /** The text field a held mode took the focus from (see `onKey`). */
    private blurred: HTMLElement | null = null;
    private lastSummary = "";
    private summaryQueued = false;

    /** The chords the page's `keys` elements want, together. */
    keySummary(): KeySummary {
        const chords = new Set<string>();
        const hold = new Set<string>();
        let all = false;
        for (const el of this.keyEls) {
            if (!el.isConnected) continue;
            const spec = el.__keys!;
            for (const c of spec.chords ?? []) chords.add(c);
            if (spec.within) continue;
            for (const c of spec.hold ?? []) hold.add(c);
            all ||= !!spec.all || !!el.__held;
        }
        // (Frames hand over the components' bindings too: a frame component may be one.)
        for (const c of this.actions.keys()) chords.add(c);
        return { chords: [...chords].sort(), hold: [...hold].sort(), all };
    }

    /** The key bindings for components (the user's configuration), replacing those there were. */
    setActions(bindings: ActionBinding[]): void {
        this.actions.clear();
        for (const b of bindings) {
            const list = this.actions.get(b.chord) ?? [];
            // (For a chord and a component, the last binding wins.)
            this.actions.set(b.chord, [...list.filter((x) => x.component !== b.component), b]);
        }
        this.keysChanged();
    }

    /** A key event's binding where it happened: from the focus out, the first element with keys
     *  `within` it for the chord gets it (`onKey`); else, the first boundary drawn by a component with a binding for the chord gets its action, at the
     *  innermost `onAction` on the way there, or as a message to its program. Whether one did. */
    private act(e: KeyboardEvent, chord: string): boolean {
        if (e.type !== "keydown") return false;
        const bindings = this.actions.get(chord);
        let handler: El | null = null;
        for (const n of e.composedPath()) {
            if (n instanceof Element) {
                // (An element's keys for what happens in it (`within`): the innermost one's.)
                const el = n as El;
                if (el.__keys?.within && el.__gestureRec && el.__keys.chords?.includes(chord)) {
                    e.preventDefault();
                    e.stopPropagation();
                    const { type, key, code, altKey, ctrlKey, metaKey, shiftKey, repeat } = e;
                    this.emit(el, el.__gestureRec, "key", { type, key, code, altKey, ctrlKey, metaKey, shiftKey, repeat, time: Math.round(e.timeStamp / 16) * 16 });
                    return true;
                }
                if (bindings && !handler && el.__on?.action) handler = el;
                continue;
            }
            if (!bindings || !(n instanceof ShadowRoot) || n.host.tagName !== "BUCHE-B") continue;
            const rec = this.gh.boundaryOf(n.host);
            const b = rec && (bindings.find((x) => x.component === rec.comp) ?? rec.bases?.map((n) => bindings.find((x) => x.component === n)).find((x) => x));
            if (rec && b) {
                e.preventDefault();
                e.stopPropagation();
                if (e.repeat) return true;
                const data: EventData = { type: "action", action: b.action, ...(b.args !== undefined ? { args: b.args } : {}) };
                if (handler) this.emit(handler, rec, "action", data);
                else this.gh.send(rec, { action: b.action, ...(b.args !== undefined ? { args: b.args } : {}) });
                return true;
            }
            // (Past a boundary: an `onAction` inside it isn't the next one's.)
            handler = null;
        }
        return false;
    }

    /** `fn(summary)` whenever the summary changes; returns a function to stop. */
    watchKeys(fn: (s: KeySummary) => void): () => void {
        this.keyWatchers.add(fn);
        return () => this.keyWatchers.delete(fn);
    }

    private keysChanged(): void {
        if (this.summaryQueued || !this.keyWatchers.size) return;
        this.summaryQueued = true;
        queueMicrotask(() => {
            this.summaryQueued = false;
            const s = this.keySummary();
            const text = JSON.stringify(s);
            if (text === this.lastSummary) return;
            this.lastSummary = text;
            for (const fn of this.keyWatchers) fn(s);
        });
    }

    /** A key that happened where the page can't see it (in a frame), as if at `target`: the
     *  `keys` elements get it if they want it. Returns whether one took it. */
    injectKey(target: Element, type: "keydown" | "keyup", init: KeyboardEventInit): boolean {
        const e = new KeyboardEvent(type, { ...init, bubbles: true, cancelable: true, composed: true });
        target.dispatchEvent(e);
        return e.defaultPrevented;
    }

    private onKey = (e: KeyboardEvent) => {
        const chord = chordOf(e);
        // (Chords an element where the key happens keeps for itself (`data-own-keys`, space
        // separated: a native's text field keeps Cmd+Left), but from a mode (held, or taking all).)
        const owned = e.composedPath().some((n) => n instanceof Element && (n.getAttribute("data-own-keys") ?? "").split(" ").includes(chord));
        // (A component's binding, unless a mode has the keys (held, or taking all).)
        if (!owned && ![...this.keyEls].some((el) => el.isConnected && (el.__held || el.__keys?.all)) && this.act(e, chord)) return;
        for (const el of [...this.keyEls].reverse()) {
            if (!el.isConnected) {
                this.keyEls.delete(el);
                continue;
            }
            const spec = el.__keys!;
            // (Keys for what happens in it: `act`'s.)
            if (spec.within) continue;
            const rec = el.__gestureRec;
            const starts = e.type === "keydown" && !e.repeat && spec.hold?.includes(chord);
            if (starts) {
                el.__held = chord.split("+").slice(0, -1).map((m) => (m === "Ctrl" ? "Control" : m));
                this.keysChanged();
                // (Its keys are the mode's: out of any text field at once, or a dead key (macOS:
                // Option+I, Option+E…) composes its character into it whatever is cancelled. The
                // mode puts the focus back where it belongs as it ends.)
                this.blurred = blurEditable();
            }
            const held = !!el.__held;
            if (held && e.type === "keyup" && el.__held!.includes(e.key)) {
                // (A modifier of the mode released: the mode ends; this key is still its.)
                el.__held = undefined;
                this.keysChanged();
                // (Back to the field the mode took the focus from, if nothing took it since: what's
                // typed next goes there. Quietly: components aren't told (no `focusin`), as the
                // mode may still move the focus as it ends (carreau: where the user went, from its
                // worker, a beat later); told of this one first, it would take it for the user's.)
                const field = this.blurred;
                this.blurred = null;
                const a = document.activeElement;
                if (field?.isConnected && (!a || a === document.body)) quietFocus(field);
            }
            if (!rec || !(spec.all || held || starts || (!owned && e.type === "keydown" && spec.chords?.includes(chord)))) {
                continue;
            }
            e.preventDefault();
            e.stopPropagation();
            const { key, code, altKey, ctrlKey, metaKey, shiftKey, repeat } = e;
            this.emit(el, rec, "key", { type: e.type, key, code, altKey, ctrlKey, metaKey, shiftKey, repeat, time: Math.round(e.timeStamp / 16) * 16 });
            return;
        }
    };

    // ── Drags ───────────────────────────────────────────────────────────────

    private press = (e: PointerEvent) => {
        const el = e.currentTarget as El;
        const rec = el.__gestureRec;
        if (e.button !== 0 || this.session || !el.__drag || !rec) {
            return;
        }
        const s: Session = {
            el,
            rec,
            spec: el.__drag,
            pointer: e.pointerId,
            x0: e.clientX,
            y0: e.clientY,
            active: false,
            ghost: null,
            live: null,
            anchored: null,
            half: null,
            last: null,
            timer: null,
            lastSent: 0,
            rectsDirty: false,
            onScroll: () => {
                s.rectsDirty = true;
            },
        };
        this.session = s;
        window.addEventListener("pointermove", this.move, { capture: true });
        window.addEventListener("pointerup", this.up, { capture: true });
        window.addEventListener("pointercancel", this.cancel, { capture: true });
        window.addEventListener("blur", this.cancel);
        window.addEventListener("keydown", this.escape, { capture: true });
    };

    private move = (e: PointerEvent) => {
        const s = this.session;
        if (!s || e.pointerId !== s.pointer) {
            return;
        }
        if (!(e.buttons & 1)) {
            this.cancel();
            return;
        }
        const dx = e.clientX - s.x0;
        const dy = e.clientY - s.y0;
        if (!s.active) {
            if (Math.hypot(dx, dy) <= (s.spec.threshold ?? 5)) {
                return;
            }
            this.begin(s, e);
            return;
        }
        if (s.ghost) {
            Object.assign(s.ghost.style, { left: `${e.clientX + 12}px`, top: `${e.clientY + 8}px` });
        }
        s.live?.style.setProperty("--drag-dx", `${dx}px`);
        s.live?.style.setProperty("--drag-dy", `${dy}px`);
        if (s.anchored && s.live) {
            // (Its bottom edge back where it was: the scroller follows what the new size moved.)
            const moved = s.live.getBoundingClientRect().bottom - s.anchored.bottom;
            if (moved) s.anchored.scroller.scrollTop += moved;
        }
        s.last = e;
        // (At most once a frame: the latest.)
        if (!s.timer) {
            const wait = Math.max(0, DRAG_FRAME_MS - (performance.now() - s.lastSent));
            s.timer = setTimeout(() => this.sendMove(s), wait);
        }
    };

    private begin(s: Session, e: PointerEvent): void {
        s.active = true;
        try {
            s.el.setPointerCapture(s.pointer);
        } catch {
            // (released already)
        }
        if (s.spec.label) {
            const g = document.createElement("div");
            g.textContent = s.spec.label;
            Object.assign(g.style, {
                position: "fixed",
                zIndex: "2147483647",
                pointerEvents: "none",
                padding: "2px 8px",
                borderRadius: "4px",
                background: "var(--bu-bg-alt, #222)",
                color: "var(--bu-fg, #ddd)",
                border: "1px solid var(--bu-border-strong, #555)",
                font: "var(--bu-size, 12px) var(--bu-font-mono, monospace)",
                boxShadow: "0 2px 8px #0006",
                whiteSpace: "nowrap",
                left: `${e.clientX + 12}px`,
                top: `${e.clientY + 8}px`,
            });
            document.body.append(g);
            s.ghost = g;
        }
        const root = s.rec.root.getRootNode() as ShadowRoot;
        s.live = s.spec.live ? root.querySelector<HTMLElement>(`[data-measure="${CSS.escape(s.spec.live)}"]`) : (s.el as unknown as HTMLElement);
        root.addEventListener("scroll", s.onScroll, { capture: true });
        if (s.spec.anchor === "y" && s.live) {
            // (Which half was grabbed: of what's visible of it, in its scroller and the window.)
            const r = s.live.getBoundingClientRect();
            const scroller = scrollerOf(s.live);
            const clip = scroller?.getBoundingClientRect();
            const top = Math.max(r.top, clip?.top ?? 0, 0);
            const bottom = Math.min(r.bottom, clip?.bottom ?? Infinity, window.innerHeight);
            s.half = s.y0 < (top + bottom) / 2 ? "top" : "bottom";
            if (s.half === "top" && scroller) s.anchored = { scroller, bottom: r.bottom };
        }
        this.emit(s.el, s.rec, "dragstart", { ...this.where(s, e), type: "dragstart", rects: snapshot(s.rec), ...(s.half ? { half: s.half } : {}) });
    }

    private sendMove(s: Session): void {
        s.timer = null;
        if (this.session !== s || !s.last) {
            return;
        }
        s.lastSent = performance.now();
        const rects = s.rectsDirty ? snapshot(s.rec) : undefined;
        s.rectsDirty = false;
        this.emit(s.el, s.rec, "dragmove", { ...this.where(s, s.last), type: "dragmove", ...(rects ? { rects } : {}) });
    }

    private where(s: Session, e: PointerEvent): EventData {
        const origin = s.rec.host.getBoundingClientRect();
        const root = s.rec.root.getRootNode() as ShadowRoot;
        const over: string[] = [];
        for (const el of root.elementsFromPoint(e.clientX, e.clientY)) {
            // (What follows the pointer is not under it: it would hide what is.)
            if (s.live?.contains(el)) {
                continue;
            }
            const key = el.getAttribute("data-measure");
            if (key !== null && !over.includes(key)) {
                over.push(key);
            }
        }
        const { altKey, ctrlKey, metaKey, shiftKey } = e;
        return {
            type: "",
            px: Math.round(e.clientX - origin.left),
            py: Math.round(e.clientY - origin.top),
            dx: Math.round(e.clientX - s.x0),
            dy: Math.round(e.clientY - s.y0),
            over,
            altKey,
            ctrlKey,
            metaKey,
            shiftKey,
            time: Math.round(e.timeStamp / 16) * 16,
        };
    }

    private up = (e: PointerEvent) => {
        const s = this.session;
        if (!s || e.pointerId !== s.pointer) {
            return;
        }
        const was = s.active;
        this.finish(s, false);
        if (was) {
            this.emit(s.el, s.rec, "dragend", { ...this.where(s, e), type: "dragend", cancelled: false });
            // (The click a drag ends with is not a click.)
            window.addEventListener("click", swallow, { capture: true, once: true });
            setTimeout(() => window.removeEventListener("click", swallow, { capture: true }), 0);
        }
    };

    private escape = (e: KeyboardEvent) => {
        if (e.key === "Escape" && this.session?.active) {
            e.preventDefault();
            e.stopPropagation();
            this.cancel();
        }
    };

    private cancel = () => {
        const s = this.session;
        if (!s) {
            return;
        }
        const was = s.active;
        this.finish(s, true);
        if (was) {
            this.emit(s.el, s.rec, "dragend", { ...(s.last ? this.where(s, s.last) : {}), type: "dragend", cancelled: true });
        }
    };

    private finish(s: Session, cancelled: boolean): void {
        this.session = null;
        if (s.timer) {
            clearTimeout(s.timer);
            s.timer = null;
        }
        window.removeEventListener("pointermove", this.move, { capture: true });
        window.removeEventListener("pointerup", this.up, { capture: true });
        window.removeEventListener("pointercancel", this.cancel, { capture: true });
        window.removeEventListener("blur", this.cancel);
        window.removeEventListener("keydown", this.escape, { capture: true });
        (s.rec.root.getRootNode() as ShadowRoot).removeEventListener("scroll", s.onScroll, { capture: true });
        s.ghost?.remove();
        if (s.live) {
            if (cancelled) {
                clearLive(s.live);
            } else {
                // (Until the component draws what the drag did; or, if it doesn't, a moment.)
                const list = this.stale.get(s.rec.id) ?? [];
                list.push(s.live);
                this.stale.set(s.rec.id, list);
                const live = s.live;
                setTimeout(() => clearLive(live), 1000);
            }
        }
    }
}

function clearLive(el: HTMLElement): void {
    el.style.removeProperty("--drag-dx");
    el.style.removeProperty("--drag-dy");
}

function swallow(e: Event): void {
    e.preventDefault();
    e.stopPropagation();
}
