// What every frame component's document starts with (natives/frame.ts puts it first in its
// <head>): `window.buche`, the frame's side of the native, over postMessage with the page.
//
// It is serialized (`prelude.toString()`) and runs in the frame: nothing from outside the
// function may be used in it.

/* eslint-disable */
export function prelude(): void {
    const w = window as any;
    const parent = window.parent;
    const post = (m: any) => parent.postMessage({ __buche: 1, ...m }, "*");
    let keys: { chords: string[]; hold: string[]; all: boolean } = { chords: [], hold: [], all: false };
    let held: string[] | null = null;
    let blurred: HTMLElement | null = null;
    const subscribers = new Set<(node: any, b: any) => void>();
    const fire = (name: string, detail: any) => window.dispatchEvent(new CustomEvent(name, { detail }));

    const buche: any = {
        node: undefined,
        local: null,
        ended: false,
        info: { width: 0, height: 0, fill: false, maxHeight: 0 },
        /** `fn(node, buche)` now (if there is a node yet) and whenever the node changes. */
        subscribe(fn: (node: any, b: any) => void) {
            subscribers.add(fn);
            if (buche.node !== undefined) fn(buche.node, buche);
            return () => subscribers.delete(fn);
        },
        /** A JSON Patch, relative to the node. */
        update(patch: any) {
            post({ t: "commit", patch });
        },
        /** One value, at a path (a pointer, "/a/b", or an array of keys) under the node. */
        set(path: any, value: any) {
            const tokens = Array.isArray(path) ? path.map(String) : String(path).startsWith("/") ? String(path).slice(1).split("/").map((s: string) => s.replace(/~1/g, "/").replace(/~0/g, "~")) : [String(path)];
            let at = buche.node;
            for (const k of tokens) at = at == null ? undefined : at[k];
            const pointer = "/" + tokens.map((k: string) => k.replace(/~/g, "~0").replace(/\//g, "~1")).join("/");
            buche.update([{ op: at === undefined ? "add" : "replace", path: pointer, value }]);
        },
        /** A message to the process. */
        send(message: any) {
            post({ t: "commit", message });
        },
        /** The node's ephemeral, page-side value (kept with the view, never sent to the process). */
        setLocal(value: any) {
            buche.local = value;
            post({ t: "commit", local: value });
        },
    };
    w.buche = buche;

    window.addEventListener("message", (e) => {
        if (e.source !== parent) return;
        const m = e.data;
        if (!m || m.__buche !== 1) return;
        if (m.t === "keys") {
            keys = m.keys;
        }
        if (m.theme) {
            // (buche's theme variables, and its color scheme (a transparent frame needs the page's).)
            let style = document.getElementById("buche-theme");
            if (!style) {
                style = document.createElement("style");
                style.id = "buche-theme";
                (document.head || document.documentElement).prepend(style);
            }
            // (And defaults, weaker than anything the document says: `:where`.)
            style.textContent = `:root { color-scheme: ${m.theme.colorScheme}; ${m.theme.vars} }
:where(html, body) { margin: 0; } :where(body) { display: flow-root; color: var(--bu-fg); font: var(--bu-size) var(--bu-font-mono); }
:where(:root[data-buche-fill], :root[data-buche-fill] body) { height: 100%; }`;
        }
        if ("info" in m) {
            buche.info = m.info;
            document.documentElement.toggleAttribute("data-buche-fill", !!m.info.fill);
            fire("buche-info", m.info);
        }
        if ("ended" in m && m.ended !== buche.ended) {
            buche.ended = !!m.ended;
            document.documentElement.toggleAttribute("data-buche-ended", buche.ended);
            // (Its process done: what plays stops (a frozen frame can't be reached to stop it). A
            // page can play it again, on buche-status.)
            if (buche.ended) for (const v of document.querySelectorAll("video, audio")) (v as HTMLMediaElement).pause();
            fire("buche-status", { ended: buche.ended });
        }
        if ("local" in m) {
            buche.local = m.local;
        }
        if ("node" in m) {
            buche.node = m.node;
            for (const fn of subscribers) {
                try {
                    fn(m.node, buche);
                } catch (err) {
                    console.error(err);
                }
            }
            fire("buche-node", m.node);
        }
    });

    // ── Keys: buche's own (its shortcuts) go to the page, as if typed there ──
    const chordOf = (e: KeyboardEvent) => [e.shiftKey && "Shift", e.altKey && "Alt", e.ctrlKey && "Ctrl", e.metaKey && "Meta", e.code].filter(Boolean).join("+");
    const onKey = (e: KeyboardEvent) => {
        const chord = chordOf(e);
        const starts = e.type === "keydown" && !e.repeat && keys.hold.includes(chord);
        if (starts) {
            held = chord.split("+").slice(0, -1).map((m) => (m === "Ctrl" ? "Control" : m));
            // (Out of any text field: a dead key would compose into it, cancelled or not.)
            const a = document.activeElement as HTMLElement | null;
            if (a && (a.tagName === "INPUT" || a.tagName === "TEXTAREA" || a.isContentEditable)) {
                a.blur();
                blurred = a;
            }
        }
        const holding = !!held;
        if (held && e.type === "keyup" && held.includes(e.key)) {
            held = null;
            // (Back to that field, if nothing took the focus since.)
            const field = blurred;
            blurred = null;
            if (field?.isConnected && (!document.activeElement || document.activeElement === document.body)) field.focus();
        }
        if (!(keys.all || holding || starts || (e.type === "keydown" && keys.chords.includes(chord)))) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        const { key, code, altKey, ctrlKey, metaKey, shiftKey, repeat } = e;
        post({ t: "key", type: e.type, init: { key, code, altKey, ctrlKey, metaKey, shiftKey, repeat } });
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("keyup", onKey, true);

    // ── Focus: coming into the frame, to what wants it ──
    let last: Element | null = null;
    document.addEventListener("focusin", (e) => {
        last = e.target as Element;
    });
    window.addEventListener("focus", () => {
        // (The page is told: it hears nothing of it otherwise.)
        post({ t: "focus" });
        if (document.activeElement && document.activeElement !== document.body) return;
        const target = (typeof buche.focusTarget === "function" && buche.focusTarget()) || document.querySelector("[autofocus]") || (last && last.isConnected ? last : null);
        (target as HTMLElement | null)?.focus?.();
    });

    // ── Height: the body's, for a content-sized frame ──
    let reported = -1;
    const measure = () => {
        if (!document.body) return;
        // (In the document, not the viewport: scrolled (focusing scrolls to what's focused), its
        // bottom is still where it is.)
        const r = document.body.getBoundingClientRect();
        const h = Math.ceil(r.bottom + window.scrollY + parseFloat(getComputedStyle(document.body).marginBottom || "0"));
        if (h !== reported) {
            reported = h;
            post({ t: "height", h });
        }
    };
    const start = () => {
        new ResizeObserver(measure).observe(document.body);
        measure();
    };
    // (Ready at once: the node may come before the frame's own scripts run; they get it as they
    // subscribe.)
    post({ t: "ready" });
    if (document.body) start();
    else document.addEventListener("DOMContentLoaded", start);
}
