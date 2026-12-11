// A webpage's guest preload (`buche:webpage`'s <webview>: src/natives/webpage.ts), set by the
// main process on every webview (main.ts: will-attach-webview). Sandboxed, isolated: the page
// sees none of it. It only hands buche's own key bindings to the window, as a frame component's
// prelude does (src/natives/prelude.ts): the window says which chords (`buche-keys`), and those
// typed here (by the user: trusted events only) go to it (`buche-key`), not to the page. And
// the webpage's own (`buche-nav`): Mod+L, its address bar; Mod+Left/Right, back and forward
// (not in a text field: there they move the cursor, the page's).
const { ipcRenderer } = require("electron");

let keys = { chords: [], hold: [], all: false };
let held = null;
ipcRenderer.on("buche-keys", (_e, k) => {
    if (k && Array.isArray(k.chords) && Array.isArray(k.hold)) keys = k;
});

const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
const editable = (el) => !!el && (el.isContentEditable || el.tagName === "TEXTAREA" || (el.tagName === "INPUT" && !/^(button|checkbox|radio|submit|reset|image|file|color|range)$/i.test(el.type)));
/** Under the focus: through open shadow roots. */
const focused = () => {
    let a = document.activeElement;
    while (a && a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement;
    return a;
};
const nav = (e) => {
    if (e.type !== "keydown" || !(isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey) || e.altKey || e.shiftKey) return null;
    if (e.code === "KeyL") return "bar";
    if (e.code !== "ArrowLeft" && e.code !== "ArrowRight") return null;
    // (In a text field: the page's; nor buche's: the cursor moves.)
    if (editable(focused())) return "page";
    return e.code === "ArrowLeft" ? "back" : "forward";
};

const chordOf = (e) => [e.shiftKey && "Shift", e.altKey && "Alt", e.ctrlKey && "Ctrl", e.metaKey && "Meta", e.code].filter(Boolean).join("+");
const onKey = (e) => {
    if (!e.isTrusted) return;
    const go = nav(e);
    if (go === "page") return;
    if (go) {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (!e.repeat || go !== "bar") ipcRenderer.sendToHost("buche-nav", go);
        return;
    }
    const chord = chordOf(e);
    const starts = e.type === "keydown" && !e.repeat && keys.hold.includes(chord);
    if (starts) held = chord.split("+").slice(0, -1).map((m) => (m === "Ctrl" ? "Control" : m));
    const holding = !!held;
    if (held && e.type === "keyup" && held.includes(e.key)) held = null;
    if (!(keys.all || holding || starts || (e.type === "keydown" && keys.chords.includes(chord)))) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    const { key, code, altKey, ctrlKey, metaKey, shiftKey, repeat } = e;
    ipcRenderer.sendToHost("buche-key", { type: e.type, init: { key, code, altKey, ctrlKey, metaKey, shiftKey, repeat } });
};
window.addEventListener("keydown", onKey, true);
window.addEventListener("keyup", onKey, true);
