// `webpage`: a web page, embedded (`buche:webpage`, src/components/webpage, hands it `{url}`).
// It's the web's, not buche's: it reaches nothing of the interface, and the interface nothing of
// it, but for buche's own key bindings (as a frame component's: natives/frame.ts), which it hands
// over when typed in it.
//
// In Electron, a `<webview>`: a process of its own, in a session of its own (`persist:buche-web`:
// no permissions granted), whose guest preload (electron/webview-preload.cjs) only forwards
// those keys. It loads http(s) pages only (electron/main.ts). A link clicked in it loads in it;
// a middle click or a Mod+click, or a link to a new window, asks the main process, which hands
// it here (`bucheBridge.webview.onOpen`): it's announced as any link is (host/links.ts), as a
// background tab (or not: a new window's), by the cell this is in. Its title and where it is
// are announced as `buche-webpage` events (`detail: {title?, url?, icon?}`): the window names its
// own webpages' tabs; and told to the program as `{webpage: "page", url, title, icon}`.
//
// Elsewhere (buche in a browser), an iframe: sandboxed, with no say about links, its title, or
// keys (and many sites refuse to be framed).
//
// Wired (`wire: true`; Electron only): the page reaches the network through its program alone.
// Its webview is in a session of its own whose every http(s) request the main process hands
// here (electron/main.ts); each is told to the program, `{webpage: "fetch", id, url, method,
// headers, body?}` (`headers`: [name, value] pairs; `body`: base64), and the program answers in
// its state, `responses: {<id>: {status, headers, body?} | {error}}`; once handed over, the
// answers are acknowledged, `{webpage: "got", ids}`, for the program to drop them. Links to new
// windows aren't opened as tabs but told, `{webpage: "open", url, disposition}`: the program
// says where to go (its `url`). So the program can be elsewhere (a remote shell's: its
// `localhost`), and a stage of a pipeline can see, answer or change what the page asks for.

import type { Json } from "../core/types.ts";
import type { Native, NativeApi } from "../host/dom.ts";
import { announceOpen, webUrl } from "../host/links.ts";

interface WebviewBridge {
    /** Links the main process was asked to open from a webview: by its contents' id. */
    onOpen(fn: (m: { id: number; url: string; disposition: string }) => void): () => void;
    /** An image, by URL, fetched in the webpages' session (a favicon). */
    favicon(url: string, partition?: string | null): Promise<{ mimetype: string; base64: string } | null>;
    /** A wire's session, claimed (electron/main.ts), or null; released when done. */
    wire(): Promise<string | null>;
    unwire(partition: string): void;
    /** The requests of wired pages' (all of this window's: by partition). */
    onRequest(fn: (r: WireRequest) => void): () => void;
    respond(partition: string, id: string, r: WireResponse): void;
}

interface WireRequest {
    partition: string;
    id: string;
    url: string;
    method: string;
    headers: [string, string][];
    body?: string;
}
type WireResponse = { status?: unknown; headers?: unknown; body?: unknown; error?: string };

/** A tab's icon (styled.ts's `Icon`), from a favicon. */
export type FaviconIcon = { type: "image"; mimetype: string; data: string; encoding?: "base64" };

type Webview = HTMLElement & {
    src: string;
    canGoBack(): boolean;
    canGoForward(): boolean;
    goBack(): void;
    goForward(): void;
    getURL(): string;
    getWebContentsId(): number;
    send(channel: string, ...args: unknown[]): void;
};

const SHEET = `
:host { display: flex; flex-direction: column; height: min(70vh, 640px); }
webview, iframe { display: flex; flex: 1 1 auto; min-height: 0; width: 100%; border: 0; background: white; }
.bar { flex: none; display: flex; align-items: center; gap: 4px; padding: 4px 6px; background: var(--bu-bg-alt); border-bottom: 1px solid var(--bu-border-strong); }
.bar[hidden] { display: none; }
.bar button { flex: none; width: 24px; height: 24px; padding: 0; border: none; border-radius: 4px; background: none; color: var(--bu-fg); font: 15px/24px var(--bu-font-sans); cursor: pointer; }
.bar button:hover:not(:disabled) { background: color-mix(in srgb, var(--bu-fg) 12%, transparent); }
.bar button:disabled { color: var(--bu-faint); cursor: default; }
.bar input { flex: 1 1 auto; min-width: 0; height: 24px; box-sizing: border-box; padding: 0 8px; border: 1px solid var(--bu-border-strong); border-radius: 12px;
    background: var(--bu-bg); color: var(--bu-fg-strong); font: calc(var(--bu-size) + 1px) var(--bu-font-sans); outline: none; }
.bar input:focus { border-color: var(--bu-accent); box-shadow: 0 0 0 2px color-mix(in srgb, var(--bu-accent) 25%, transparent); }
.bad { color: var(--bu-err); font: var(--bu-size) var(--bu-font-mono); padding: 2px 4px; }
@container style(--buche-fill: 1) {
    :host { height: 100%; }
}
`;

/** An image in a `data:` URL, base64 (a favicon given inline); null if it isn't one. */
function dataImage(u: string): { mimetype: string; base64: string } | null {
    const m = /^data:(image\/[\w.+-]+)(;base64)?,(.*)$/s.exec(u);
    if (!m) return null;
    try {
        const bytes = m[2] ? null : new TextEncoder().encode(decodeURIComponent(m[3]!));
        return { mimetype: m[1]!, base64: bytes ? btoa(String.fromCharCode(...bytes)) : m[3]! };
    } catch {
        return null;
    }
}

/** What's typed in the address bar, as a URL: `example.com` is https's, `localhost:8000` and
 *  addresses by number, http's. Null if it isn't a web address. */
export function addressOf(text: string): string | null {
    const t = text.trim();
    if (!t || /\s/.test(t)) return null;
    if (/^[a-z][\w+.-]*:\/\//i.test(t)) return webUrl(t);
    const local = /^(localhost|\d{1,3}(\.\d{1,3}){3}|\[[\da-f:]+\])(:\d+)?(\/|$)/i.test(t);
    return webUrl(`${local ? "http" : "https"}://${t}`);
}

const IS_MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

const bridge = () => (window as unknown as { bucheBridge?: { webview?: WebviewBridge } }).bucheBridge?.webview;

export function webpage(container: HTMLElement, api: NativeApi): Native {
    const shadow = container.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    style.textContent = SHEET;
    shadow.append(style);

    const wb = bridge();
    let view: Webview | HTMLIFrameElement | null = null;

    // ── The address bar (Mod+L): back, forward, where it is; Enter goes, Escape leaves ──
    const bar = document.createElement("div");
    bar.className = "bar";
    bar.hidden = true;
    const button = (text: string, title: string, go: () => void) => {
        const b = document.createElement("button");
        b.textContent = text;
        b.title = title;
        b.tabIndex = -1;
        b.addEventListener("click", go);
        return b;
    };
    const back = button("‹", `Back (${IS_MAC ? "⌘←" : "Ctrl+←"})`, () => history("back"));
    const forward = button("›", `Forward (${IS_MAC ? "⌘→" : "Ctrl+→"})`, () => history("forward"));
    const field = document.createElement("input");
    field.spellcheck = false;
    field.autocomplete = "off";
    field.placeholder = "Address";
    // (Cmd+Left/Right move in the text here, not between tabs.)
    const mod = IS_MAC ? "Meta" : "Ctrl";
    field.setAttribute("data-own-keys", [`${mod}+ArrowLeft`, `${mod}+ArrowRight`, `Shift+${mod}+ArrowLeft`, `Shift+${mod}+ArrowRight`].join(" "));
    bar.append(back, forward, field);
    if (!wb) {
        back.hidden = true;
        forward.hidden = true;
    }
    shadow.append(bar);

    const refreshButtons = () => {
        const wv = wb ? (view as Webview | null) : null;
        try {
            back.disabled = !wv?.canGoBack();
            forward.disabled = !wv?.canGoForward();
        } catch {
            back.disabled = forward.disabled = true;
        }
    };
    function history(way: "back" | "forward"): void {
        const wv = wb ? (view as Webview | null) : null;
        try {
            if (way === "back" ? wv?.canGoBack() : wv?.canGoForward()) way === "back" ? wv!.goBack() : wv!.goForward();
        } catch {}
    }
    function openBar(): void {
        refreshButtons();
        bar.hidden = false;
        field.value = at;
        field.focus();
        field.select();
    }
    function closeBar(refocus: boolean): void {
        if (bar.hidden) return;
        bar.hidden = true;
        if (refocus) view?.focus();
    }
    field.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
            e.preventDefault();
            const url = addressOf(field.value);
            if (!url) {
                field.select();
                return;
            }
            closeBar(true);
            go(url);
        } else if (e.key === "Escape") {
            e.preventDefault();
            closeBar(true);
        }
    });
    // (Its focus gone elsewhere: it goes.)
    bar.addEventListener("focusout", (e) => {
        const to = e.relatedTarget as Node | null;
        if (!to || !bar.contains(to)) closeBar(false);
    });
    // (In the bar, or anywhere in here but the page: Mod+L, and history on Mod+Left/Right
    // (out of the field).)
    shadow.addEventListener("keydown", (e) => {
        const k = e as KeyboardEvent;
        if (!(IS_MAC ? k.metaKey : k.ctrlKey) || k.altKey || k.shiftKey) return;
        if (k.code === "KeyL") {
            k.preventDefault();
            openBar();
        }
    });
    /** Load `url` here. */
    function go(url: string): void {
        at = url;
        if (wb) (view as Webview).src = url;
        else if (view) (view as HTMLIFrameElement).src = url;
        announce({ url });
    }
    /** The URL the node said last (a new one loads), and where the page is now. */
    let asked = "";
    let at = "";
    const cleanups: (() => void)[] = [];
    /** What the page is (where, its title, its icon), as last told. */
    const page: { url: string; title: string | null; icon: FaviconIcon | null } = { url: "", title: null, icon: null };
    let told = "";
    let ended = false;
    /** Wired: whether, its session (once claimed), its requests waiting for the program's answer
     *  (by the id the program is told: theirs in the session), and the answers acknowledged. */
    let wired: boolean | null = null;
    let partition: string | null = null;
    let gone = false;
    let made = false;
    /** Why there's no wire (shown). */
    let problem: string | null = null;
    const tag = Math.random().toString(36).slice(2, 8);
    const waiting = new Map<string, string>();
    const acked = new Set<string>();
    /** The page went somewhere, has a title or an icon: announced to the window (its own tabs:
     *  src/page/main.ts), and told to the program, `{webpage: "page", url, title, icon}` (its tab
     *  is its to name). */
    const announce = (detail: { title?: string; url?: string; icon?: FaviconIcon | null }) => {
        container.dispatchEvent(new CustomEvent("buche-webpage", { detail, bubbles: true, composed: true }));
        if (detail.url !== undefined && detail.url !== page.url) {
            page.url = detail.url;
            page.title = null;
        }
        if (detail.title) page.title = detail.title;
        if (detail.icon !== undefined) page.icon = detail.icon;
        const message = { webpage: "page", ...page };
        const text = JSON.stringify(message);
        if (text === told || ended) return;
        told = text;
        api.commit({ message: message as unknown as Json });
    };

    function make(url: string): void {
        if (wired) {
            if (!wb) return bad((problem = "a wired webpage needs buche's own window (Electron)"));
            void wb.wire().then((p) => {
                if (gone) return p && wb.unwire(p);
                if (!p) return bad((problem = "no wire to be had"));
                partition = p;
                cleanups.push(wb.onRequest(request), () => wb.unwire(p));
                makeView(at || url);
            });
            at = url;
            return;
        }
        makeView(url);
    }

    /** A request of the wired page's: to the program (or, it being done, refused). */
    function request(r: WireRequest): void {
        if (r.partition !== partition || !wb) return;
        if (ended) return wb.respond(r.partition, r.id, { error: "buche: the program is done" });
        const id = `${tag}.${r.id}`;
        waiting.set(id, r.id);
        const message = { webpage: "fetch", id, url: r.url, method: r.method, headers: r.headers, ...(r.body ? { body: r.body } : {}) };
        api.commit({ message: message as unknown as Json });
    }

    /** The program's answers, in its state: handed over, acknowledged. */
    function answers(responses: unknown): void {
        if (!wb || !partition || !responses || typeof responses !== "object" || Array.isArray(responses)) return;
        const got: string[] = [];
        const here = new Set(Object.keys(responses));
        for (const id of [...acked]) if (!here.has(id)) acked.delete(id);
        for (const [id, r] of Object.entries(responses as Record<string, WireResponse>)) {
            if (acked.has(id)) continue;
            acked.add(id);
            got.push(id);
            const theirs = waiting.get(id);
            if (theirs === undefined) continue;
            waiting.delete(id);
            const ok = r && typeof r === "object";
            wb.respond(partition, theirs, ok ? (typeof r.error === "string" ? { error: r.error } : { status: r.status, headers: r.headers, body: r.body }) : { error: "buche: a bad answer" });
        }
        if (got.length && !ended) api.commit({ message: { webpage: "got", ids: got } });
    }

    function bad(text: string): void {
        shadow.querySelector(".bad")?.remove();
        const div = document.createElement("div");
        div.className = "bad";
        div.textContent = text;
        shadow.append(div);
    }

    function makeView(url: string): void {
        if (wb) {
            const wv = document.createElement("webview") as Webview;
            wv.setAttribute("partition", partition ?? "persist:buche-web");
            // (Popups reach the main process's handler, which opens them as tabs, never windows.)
            wv.setAttribute("allowpopups", "");
            wv.setAttribute("src", url);
            let ready = false;
            const sendKeys = () => ready && wv.send("buche-keys", api.keys.summary());
            wv.addEventListener("dom-ready", () => {
                ready = true;
                sendKeys();
            });
            cleanups.push(api.keys.watch(sendKeys));
            wv.addEventListener("page-title-updated", (e) => announce({ title: String((e as unknown as { title: string }).title) }));
            const moved = (e: Event) => {
                const url = String((e as unknown as { url: string }).url);
                if ((e as unknown as { isMainFrame?: boolean }).isMainFrame === false) return;
                at = url;
                if (!bar.hidden && shadow.activeElement !== field) field.value = url;
                refreshButtons();
                announce({ url });
            };
            // (Its favicon: the first that loads, as the tab's icon; the newest asked wins.)
            let iconAsked = 0;
            wv.addEventListener("page-favicon-updated", (e) => {
                const urls = ((e as unknown as { favicons?: string[] }).favicons ?? []).filter((u) => typeof u === "string");
                const mine = ++iconAsked;
                void (async () => {
                    for (const u of urls) {
                        const got = dataImage(u) ?? (u.startsWith("data:") ? null : await wb.favicon(u, partition).catch(() => null));
                        if (mine !== iconAsked) return;
                        if (got) return announce({ icon: { type: "image", mimetype: got.mimetype, data: got.base64, encoding: "base64" } });
                    }
                })();
            });
            wv.addEventListener("did-navigate", moved);
            wv.addEventListener("did-navigate-in-page", moved);
            wv.addEventListener("ipc-message", (e) => {
                const { channel, args } = e as unknown as { channel: string; args: unknown[] };
                // (Its own keys, typed in the page: the bar, history.)
                if (channel === "buche-nav") {
                    if (args[0] === "bar") openBar();
                    else if (args[0] === "back" || args[0] === "forward") history(args[0]);
                    return;
                }
                if (channel !== "buche-key") return;
                const m = (args[0] ?? {}) as { type?: string; init?: Record<string, unknown> };
                if (m.type !== "keydown" && m.type !== "keyup") return;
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
            });
            cleanups.push(
                wb.onOpen(({ id, url, disposition }) => {
                    let mine = false;
                    try {
                        mine = id === wv.getWebContentsId();
                    } catch {}
                    const u = webUrl(url);
                    if (!mine || !u) return;
                    // (Wired: the program's to say where to go.)
                    if (partition) {
                        if (!ended) api.commit({ message: { webpage: "open", url: u, disposition } });
                    } else announceOpen(container, u, disposition === "background-tab");
                }),
            );
            view = wv;
        } else {
            const f = document.createElement("iframe");
            f.setAttribute("sandbox", "allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox");
            f.setAttribute("referrerpolicy", "no-referrer");
            f.setAttribute("allow", "");
            f.src = url;
            view = f;
        }
        at = url;
        shadow.append(view);
    }

    return {
        update(raw) {
            const data = (raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}) as { url?: unknown; ended?: unknown; wire?: unknown; responses?: unknown };
            ended = !!data.ended;
            // (Wired or not, from the start: a page doesn't change sessions.)
            if (wired === null) wired = !!data.wire;
            if (ended) for (const [id, theirs] of waiting) (waiting.delete(id), partition && wb?.respond(partition, theirs, { error: "buche: the program is done" }));
            answers(data.responses);
            const url = webUrl(typeof data.url === "string" ? data.url : null);
            shadow.querySelector(".bad")?.remove();
            if (problem) bad(problem);
            if (!url) {
                const div = document.createElement("div");
                div.className = "bad";
                div.textContent = `not a web address: ${JSON.stringify(data.url ?? null)}`;
                shadow.append(div);
                return;
            }
            if (url === asked) return;
            asked = url;
            if (!made) return ((made = true), make(url));
            // (Where it went already, by its own links: told back, nothing to load.)
            if (url === at) return;
            at = url;
            if (!view) return;
            if (wb) (view as Webview).src = url;
            else (view as HTMLIFrameElement).src = url;
            refreshButtons();
        },
        destroy() {
            gone = true;
            for (const c of cleanups.splice(0)) c();
            view?.remove();
            view = null;
        },
    };
}
