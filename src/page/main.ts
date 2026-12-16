// The page: buche's window. The engine's host draws the state; a session (session.ts) speaks
// the protocol with the shell, through the bridge: a WebSocket to the web server
// (src/server/web.ts), or Electron's preload (`window.bucheBridge`).

import { createHost } from "../host/host.ts";
import type { OpenDetail } from "../host/links.ts";
import { defaultWorkers, mountPage } from "../host/theme.ts";
import { type FromBridge, Session, type ToBridge } from "./session.ts";

declare const __BUCHE_WORKER__: string;

const container = mountPage(`
:root { color-scheme: dark; }
html, body { height: 100%; margin: 0; background: var(--bu-bg); }
.buche-page { height: 100%; }
.buche-page > buche-b { height: 100%; }
.buche-stolen { position: fixed; inset: 0; z-index: 20; display: flex; flex-direction: column; gap: 12px;
    align-items: center; justify-content: center; background: color-mix(in srgb, var(--bu-bg) 75%, transparent);
    color: var(--bu-fg); font: 14px var(--bu-font-sans); backdrop-filter: blur(2px); }
.buche-stolen button { font: inherit; padding: 6px 14px; border-radius: 6px; cursor: pointer;
    color: var(--bu-accent-fg); background: var(--bu-accent); border: none; }
/* (Problems: stacked at the top right, each closed with its ×, all with "Dismiss all"; the
   same one again counts up instead of piling on. The list scrolls past a third of the window.) */
.buche-problems { position: fixed; top: 8px; right: 8px; max-width: 60%; max-height: 33vh; overflow-y: auto; z-index: 10;
    display: flex; flex-direction: column; gap: 4px; align-items: flex-end; }
.buche-problems:empty { display: none; }
.buche-problem { display: flex; gap: 8px; align-items: flex-start; padding: 6px 6px 6px 10px; border-radius: 6px;
    background: var(--bu-bg-alt); color: var(--bu-err); border: 1px solid var(--bu-err);
    font: 12px var(--bu-font-mono); white-space: pre-wrap; }
.buche-problem .text { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.buche-problem .count { opacity: 0.7; }
.buche-problem button, .buche-problems .all { all: unset; cursor: pointer; color: var(--bu-muted, #888); padding: 0 4px; border-radius: 3px; }
.buche-problem button:hover, .buche-problems .all:hover { color: var(--bu-fg); background: color-mix(in srgb, var(--bu-fg) 12%, transparent); }
.buche-problems .all { font: 11px var(--bu-font-sans); }
/* (Cmd+Q held: a card in the middle, its bar filling over the hold.) */
.buche-quit { position: fixed; top: 50%; left: 50%; transform: translate(-50%, -50%); z-index: 30; pointer-events: none;
    padding: 14px 22px 12px; border-radius: 8px; background: var(--bu-bg-alt); border: 1px solid color-mix(in srgb, var(--bu-fg) 15%, transparent);
    box-shadow: 0 8px 30px rgb(0 0 0 / 0.5); color: var(--bu-fg); font: 14px var(--bu-font-mono); text-align: center;
    animation: buche-quit-in 0.12s ease-out; }
.buche-quit .bar { height: 3px; margin-top: 10px; border-radius: 2px; background: var(--bu-err); transform-origin: left;
    animation: buche-quit-fill linear both; }
@keyframes buche-quit-fill { from { transform: scaleX(0); } to { transform: scaleX(1); } }
@keyframes buche-quit-in { from { opacity: 0; } }
`);

interface Bridge {
    send(msg: ToBridge): void;
    onMessage(fn: (msg: FromBridge) => void): void;
    /** (Electron's.) The page has drawn the shell's first state: the window can be shown. */
    drawn?(): void;
    /** (Electron's.) Cmd+Q is held (`start`: it quits after `duration` ms) or let go. */
    onQuitHint?(fn: (hint: { state: "start" | "cancel"; duration: number }) => void): void;
}

function webSocketBridge(): Bridge {
    const url = new URL("ws", location.href);
    url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
    const ws = new WebSocket(url);
    const queue: string[] = [];
    let listener: (msg: FromBridge) => void = () => {};
    ws.onopen = () => {
        for (const m of queue.splice(0)) ws.send(m);
    };
    ws.onmessage = (e) => listener(JSON.parse(String(e.data)));
    ws.onclose = () => listener({ t: "exit", code: null, signal: "disconnected" });
    return {
        send(msg) {
            const text = JSON.stringify(msg);
            if (ws.readyState === WebSocket.OPEN) ws.send(text);
            else queue.push(text);
        },
        onMessage(fn) {
            listener = fn;
        },
    };
}

const w = window as unknown as { bucheBridge?: Bridge; __buche?: unknown };
const bridge = w.bucheBridge ?? webSocketBridge();
const params = new URLSearchParams(location.search);

let session: Session;
const host = createHost({
    container,
    toProcess: (e) => session?.event(e),
    // (Scopes' roots: where their libraries are served (the session asks the node side).)
    libRoot: (scopes) => session?.libRoot(scopes) ?? Promise.resolve(null),
    pool: {
        source: __BUCHE_WORKER__,
        size: defaultWorkers(),
        ...(params.get("hangMs") ? { hangMs: Number(params.get("hangMs")) } : {}),
    },
});
w.__buche = host;
session = new Session(host, bridge);
const problems = document.createElement("div");
problems.className = "buche-problems";
document.body.append(problems);
const shown = new Map<string, { div: HTMLElement; count: HTMLElement; n: number }>();
const dismissAll = document.createElement("button");
dismissAll.className = "all";
dismissAll.textContent = "Dismiss all";
const tidy = () => {
    if (shown.size > 1) problems.prepend(dismissAll);
    else dismissAll.remove();
};
dismissAll.onclick = () => {
    for (const p of shown.values()) p.div.remove();
    shown.clear();
    tidy();
};
session.onProblem = (text) => {
    const known = shown.get(text);
    if (known) {
        known.count.textContent = ` (×${++known.n})`;
        problems.append(known.div);
        return;
    }
    const div = document.createElement("div");
    div.className = "buche-problem";
    const body = document.createElement("span");
    body.className = "text";
    const count = document.createElement("span");
    count.className = "count";
    body.append(text, count);
    const close = document.createElement("button");
    close.textContent = "×";
    close.title = "Dismiss";
    close.onclick = () => {
        div.remove();
        shown.delete(text);
        tidy();
    };
    div.append(body, close);
    problems.append(div);
    shown.set(text, { div, count, n: 1 });
    tidy();
};
// (The session shown in another window: a way to take it back.)
let stolen: HTMLElement | null = null;
session.onStolen = (yes) => {
    stolen?.remove();
    stolen = null;
    if (!yes) return;
    stolen = document.createElement("div");
    stolen.className = "buche-stolen";
    const text = document.createElement("div");
    text.textContent = "This session is shown in another window.";
    const button = document.createElement("button");
    button.textContent = "Steal it back";
    button.onclick = () => session.stealBack();
    stolen.append(text, button);
    document.body.append(stolen);
    button.focus();
};
// (Cmd+Q held: quitting takes a hold (electron/main.ts), shown here.)
let quitHint: HTMLElement | null = null;
w.bucheBridge?.onQuitHint?.(({ state, duration }) => {
    quitHint?.remove();
    quitHint = null;
    if (state !== "start") return;
    quitHint = document.createElement("div");
    quitHint.className = "buche-quit";
    const bar = document.createElement("div");
    bar.className = "bar";
    bar.style.animationDuration = `${duration}ms`;
    quitHint.append(`Hold ${navigator.platform.startsWith("Mac") ? "⌘Q" : "Ctrl+Q"} to quit`, bar);
    document.body.append(quitHint);
});
// (Links in components, and from webpages (src/host/links.ts): a webpage tab, beside the cell
// they came from: its workspace key is its content's `data-tab`, the innermost on the way.)
const cellOf = (e: Event): string | null => {
    for (const n of e.composedPath()) {
        if (n instanceof HTMLElement && n.classList.contains("carreau-content") && n.dataset.tab) return n.dataset.tab;
    }
    return null;
};
window.addEventListener("buche-open", (e) => {
    const { url, background } = (e as CustomEvent<OpenDetail>).detail ?? {};
    if (typeof url === "string") session.openWeb(url, cellOf(e), !!background);
});
window.addEventListener("buche-webpage", (e) => {
    const key = cellOf(e);
    if (key) session.webpageChanged(key, (e as CustomEvent).detail ?? {});
});
bridge.onMessage((m) => session.receive(m));
// (Electron keeps the window hidden until the shell's first state is drawn (electron/main.ts):
// no empty frame first. Drawn: it came, and no render was pending twice in a row (a render
// that's done may start its children's).)
if (w.bucheBridge?.drawn) {
    const drawn = w.bucheBridge.drawn;
    let idle = 0;
    const check = () => {
        idle = host.drawn() ? idle + 1 : 0;
        if (idle >= 2) drawn();
        else setTimeout(check, 8);
    };
    check();
}
window.addEventListener("beforeunload", () => session.close());
