// Drawing boundaries (core/protocol.ts) into the page.
//
// Each boundary gets a host element (`<buche-b>`) with a shadow root:
// its component's style sheet applies there and nowhere else, and no outer
// rule reaches in (a parent cannot restyle a child it holds). A base sheet
// resets what would otherwise be inherited (fonts, colors: only the theme's
// custom properties come through) and clips what the boundary paints to its
// box (`contain: paint`: no `position: fixed` over the rest of the page).
//
// Trees are diffed against what was drawn: keyed children keep their
// elements, moved with `moveBefore` where it exists (what's in them lives
// on); `value` and `checked` are set when the tree's value changes, not when
// the user types (or when `rev` changes: then again, whatever they were). What a component may not have is filtered out: tags that
// run or load things, `on*` attributes (handlers are ids, see `on`), URLs
// that run code, the top layer.
//
// Memoized elements (`m: key`, see `ctx.memo`) are kept by key for the whole boundary: a later
// `{s: key}` puts that element there as it is (moved, if it was elsewhere), without a look
// inside; a fresh drawing of it is diffed against it.
//
// A boundary that draws nothing has `data-empty` on its host element, for its parent's style
// sheet (`buche-b[data-empty]`): its tree holds nothing but nulls, empty text, and boundaries
// that draw nothing; or elements tagged `data-hollow` holding only those (a wrapper: empty when
// what it wraps is); or elements tagged `data-blank`, whatever they hold (drawn, to be measured,
// but showing nothing). A boundary not drawn yet counts as empty (it shows nothing yet): a cell
// doesn't open for a frame for what then draws nothing.
//
// Elements tagged `data-keep="<tag>"` keep their scroll position and, for
// `<details>`, whether they are open, in the overlay: put back when drawn.

import type { EventData, Overlay, OverlayEntry, Rendered, VEl, VHandler, VNode } from "../core/protocol.ts";
import { boundaryId } from "../core/protocol.ts";
import { chordOf } from "../core/chords.ts";
import { catchLinks } from "./links.ts";
import { isRootPath } from "../core/frames.ts";
import type { Json } from "../core/types.ts";
import { type ActionBinding, focusIsQuiet, Gestures, type GRec, type KeySummary, SPECIAL_PROPS, snapshot } from "./gestures.ts";
import { Motion, type MotionReport, MOVING_STYLE, moves, profileSheet, type SheetProfile } from "./motion.ts";

const SVG = "http://www.w3.org/2000/svg";
const HTML = "http://www.w3.org/1999/xhtml";

const BLOCKED_TAGS = new Set([
    "script", "iframe", "frame", "frameset", "object", "embed", "applet", "style", "link", "base",
    "meta", "title", "template", "slot", "portal", "noscript", "form", "set", "animate",
    "animatemotion", "animatetransform",
]);
const BLOCKED_ATTRS = new Set([
    "srcdoc", "popover", "popovertarget", "popovertargetaction", "autofocus", "formaction", "action",
    "is", "slot",
]);
const URL_ATTRS = new Set(["href", "src", "xlink:href", "poster", "cite", "background", "data", "srcset"]);
const PROPS = new Set(["value", "checked", "selected", "indeterminate", "selectionStart", "selectionEnd"]);
const BAD_URL = /^\s*(javascript|vbscript):|^\s*data:\s*text\/html/i;
const ATTR_NAME = /^[a-zA-Z_][-a-zA-Z0-9_:.]*$/;

/** Pause the `<video>`s and `<audio>`s under `root`, in its shadow roots too. */
function pauseMedia(root: Element): void {
    const visit = (n: ParentNode) => {
        for (const m of n.querySelectorAll("video, audio")) (m as HTMLMediaElement).pause();
        for (const el of n.querySelectorAll("*")) if (el.shadowRoot) visit(el.shadowRoot);
    };
    if (root.shadowRoot) visit(root.shadowRoot);
    visit(root);
}

const BASE_CSS = `
:host { display: block; contain: content; }
/* (Its process is done, and its contents don't show it themselves: dimmed, under a veil, locked
   (the host is inert). Whatever its components draw.) */
:host([data-veiled]) { position: relative; }
:host([data-veiled]) .buche-r > * { opacity: 0.5; filter: saturate(0.4); }
:host([data-veiled])::after { content: ""; position: absolute; inset: 0; z-index: 10; pointer-events: none; border-radius: 3px;
    background: color-mix(in srgb, var(--bu-bg, #15171b) 25%, transparent); }
.buche-r { all: initial; display: contents; color-scheme: inherit; color: var(--bu-fg); font: var(--bu-size) var(--bu-font-mono); }
.buche-truncated { color: var(--bu-muted); font-style: italic; display: block; }
.buche-error { color: var(--bu-err); border: 1px solid var(--bu-err); border-radius: 4px; padding: 4px 6px; margin: 2px 0; white-space: pre-wrap; display: block; }
`;

/** The largest style sheet a component may have (bytes): past it, none. */
const SHEET_MAX = 64 * 1024;

/** A component's style sheet, minus what would load or escape. */
function sanitizeCss(css: string): string {
    // (Scopes' roots (their libraries' files: images, fonts) stay; buche put them there.)
    return css.replace(/@import[^;]*;?/gi, "").replace(/url\(\s*(?!['"]?(?:data:|https?:\/\/[0-9a-f]{32}\.localhost(?::\d+)?\/|lib:\/\/[0-9a-f]{32}\/))[^)]*\)/gi, "none");
}

interface Kid {
    v: VNode;
    dom: Node;
}

/** A memoized element as drawn, and the memos directly in it. */
interface MemoKid {
    kid: Kid;
    inner: string[];
}

interface Rec {
    id: string;
    inst: string;
    address: string;
    /** The component that draws it. */
    comp?: string;
    /** What it specializes (see `Rendered.bases`). */
    bases?: string[];
    host: HTMLElement;
    root: HTMLElement;
    sheet?: string;
    paused?: boolean;
    /** Watched for animations (see motion.ts). */
    watched?: boolean;
    /** Sheets native components inside adopted (they stay through changes). */
    extra?: CSSStyleSheet[];
    natives?: Set<Native>;
    /** Its memoized elements, by key, as last drawn. */
    memos?: Map<string, MemoKid>;
    /** The boundaries its tree holds, if it holds nothing else (see `data-empty`); and whether
     *  it draws nothing, and the boundary whose tree holds it so. */
    only?: string[] | null;
    empty?: boolean;
    up?: string;
}

/** The boundaries `nodes` hold, if they hold nothing else that shows (see `data-empty`). */
function onlyBoundaries(nodes: readonly VNode[] | undefined, out: string[] = []): string[] | null {
    for (const v of nodes ?? []) {
        if (v === null || v === "" || (v as unknown) === false) continue;
        if (typeof v !== "object") return null;
        if ("b" in v) out.push(v.b);
        else if ("t" in v && v.p?.["data-blank"] != null && v.p["data-blank"] !== false) continue;
        else if ("t" in v && v.p?.["data-hollow"] != null && v.p["data-hollow"] !== false) {
            if (!onlyBoundaries(v.c, out)) return null;
        } else return null;
    }
    return out;
}

// ── Native components ───────────────────────────────────────────────────────
//
// A tree may hold `{t: "buche-native", p: {kind, data}, c: [buche-slot...]}`:
// a component of the page's own (trusted: it may measure, drag, use the DOM),
// registered by kind. It gets its data, and its slots: `{t: "buche-slot",
// p: {name}, c: [{b: id}]}`, the host elements of child boundaries (drawn on
// their own, confined), to place where it likes. What it commits goes to the
// worker that drew it, for that boundary's node.

export interface NativeApi {
    /** Change the boundary's node (`patch`, relative to it), its overlay entry
     *  (`local`, replaced), and/or tell its scope (`message`). */
    commit(change: { patch?: Json; message?: Json; local?: Json }): void;
    /** Add a style sheet to the boundary's shadow root. */
    adopt(sheet: CSSStyleSheet): void;
    /** The shadow root it's drawn in. */
    root: ShadowRoot;
    /** A frame component's document (`{"frame": html}` code: the html; from a library: its URL,
     *  `{src}`), by name, in the boundary's scope. */
    source(name: string): FrameSource | undefined;
    /** The page's own keys (gestures.ts), for what keeps keys from the page (a frame): what they
     *  want, when that changes, and a key to hand them, as if it happened at `target`. */
    keys: {
        summary(): KeySummary;
        watch(fn: (s: KeySummary) => void): () => void;
        inject(target: Element, type: "keydown" | "keyup", init: KeyboardEventInit): boolean;
    };
}

export interface Native {
    update(data: Json, slots: Map<string, HTMLElement>): void;
    destroy(): void;
}

export type NativeFactory = (container: HTMLElement, api: NativeApi) => Native;

/** A frame component's document: inline html, or a library's URL. */
export type FrameSource = string | { src: string };

type Listening = Element & {
    __on?: Record<string, VHandler>;
    __rec?: Rec;
    __p?: Record<string, unknown>;
};

export interface DomHost {
    /** An event for a handler (in the worker that drew it). */
    event(inst: string, boundary: string, handler: string, data: EventData): void;
    /** A `data-keep` element changed (scrolled, toggled). */
    keep(inst: string, address: string, entry: OverlayEntry): void;
    overlayOf(inst: string): Overlay;
    /** A nested scope's root is drawn with a size limit from its parent. */
    nestedLimit(rootBoundary: string, limit: number): void;
    /** A native component's commit (see `NativeApi`). */
    nativeCommit(inst: string, boundary: string, change: { patch?: Json; message?: Json; local?: Json }): void;
    /** A frame component's document, by name, in an instance's scope. */
    frameSource(inst: string, name: string): FrameSource | undefined;
    /** A library file's URL (`/<id>/<path>`, under the instance's scope's root), now or later;
     *  null: none. */
    libUrl(inst: string, path: string): string | Promise<string | null> | null;
}

const PAUSE_CSS = `:host, *, *::before, *::after { animation-play-state: paused !important; transition: none !important; }`;

export class Dom {
    private recs = new Map<string, Rec>();
    private sheets = new Map<string, CSSStyleSheet>();
    private profiles = new Map<string, SheetProfile>();
    private pause = new CSSStyleSheet();
    private motion = new Motion();
    /** Within a batch (one instance's render, maybe over several slices),
     *  boundary hosts taken out stay until its end, in case they go elsewhere. */
    private batching = false;
    private base = new CSSStyleSheet();
    private kids = new WeakMap<Node, Kid[]>();
    /** Boundary hosts taken out during an update: removed at its end, unless placed again. */
    private orphans = new Map<HTMLElement, Node>();
    private host: DomHost;
    readonly container: HTMLElement;
    /** While a boundary is reconciled: its memos as they were, as they are now (and the elements
     *  of these), memos being drawn (their inner keys, innermost last), memoized elements left
     *  out where they were (they go at the end, unless drawn elsewhere). */
    private memoPrev = new Map<string, MemoKid>();
    private memoNext = new Map<string, MemoKid>();
    private memoDoms = new Set<Node>();
    private memoStack: string[][] = [];
    private memoLoose = new Map<Node, Rec>();

    private natives: Record<string, NativeFactory>;
    /** Drags, sizes, keys, focus: done here for components (see gestures.ts). */
    private gestures: Gestures;

    constructor(container: HTMLElement, host: DomHost, natives: Record<string, NativeFactory> = {}) {
        this.container = container;
        this.host = host;
        this.natives = natives;
        this.gestures = new Gestures((el, grec, type, data) => {
            const rec = grec as Rec;
            const handler = (el as Listening).__on?.[type];
            if (!handler) {
                return;
            }
            if (handler.rects && !data.rects) {
                data.rects = snapshot(rec);
            }
            this.host.event(rec.inst, rec.id, handler.id, data);
        }, {
            boundaryOf: (host) => {
                const id = (host as HTMLElement).dataset?.b;
                return id ? this.recs.get(id) : undefined;
            },
            send: (grec, message) => {
                const rec = grec as Rec;
                this.host.nativeCommit(rec.inst, rec.id, { message });
            },
        });
        this.base.replaceSync(BASE_CSS);
        this.pause.replaceSync(PAUSE_CSS);
        catchLinks(container);
    }

    begin(): void {
        this.batching = true;
    }

    end(): void {
        this.batching = false;
        this.dropOrphans();
    }

    /** A boundary's sheets: the base, its component's, and the pause sheet if paused. */
    private applySheets(rec: Rec): void {
        const shadow = rec.root.getRootNode() as ShadowRoot;
        const sheet = rec.sheet ? this.sheets.get(rec.sheet) : undefined;
        shadow.adoptedStyleSheets = [this.base, ...(sheet ? [sheet] : []), ...(rec.extra ?? []), ...(rec.paused ? [this.pause] : [])];
    }

    /** Watch a boundary for animations (once its styles say it can move). */
    private watch(rec: Rec): void {
        if (rec.watched) {
            return;
        }
        rec.watched = true;
        this.motion.watch(rec.id, {
            host: rec.host,
            shadow: rec.root.getRootNode() as ShadowRoot,
            setPaused: (paused) => {
                rec.paused = paused;
                this.applySheets(rec);
            },
        });
    }

    // ── Boundaries ──────────────────────────────────────────────────────────

    /** A boundary's record (made, empty, the first time: a placeholder may come first). */
    private rec(id: string, inst?: string): Rec {
        let rec = this.recs.get(id);
        if (!rec) {
            const host = document.createElement("buche-b");
            host.dataset.b = id;
            // (Open: components never touch the DOM, they run in workers;
            // closed would only hide it from the host's own code and tools.)
            const shadow = host.attachShadow({ mode: "open" });
            shadow.adoptedStyleSheets = [this.base];
            const root = document.createElement("div");
            root.className = "buche-r";
            shadow.append(root);
            rec = { id, inst: inst ?? "", address: "", host, root };
            this.recs.set(id, rec);
        }
        if (inst !== undefined && !rec.inst) {
            rec.inst = inst;
            rec.address = id.slice(inst.length + 1);
            this.markVeiled(rec);
        }
        return rec;
    }

    /** Draw boundaries of an instance (and learn its new style sheets). */
    update(inst: string, boundaries: Rendered[], sheets?: Record<string, string>): void {
        for (const [key, css] of Object.entries(sheets ?? {})) {
            if (!this.sheets.has(key)) {
                const sheet = new CSSStyleSheet();
                if (css.length <= SHEET_MAX) {
                    sheet.replaceSync(sanitizeCss(css));
                }
                this.sheets.set(key, sheet);
                this.profiles.set(key, profileSheet(sheet, css.length));
            }
        }
        for (const b of boundaries) {
            const rec = this.rec(b.id, inst);
            rec.comp = b.comp;
            rec.bases = b.bases;
            if (b.sheet !== rec.sheet) {
                rec.sheet = b.sheet;
                this.applySheets(rec);
                if (moves(b.sheet ? this.profiles.get(b.sheet) : undefined)) {
                    this.watch(rec);
                }
            }
            this.memoPrev = rec.memos ?? new Map();
            this.memoNext = new Map();
            try {
                this.reconcile(rec.root, b.tree, HTML, rec);
            } finally {
                for (const [dom, r] of this.memoLoose) {
                    if (!this.memoDoms.has(dom)) {
                        (dom as ChildNode).remove();
                        this.unmountNatives(dom, r);
                    }
                }
                rec.memos = this.memoNext.size ? this.memoNext : undefined;
                this.memoPrev = new Map();
                this.memoNext = new Map();
                this.memoDoms.clear();
                this.memoLoose.clear();
                this.memoStack = [];
            }
            this.gestures.drew(rec);
            for (const id of rec.only ?? []) {
                const kid = this.recs.get(id);
                if (kid?.up === rec.id) kid.up = undefined;
            }
            rec.only = onlyBoundaries(b.tree);
            for (const id of rec.only ?? []) this.rec(id).up = rec.id;
            this.settleEmpty(rec);
        }
        if (!this.batching) {
            this.dropOrphans();
        }
    }

    /** Whether `rec` draws nothing (`data-empty`), now; its parent's too, if that changed. */
    private settleEmpty(rec: Rec | undefined): void {
        for (let seen = 0; rec && seen < 64; seen++) {
            // (Not drawn yet (`empty` unset): empty, for its parent; its first drawing always says.)
            const empty = !!rec.only && rec.only.every((id) => this.recs.get(id)?.empty !== false);
            if (rec.empty !== undefined && empty === rec.empty) return;
            rec.empty = empty;
            rec.host.toggleAttribute("data-empty", empty);
            rec = rec.up ? this.recs.get(rec.up) : undefined;
        }
    }

    /** Boundary hosts still where they were, and not drawn there any more: they go. */
    private dropOrphans(): void {
        for (const [host, parent] of this.orphans) {
            if (host.parentNode === parent && !this.kids.get(parent)?.some((k) => k.dom === host)) {
                host.remove();
            }
        }
        this.orphans.clear();
    }

    /** Style sheets (their profiles) and what the watched boundaries are doing. */
    /** Key bindings for components (see gestures.ts). */
    setActions(bindings: ActionBinding[]): void {
        this.gestures.setActions(bindings);
    }

    stats(): { sheets: Record<string, SheetProfile>; motion: Record<string, MotionReport> } {
        return { sheets: Object.fromEntries(this.profiles), motion: this.motion.reports() };
    }

    /** (Tests.) As if frames had gone long: heavy animations pause a while. */
    throttle(ms?: number): void {
        this.motion.throttle(ms);
    }

    /** Forget boundaries (their host elements go with them). */
    remove(ids: string[]): void {
        for (const id of ids) {
            const rec = this.recs.get(id);
            rec?.host.remove();
            for (const n of rec?.natives ?? []) {
                n.destroy();
            }
            this.recs.delete(id);
            this.motion.unwatch(id);
        }
    }

    /** Instances veiled (see `setVeiled`). */
    private veiledInsts = new Set<string>();

    /** An instance's process is done and its contents don't show it (or no longer: a rerun): its
     *  root boundary's host is veiled, and inert. */
    setVeiled(inst: string, veiled: boolean): void {
        if (veiled) this.veiledInsts.add(inst);
        else this.veiledInsts.delete(inst);
        const rec = this.recs.get(boundaryId(inst, ""));
        if (rec) this.markVeiled(rec);
    }

    private markVeiled(rec: Rec): void {
        if (!rec.inst || rec.address !== "") return;
        const veiled = this.veiledInsts.has(rec.inst);
        // (Its process done: what plays in it stops; locked under the veil, it couldn't be.)
        if (veiled && !rec.host.inert) pauseMedia(rec.host);
        rec.host.inert = veiled;
        rec.host.toggleAttribute("data-veiled", veiled);
    }

    removeInstance(inst: string): void {
        this.remove([...this.recs.values()].filter((r) => r.inst === inst).map((r) => r.id));
    }

    /** Show a boundary as the page's root. */
    setRoot(id: string): void {
        this.container.replaceChildren(this.rec(id).host);
    }

    reset(): void {
        for (const [id, rec] of this.recs) {
            this.motion.unwatch(id);
            for (const n of rec.natives ?? []) {
                n.destroy();
            }
        }
        this.recs.clear();
        this.container.replaceChildren();
    }

    /** (Tests, debugging.) */
    shadowOf(id: string): HTMLElement | undefined {
        return this.recs.get(id)?.root;
    }

    // ── Trees ───────────────────────────────────────────────────────────────

    private reconcile(parent: Node, nodes: VNode[], ns: string, rec: Rec): void {
        const old = this.kids.get(parent) ?? [];
        const keyed = new Map<string, Kid>();
        const unkeyed: Kid[] = [];
        for (const k of old) {
            const key = keyOf(k.v);
            if (key !== null) {
                keyed.set(key, k);
            } else {
                unkeyed.push(k);
            }
        }
        const used = new Set<Kid>();
        const next: Kid[] = [];
        let u = 0;
        for (const v of nodes) {
            if (v === null) {
                continue;
            }
            const mkey = memoKeyOf(v);
            if (mkey !== null) {
                next.push(this.memoized(mkey, v, ns, rec));
                continue;
            }
            const key = keyOf(v);
            let match: Kid | undefined;
            if (key !== null) {
                match = keyed.get(key);
                if (match && !compatible(match.v, v)) {
                    match = undefined;
                }
            } else {
                while (u < unkeyed.length && !compatible(unkeyed[u]!.v, v)) {
                    u++;
                }
                match = unkeyed[u++];
            }
            if (match) {
                used.add(match);
            }
            const dom = match ? this.patch(match, v, ns, rec) : this.create(v, ns, rec);
            next.push({ v, dom });
        }
        for (const k of old) {
            if (!used.has(k)) {
                if (memoKeyOf(k.v) !== null) {
                    if (!this.memoDoms.has(k.dom)) {
                        this.memoLoose.set(k.dom, rec);
                    }
                } else if (typeof k.v === "object" && k.v !== null && "b" in k.v) {
                    this.orphans.set(k.dom as HTMLElement, parent);
                } else {
                    (k.dom as ChildNode).remove();
                    this.unmountNatives(k.dom, rec);
                }
            }
        }
        next.forEach((k, i) => {
            const at = parent.childNodes[i] ?? null;
            if (at !== k.dom) {
                move(parent, k.dom, at);
            }
        });
        for (const n of [...parent.childNodes].slice(next.length)) {
            if (!next.some((k) => k.dom === n) && !this.memoLoose.has(n)) {
                if (n instanceof HTMLElement && n.tagName === "BUCHE-B") {
                    this.orphans.set(n, parent);
                } else {
                    n.remove();
                }
            }
        }
        this.kids.set(parent, next);
    }

    /** A memoized element: as it was (`{s}`), or drawn anew (diffed against what it was). */
    private memoized(key: string, v: VNode, ns: string, rec: Rec): Kid {
        const was = this.memoPrev.get(key);
        const claim = (k: string, mk: MemoKid) => {
            this.memoNext.set(k, mk);
            this.memoDoms.add(mk.kid.dom);
            this.memoLoose.delete(mk.kid.dom);
        };
        this.memoStack[this.memoStack.length - 1]?.push(key);
        if (v !== null && typeof v === "object" && "s" in v) {
            if (!was || this.memoDoms.has(was.kid.dom)) {
                console.warn(`buche: no memo ${key} to reuse in ${rec.id}`);
                return { v: "", dom: document.createTextNode("") };
            }
            const keep = (k: string, mk: MemoKid) => {
                claim(k, mk);
                for (const ik of mk.inner) {
                    const inner = this.memoPrev.get(ik);
                    if (inner) {
                        keep(ik, inner);
                    }
                }
            };
            keep(key, was);
            return was.kid;
        }
        const inner: string[] = [];
        this.memoStack.push(inner);
        let dom: Node;
        try {
            const usable = was && !this.memoDoms.has(was.kid.dom) && compatible(was.kid.v, v);
            dom = usable ? this.patch(was.kid, v, ns, rec) : this.create(v, ns, rec);
            if (was && !usable && !this.memoDoms.has(was.kid.dom)) {
                this.memoLoose.set(was.kid.dom, rec);
            }
        } finally {
            this.memoStack.pop();
        }
        const kid = { v, dom };
        claim(key, { kid, inner });
        return kid;
    }

    private create(v: VNode, ns: string, rec: Rec): Node {
        if (typeof v === "string") {
            return document.createTextNode(v);
        }
        if (v !== null && "b" in v) {
            const host = this.rec(v.b).host;
            this.orphans.delete(host);
            if (v.n !== undefined) {
                this.host.nestedLimit(v.b, v.n);
            }
            return host;
        }
        const el = v as VEl;
        const tag = el.t.toLowerCase();
        if (tag === "buche-native") {
            return this.createNative(el, rec);
        }
        if (BLOCKED_TAGS.has(tag) || !/^[a-z][a-z0-9-]*$/i.test(el.t)) {
            const span = document.createElement("span");
            span.className = "buche-blocked";
            span.title = `<${el.t}> is not allowed`;
            return span;
        }
        const childNs = tag === "svg" ? SVG : ns === SVG && tag === "foreignobject" ? HTML : ns;
        const dom = (childNs === SVG ? document.createElementNS(SVG, el.t) : document.createElement(el.t)) as Listening;
        dom.__rec = rec;
        this.props(dom, {}, el.p ?? {}, true);
        this.gestures.props(dom, {}, el.p ?? {}, true, rec);
        this.listen(dom, el.on);
        this.reconcile(dom, el.c ?? [], tag === "foreignobject" ? HTML : childNs, rec);
        if (el.p?.["data-keep"] !== undefined) {
            this.keep(dom, rec, String(el.p["data-keep"]));
        }
        return dom;
    }

    private patch(kid: Kid, v: VNode, ns: string, rec: Rec): Node {
        if (typeof v === "string") {
            if ((kid.dom as Text).data !== v) {
                (kid.dom as Text).data = v;
            }
            return kid.dom;
        }
        if (v !== null && "b" in v) {
            this.orphans.delete(kid.dom as HTMLElement);
            if (v.n !== undefined && v.n !== (kid.v as { n?: number }).n) {
                this.host.nestedLimit(v.b, v.n);
            }
            return kid.dom;
        }
        const el = v as VEl;
        const dom = kid.dom as Listening;
        if (dom.className === "buche-blocked" && dom.tagName === "SPAN") {
            return dom;
        }
        if (el.t === "buche-native") {
            (dom as unknown as { __native?: Native }).__native?.update((el.p?.data ?? null) as Json, this.slots(el));
            return dom;
        }
        this.props(dom, (kid.v as VEl).p ?? {}, el.p ?? {}, false);
        this.gestures.props(dom, (kid.v as VEl).p ?? {}, el.p ?? {}, false, rec);
        this.listen(dom, el.on);
        const tag = el.t.toLowerCase();
        const childNs = tag === "svg" ? SVG : tag === "foreignobject" ? HTML : ns;
        this.reconcile(dom, el.c ?? [], childNs, rec);
        return dom;
    }

    private createNative(el: VEl, rec: Rec): Node {
        const factory = this.natives[String(el.p?.kind)];
        const container = document.createElement("div");
        container.className = "buche-native";
        container.dataset.kind = String(el.p?.kind);
        if (!factory) {
            container.className = "buche-blocked";
            container.title = `no native component ${String(el.p?.kind)}`;
            return container;
        }
        const native = factory(container, {
            commit: (change) => this.host.nativeCommit(rec.inst, rec.id, change),
            adopt: (sheet) => {
                rec.extra = [...(rec.extra ?? []), sheet];
                this.applySheets(rec);
            },
            root: rec.root.getRootNode() as ShadowRoot,
            source: (name) => this.host.frameSource(rec.inst, name),
            keys: {
                summary: () => this.gestures.keySummary(),
                watch: (fn) => this.gestures.watchKeys(fn),
                inject: (target, type, init) => this.gestures.injectKey(target, type, init),
            },
        });
        (container as unknown as { __native?: Native }).__native = native;
        rec.natives = new Set([...(rec.natives ?? []), native]);
        native.update((el.p?.data ?? null) as Json, this.slots(el));
        return container;
    }

    /** A native's slots: name -> the host element of the boundary drawn there. */
    private slots(el: VEl): Map<string, HTMLElement> {
        const out = new Map<string, HTMLElement>();
        for (const c of el.c ?? []) {
            if (c && typeof c === "object" && "t" in c && c.t === "buche-slot") {
                const b = c.c?.find((x): x is { b: string; n?: number } => !!x && typeof x === "object" && "b" in x);
                if (b) {
                    const host = this.rec(b.b).host;
                    this.orphans.delete(host);
                    if (b.n !== undefined) {
                        this.host.nestedLimit(b.b, b.n);
                    }
                    out.set(String(c.p?.name), host);
                }
            }
        }
        return out;
    }

    /** Natives in what's taken out (it, or in it): gone. */
    private unmountNatives(node: Node, rec: Rec): void {
        const els = node instanceof Element ? [node, ...node.querySelectorAll(".buche-native")] : [];
        for (const el of els) {
            const n = (el as unknown as { __native?: Native }).__native;
            if (n) {
                n.destroy();
                rec.natives?.delete(n);
                delete (el as unknown as { __native?: Native }).__native;
            }
        }
    }

    private props(el: Listening, old: Record<string, unknown>, next: Record<string, unknown>, creating: boolean): void {
        for (const name of Object.keys(old)) {
            if (!(name in next)) {
                if (SPECIAL_PROPS.has(name)) {
                    // (gestures)
                } else if (name === "style") {
                    el.removeAttribute("style");
                } else if (PROPS.has(name)) {
                    // (A field keeps what the user typed.)
                } else if (allowedAttr(name)) {
                    el.removeAttribute(name);
                }
            }
        }
        // (`rev`: when it changes, a field's value and selection are set again, even if they are
        // what the tree said before: the user may have typed since.)
        const reapply = !creating && "rev" in next && !sameValue(old.rev, next.rev);
        for (const [name, value] of Object.entries(next)) {
            const was = old[name];
            if (name === "rev") {
                continue;
            }
            if (!creating && sameValue(was, value) && !(reapply && PROPS.has(name))) {
                continue;
            }
            if (SPECIAL_PROPS.has(name)) {
                continue;
            }
            if (name === "style") {
                setStyle(el as unknown as HTMLElement, was, value);
                // (Inline styles that animate: the boundary is watched too.)
                if (el.__rec && MOVING_STYLE.test(typeof value === "string" ? value : JSON.stringify(value))) {
                    this.watch(el.__rec);
                }
            } else if (PROPS.has(name)) {
                (el as unknown as Record<string, unknown>)[name] = value;
            } else if (name === "class" || name === "className") {
                el.setAttribute("class", value === null || value === false ? "" : String(value));
            } else if (allowedAttr(name)) {
                if (value === null || value === false || value === undefined) {
                    el.removeAttribute(name);
                } else if (URL_ATTRS.has(name.toLowerCase()) && BAD_URL.test(String(value))) {
                    el.removeAttribute(name);
                } else if (URL_ATTRS.has(name.toLowerCase()) && isRootPath(String(value))) {
                    // (A library's file: from the scope's root, once known.)
                    this.libAttr(el, name, String(value));
                } else if (name.toLowerCase() === "href" && el.namespaceURI === SVG && !String(value).startsWith("#") && el.tagName === "use") {
                    el.removeAttribute(name);
                } else {
                    el.setAttribute(name, value === true ? "" : String(value));
                }
            }
        }
    }

    /** `name` set to a library file's URL (`/<id>/<path>`, under the element's scope's root). */
    private libAttr(el: Listening, name: string, path: string): void {
        const wanted = ((el as Listening & { __lib?: Record<string, string> }).__lib ??= {});
        wanted[name] = path;
        const url = this.host.libUrl(el.__rec?.inst ?? "", path);
        if (typeof url === "string") {
            el.setAttribute(name, url);
        } else {
            el.removeAttribute(name);
            void url?.then((u) => {
                if (u && wanted[name] === path) el.setAttribute(name, u);
            });
        }
    }

    private listen(el: Listening, on: Record<string, VHandler> | undefined): void {
        const before = el.__on;
        el.__on = on;
        for (const type of Object.keys(on ?? {})) {
            if (!before || !(type in before)) {
                if (type === "resize") {
                    this.gestures.watchResize(el, true);
                } else if (!this.gestures.handles(type)) {
                    el.addEventListener(type, this.dispatch);
                }
            }
        }
        for (const type of Object.keys(before ?? {})) {
            if (!on || !(type in on)) {
                if (type === "resize") {
                    this.gestures.watchResize(el, false);
                } else if (!this.gestures.handles(type)) {
                    el.removeEventListener(type, this.dispatch);
                }
            }
        }
    }

    private dispatch = (e: Event) => {
        const el = e.currentTarget as Listening;
        const handler = el.__on?.[e.type];
        const rec = el.__rec;
        if (!handler || !rec) {
            return;
        }
        // (The focus put back where it was, after a held mode: not news (see gestures.ts).)
        if (e.type === "focusin" && focusIsQuiet()) {
            return;
        }
        const key = (e as KeyboardEvent).key;
        // (Up or down in a text field: whether its caret is on its first, or last, visual line.)
        const edge = e.type === "keydown" ? caretAtEdge(el, key) : undefined;
        // (`prevent` lists keys, `"Enter"`, or chords, `"Alt+KeyA"`: what the key makes with
        // Alt depends on the layout; `"ArrowUp@edge"`: only with the caret on that edge.)
        const listed =
            Array.isArray(handler.prevent) &&
            key !== undefined &&
            (handler.prevent.includes(key) || handler.prevent.includes(chordOf(e as KeyboardEvent)) || (edge === true && handler.prevent.includes(`${key}@edge`)));
        if (handler.prevent === true || listed) {
            if (!(handler.except && key !== undefined && handler.except.includes(chordOf(e as KeyboardEvent)))) {
                e.preventDefault();
            }
        }
        if (handler.stop) {
            e.stopPropagation();
        }
        const data = eventData(e, el);
        if (edge !== undefined) data.edge = edge;
        // (`at`: the nearest `data-at` of the handler's own boundary; not one a component inside it
        // marked, in a boundary of its own.)
        const root = el.getRootNode();
        for (const n of e.composedPath()) {
            if (n === el) {
                break;
            }
            if ((n as Node).getRootNode?.() !== root) continue;
            const at = (n as Element).getAttribute?.("data-at");
            if (at !== null && at !== undefined) {
                data.at = at;
                break;
            }
        }
        if (handler.rects) {
            data.rects = snapshot(rec);
        }
        const m = e as MouseEvent;
        if (typeof m.clientX === "number") {
            const o = rec.host.getBoundingClientRect();
            data.px = Math.round(m.clientX - o.left);
            data.py = Math.round(m.clientY - o.top);
        }
        this.host.event(rec.inst, rec.id, handler.id, data);
    };

    private keep(el: Element, rec: Rec, tag: string): void {
        const kept = this.host.overlayOf(rec.inst)[rec.address]?.keep?.[tag];
        // (Once it is laid out: scroll positions need the box.)
        if (kept) {
            requestAnimationFrame(() => {
                if (kept.open !== undefined && el instanceof HTMLDetailsElement) {
                    el.open = kept.open;
                }
                if (kept.top !== undefined) {
                    el.scrollTop = kept.top;
                }
                if (kept.left !== undefined) {
                    el.scrollLeft = kept.left;
                }
            });
        }
        const record = () => {
            const entry = this.host.overlayOf(rec.inst)[rec.address] ?? {};
            const value =
                el instanceof HTMLDetailsElement ? { open: el.open } : { top: el.scrollTop, left: el.scrollLeft };
            this.host.keep(rec.inst, rec.address, { ...entry, keep: { ...entry.keep, [tag]: value } });
        };
        let timer: ReturnType<typeof setTimeout> | undefined;
        el.addEventListener(el instanceof HTMLDetailsElement ? "toggle" : "scroll", () => {
            clearTimeout(timer);
            timer = setTimeout(record, 150);
        });
    }
}

function memoKeyOf(v: VNode): string | null {
    if (v === null || typeof v === "string" || "b" in v) {
        return null;
    }
    return "s" in v ? v.s : (v.m ?? null);
}

function keyOf(v: VNode): string | null {
    if (v === null || typeof v === "string") {
        return null;
    }
    if ("b" in v) {
        return `b:${v.b}`;
    }
    if ("s" in v) {
        return `m:${v.s}`;
    }
    return v.k === undefined ? null : `k:${v.k}`;
}

function compatible(a: VNode, b: VNode): boolean {
    if (typeof a === "string" || typeof b === "string") {
        return typeof a === typeof b;
    }
    if (a === null || b === null) {
        return false;
    }
    if ("b" in a || "b" in b) {
        return "b" in a && "b" in b && a.b === b.b;
    }
    if ("s" in a || "s" in b) {
        return false;
    }
    return a.t === b.t && (a.t !== "buche-native" || a.p?.kind === b.p?.kind);
}

function allowedAttr(name: string): boolean {
    const n = name.toLowerCase();
    return ATTR_NAME.test(name) && !n.startsWith("on") && !BLOCKED_ATTRS.has(n);
}

function sameValue(a: unknown, b: unknown): boolean {
    return a === b || (typeof a === "object" && typeof b === "object" && JSON.stringify(a) === JSON.stringify(b));
}

function setStyle(el: HTMLElement, old: unknown, value: unknown): void {
    if (typeof value === "string" || value === null || value === undefined) {
        if (value) {
            el.setAttribute("style", value);
        } else {
            el.removeAttribute("style");
        }
        return;
    }
    if (typeof old === "string") {
        el.removeAttribute("style");
    }
    const prev = typeof old === "object" && old !== null ? (old as Record<string, unknown>) : {};
    const next = value as Record<string, unknown>;
    const set = (k: string, v: unknown) => {
        const prop = k.includes("-") ? k : k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
        if (v === null || v === undefined || v === false) {
            el.style.removeProperty(prop);
        } else {
            el.style.setProperty(prop, String(v));
        }
    };
    for (const k of Object.keys(prev)) {
        if (!(k in next)) {
            set(k, null);
        }
    }
    for (const [k, v] of Object.entries(next)) {
        if (prev[k] !== v) {
            set(k, v);
        }
    }
}

/** For ArrowUp (ArrowDown) in a text field: whether its caret is on its first (last) visual line,
 *  wrapped lines counted (a one-line field: always). Measured on a hidden copy of the field's
 *  text, laid out as it is, up to the caret. */
let mirror: HTMLDivElement | null = null;
function caretAtEdge(el: Element, key: string): boolean | undefined {
    if (key !== "ArrowUp" && key !== "ArrowDown") return undefined;
    if (el instanceof HTMLInputElement) return true;
    if (!(el instanceof HTMLTextAreaElement)) return undefined;
    const up = key === "ArrowUp";
    const pos = up ? el.selectionStart : el.selectionEnd;
    const v = el.value;
    // (No line break that way, and short: no need to measure.)
    if (!v.includes("\n") && v.length < 20) return true;
    const cs = getComputedStyle(el);
    if (!mirror) {
        mirror = document.createElement("div");
        mirror.setAttribute("aria-hidden", "true");
        Object.assign(mirror.style, { position: "absolute", visibility: "hidden", top: "0", left: "-10000px", height: "auto", overflow: "hidden", padding: "0", border: "0", boxSizing: "content-box" });
        document.body.append(mirror);
    }
    const width = el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    Object.assign(mirror.style, {
        width: `${Math.max(1, width)}px`,
        font: cs.font,
        letterSpacing: cs.letterSpacing,
        wordSpacing: cs.wordSpacing,
        tabSize: cs.tabSize,
        textIndent: cs.textIndent,
        textTransform: cs.textTransform,
        lineHeight: cs.lineHeight,
        whiteSpace: cs.whiteSpace,
        overflowWrap: cs.overflowWrap,
        wordBreak: cs.wordBreak,
    });
    const topAt = (n: number): number => {
        const mark = document.createElement("span");
        mark.textContent = "\u200b";
        mirror!.replaceChildren(v.slice(0, n), mark);
        return mark.offsetTop;
    };
    const at = topAt(pos);
    const edge = up ? at <= topAt(0) : at >= topAt(v.length);
    mirror.replaceChildren();
    return edge;
}

function eventData(e: Event, el: Element): EventData {
    const d: EventData = { type: e.type, time: Math.round(e.timeStamp / 16) * 16 };
    const k = e as KeyboardEvent;
    if (k.key !== undefined) {
        Object.assign(d, { key: k.key, code: k.code, repeat: k.repeat });
    }
    if ("altKey" in e) {
        Object.assign(d, { altKey: k.altKey, ctrlKey: k.ctrlKey, metaKey: k.metaKey, shiftKey: k.shiftKey });
    }
    const m = e as MouseEvent;
    if (typeof m.clientX === "number") {
        const r = el.getBoundingClientRect();
        Object.assign(d, { button: m.button, buttons: m.buttons, x: Math.round(m.clientX - r.left), y: Math.round(m.clientY - r.top) });
    }
    const w = e as WheelEvent;
    if (typeof w.deltaY === "number") {
        Object.assign(d, { deltaX: w.deltaX, deltaY: w.deltaY, deltaMode: w.deltaMode });
    }
    const f = el as HTMLInputElement & HTMLSelectElement;
    if (typeof f.value === "string" && (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement)) {
        d.value = f.value;
        if (el instanceof HTMLInputElement) {
            d.checked = f.checked;
        }
        if (el instanceof HTMLSelectElement) {
            d.selectedIndex = f.selectedIndex;
        }
        if (el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && typeof el.selectionStart === "number")) {
            d.selStart = (el as HTMLTextAreaElement).selectionStart ?? undefined;
            d.selEnd = (el as HTMLTextAreaElement).selectionEnd ?? undefined;
        }
    }
    if ("data" in e) {
        d.data = (e as InputEvent).data;
    }
    const c = (e as ClipboardEvent).clipboardData;
    if (c && e.type === "paste") {
        d.data = c.getData("text/plain");
    }
    return d;
}

const nativeInsertBefore = Node.prototype.insertBefore;

/** Move a node, keeping what's in it alive (focus included) where `moveBefore` exists. */
function move(parent: Node, node: Node, before: Node | null): void {
    const p = parent as Node & { moveBefore?: (n: Node, ref: Node | null) => void };
    if (p.moveBefore && node.isConnected && parent.isConnected) {
        const a = document.activeElement;
        try {
            p.moveBefore(node, before);
            // (Chrome: a focused field moved stops taking text until focused again.)
            if (a instanceof HTMLElement && node.contains(a) && (a instanceof HTMLInputElement || a instanceof HTMLTextAreaElement)) {
                const [s, e] = [a.selectionStart, a.selectionEnd];
                a.blur();
                a.focus({ preventScroll: true });
                try {
                    a.setSelectionRange(s, e);
                } catch {
                    // (no caret)
                }
            }
            return;
        } catch {
            // (falls back)
        }
    }
    nativeInsertBefore.call(parent, node, before);
}
