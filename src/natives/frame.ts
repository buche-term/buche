// `frame`: a frame component, a native drawing a program's own document in a sandboxed iframe:
// anything goes in it (libraries, the DOM, canvas, timers), and nothing of it reaches the page.
//
// A process defines one with `{"type": "components", "components": {name: {"frame": html}}}`: its
// scope's directory gets a small confined component by that name (core/frames.ts) that draws
// `{t: "buche-native", p: {kind: "frame", data: {component, node, local, ended}}}`; the
// document comes from the host (`api.source`), by name, in the drawing boundary's scope.
//
// The frame: `sandbox="allow-scripts"` (an opaque origin: no access to the page, its storage or
// cookies), a policy with no network (only what it is, inline, and `blob:`/`data:`), the prelude
// (`window.buche`, natives/prelude.ts) first, buche's theme variables. Between the two, over
// postMessage, checked by source:
//
//   frame -> page   {t: "ready"}, {t: "commit", patch?, message?, local?}, {t: "height", h},
//                   {t: "key", type, init}
//   page -> frame   {node?, local?, ended?, info?}, {t: "keys", keys}
//
// Keys: a frame keeps the keys typed in it from the page, so buche's shortcuts would go dead in
// it. The page tells it which chords its `keys` elements want (gestures.ts: the summary, again
// as it changes); the frame hands those over, and they are dispatched on the frame's element, as
// if typed there. Taken only while the frame has the focus, from a real keystroke (the page's
// user activation): a frame can't drive buche on its own.

import type { Json } from "../core/types.ts";
import type { FrameSource, Native, NativeApi } from "../host/dom.ts";
import { prelude } from "./prelude.ts";

/** The tallest a content-sized frame gets (px): past it, it scrolls. */
const MAX_HEIGHT = 4000;

const POLICY = [
    "default-src 'none'",
    "script-src 'unsafe-inline' 'unsafe-eval' blob: data:",
    "style-src 'unsafe-inline' blob: data:",
    "img-src blob: data:",
    "font-src blob: data:",
    "media-src blob: data:",
    "worker-src blob: data:",
    "connect-src blob: data:",
    "frame-src blob: data:",
    "form-action 'none'",
    "base-uri 'none'",
].join("; ");

// (Content-sized up to what an inline terminal gets: `--pty-max-rows` lines (24), and no more than
// its container leaves (`100cqh`, less two lines); past it, the frame scrolls. Filling its box
// where buche gives it one (`--buche-fill: 1`, a pane).)
const SHEET = `
:host { display: block; --frame-line: round(calc(var(--bu-size, 13px) * 1.25), 1px); }
iframe { display: block; width: 100%; border: 0; height: var(--frame-h, 0px); background: transparent; color-scheme: inherit;
    max-height: min(calc(var(--pty-max-rows, 24) * var(--frame-line)), calc(100cqh - 2 * var(--frame-line))); }
.missing { color: var(--bu-err); font: var(--bu-size) var(--bu-font-mono); padding: 2px 4px; }
@container style(--buche-fill: 1) {
    :host, iframe { height: 100%; max-height: none; }
}
`;

/** The frame's document: its policy, buche's theme, the prelude, then its own. */
export function frameDocument(html: string, theme: string, colorScheme: string): string {
    const script = `(${prelude.toString()})();`.replace(/<\/script/gi, "<\\/script");
    return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${POLICY}">
<style>:root { color-scheme: ${colorScheme}; background: transparent; ${theme} }
html, body { margin: 0; }
body { display: flow-root; color: var(--bu-fg); font: var(--bu-size) var(--bu-font-mono); }
:root[data-buche-fill], :root[data-buche-fill] body { height: 100%; }</style>
<script>${script}</script>
</head><body>${html}</body></html>`;
}

/** buche's theme variables (`--bu-*`), as they are at `el`. */
function themeAt(el: Element): string {
    const cs = getComputedStyle(el);
    const out: string[] = [];
    for (let i = 0; i < cs.length; i++) {
        const name = cs[i];
        if (name.startsWith("--bu-")) out.push(`${name}: ${cs.getPropertyValue(name).trim().replace(/[<>]/g, "")};`);
    }
    return out.join(" ");
}

interface Data {
    component?: string;
    node?: Json;
    local?: Json;
    ended?: boolean;
}

export function frame(container: HTMLElement, api: NativeApi): Native {
    const shadow = container.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    style.textContent = SHEET;
    shadow.append(style);
    container.style.height = "100%";

    let iframe: HTMLIFrameElement | null = null;
    let name: string | undefined;
    /** The document it was made with (defined again: made again): html, or a library's URL. */
    let made: FrameSource | undefined;
    let gone = false;
    let data: Data = {};
    let fill = false;
    const sent = { node: "", local: "", ended: undefined as boolean | undefined };

    const post = (m: Record<string, unknown>) => iframe?.contentWindow?.postMessage({ __buche: 1, ...m }, "*");
    /** What the frame is told of its box: its size, whether it fills it (a pane), and the most it
     *  may take content-sized (`maxHeight`, px; 0 when filling). */
    const info = () => {
        const r = container.getBoundingClientRect();
        fill = getComputedStyle(container).getPropertyValue("--buche-fill").trim() === "1";
        const max = iframe ? parseFloat(getComputedStyle(iframe).maxHeight) : NaN;
        return { width: Math.round(r.width), height: Math.round(r.height), fill, maxHeight: fill || !Number.isFinite(max) ? 0 : Math.floor(max) };
    };
    let sentInfo = "";
    /** What changed since it was last sent (`all`: everything, to a frame that just started). */
    const sync = (all: boolean) => {
        const m: Record<string, unknown> = {};
        const node = JSON.stringify(data.node ?? null);
        const local = JSON.stringify(data.local ?? null);
        if (all || local !== sent.local) m.local = data.local ?? null;
        if (all || !!data.ended !== sent.ended) m.ended = !!data.ended;
        if (all || node !== sent.node) m.node = data.node ?? null;
        if (all) {
            m.info = info();
            sentInfo = JSON.stringify(m.info);
            // (buche's theme: a library's document has it from here, not inline.)
            m.theme = { vars: themeAt(container), colorScheme: getComputedStyle(container).colorScheme || "normal" };
        }
        if (Object.keys(m).length) post(m);
        sent.node = node;
        sent.local = local;
        sent.ended = !!data.ended;
    };

    const onMessage = (e: MessageEvent) => {
        if (!iframe || e.source !== iframe.contentWindow) return;
        const m = e.data;
        if (!m || typeof m !== "object" || m.__buche !== 1) return;
        switch (m.t) {
            case "ready":
                post({ t: "keys", keys: api.keys.summary() });
                sync(true);
                break;
            case "commit": {
                const change: { patch?: Json; message?: Json; local?: Json } = {};
                if (m.patch !== undefined) change.patch = m.patch;
                if (m.message !== undefined && !data.ended) change.message = m.message;
                if (m.local !== undefined) change.local = m.local;
                if (Object.keys(change).length) api.commit(change);
                break;
            }
            case "height": {
                const h = Math.max(0, Math.min(MAX_HEIGHT, Number(m.h) || 0));
                container.style.setProperty("--frame-h", `${h}px`);
                break;
            }
            case "focus": {
                // (The focus came into the frame: the page hears no `focusin` for that (the frame's
                // document has it), so one from the iframe, as if: what's around it (carreau: its
                // pane, its tab) follows. Only if it is so.)
                if (shadow.activeElement === iframe) iframe.dispatchEvent(new FocusEvent("focusin", { bubbles: true, composed: true }));
                break;
            }
            case "key": {
                // (Only a keystroke the user made, in this frame, as it has the focus.)
                const active = (navigator as Navigator & { userActivation?: { isActive: boolean } }).userActivation?.isActive ?? true;
                if (shadow.activeElement !== iframe || !active || (m.type !== "keydown" && m.type !== "keyup")) return;
                const init = m.init ?? {};
                api.keys.inject(container, m.type, {
                    key: String(init.key ?? ""),
                    code: String(init.code ?? ""),
                    altKey: !!init.altKey,
                    ctrlKey: !!init.ctrlKey,
                    metaKey: !!init.metaKey,
                    shiftKey: !!init.shiftKey,
                    repeat: !!init.repeat,
                });
                break;
            }
        }
    };
    window.addEventListener("message", onMessage);
    const unwatch = api.keys.watch((keys) => post({ t: "keys", keys }));
    /** Its box, told again if it changed. */
    const sendInfo = () => {
        const i = info();
        const text = JSON.stringify(i);
        if (text !== sentInfo) {
            sentInfo = text;
            post({ info: i });
        }
    };
    const resize = new ResizeObserver(sendInfo);
    resize.observe(container);
    // (Its cap follows the stream it's in, which the container's own size doesn't tell.)
    window.addEventListener("resize", sendInfo);

    const mount = (component: string) => {
        if (gone || component !== name) return;
        // (Its theme is read where it is: once it's in the page.)
        if (!container.isConnected) {
            requestAnimationFrame(() => mount(component));
            return;
        }
        iframe?.remove();
        iframe = null;
        shadow.querySelector(".missing")?.remove();
        const html = made;
        if (html === undefined) {
            const div = document.createElement("div");
            div.className = "missing";
            div.textContent = `no frame component ${component}`;
            shadow.append(div);
            return;
        }
        iframe = document.createElement("iframe");
        iframe.setAttribute("sandbox", "allow-scripts");
        iframe.setAttribute("referrerpolicy", "no-referrer");
        iframe.setAttribute("allow", "");
        iframe.title = component;
        if (typeof html === "string") {
            iframe.srcdoc = frameDocument(html, themeAt(container), getComputedStyle(container).colorScheme || "normal");
        } else {
            // (A library's document, at its scope's root: its policy and the prelude come with it.)
            iframe.style.colorScheme = getComputedStyle(container).colorScheme || "normal";
            iframe.src = html.src;
        }
        shadow.append(iframe);
    };

    return {
        update(raw) {
            data = (raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}) as Data;
            const component = String(data.component ?? "");
            const html = api.source(component);
            if (component !== name || JSON.stringify(html) !== JSON.stringify(made)) {
                name = component;
                made = html;
                mount(component);
                return; // (It says when it's ready: then it gets everything.)
            }
            sync(false);
        },
        destroy() {
            gone = true;
            window.removeEventListener("message", onMessage);
            window.removeEventListener("resize", sendInfo);
            unwatch();
            resize.disconnect();
            iframe?.remove();
            iframe = null;
        },
    };
}
