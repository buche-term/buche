// The workspace's keys (carreau's demo handler, ported: carreau binds none itself). Confined:
// the page captures, for the workspace, the chords it declares (the activation chord and the
// shortcuts) whatever has the focus, and every key, down and up, while it's in navigation
// mode (`keys: {chords, all}` on its root; see src/host/gestures.ts); they come here.
//
// An activation chord (default Alt+Q, as buche had) enters navigation mode for as long as its modifier is
// held; meanwhile plain keys run actions, and prefix keys (I, S, A) take one more. Shortcuts
// (Ctrl+Tab, Mod+P) work without it. Everything comes from the config, which the node can
// replace (`keys`; null: none); `Mod` is Cmd on macOS, Ctrl elsewhere (the node's `mod`).

import { canonicalChord, chordOf } from "../../core/chords.ts";
import type { ActionRef } from "./core/actions.ts";

/** What a key runs: an action's id (no arguments), or a reference (with them). */
export type Binding = string | ActionRef;
export type Modifier = "Control" | "Alt" | "Meta" | "Shift";

export interface KeysConfig {
    activation?: { modifier: Modifier; code: string } | null;
    bindings?: Record<string, Binding>;
    prefixes?: Record<string, Record<string, Binding>>;
    shortcuts?: Record<string, Binding>;
}

const ARROWS = ["Left", "Right", "Up", "Down"] as const;
/** Bindings for the four arrows: `f` gets the key's name ("Left") and the direction ("left"). */
const each = (f: (key: string, target: string) => [string, Binding][]) =>
    Object.fromEntries(ARROWS.flatMap((d) => f(d, d.toLowerCase()))) as Record<string, Binding>;
const resize = (axis: "width" | "height", by: "grow" | "shrink"): ActionRef => ({ id: "resize", args: { axis, by } });

/** buche's keys (its config/default.yaml): navigation mode on Alt+Q, while Alt is held. */
export const DEFAULT_KEYS: KeysConfig = {
    activation: { modifier: "Alt", code: "KeyQ" },
    bindings: {
        ...each((d, target) => [
            [`Arrow${d}`, { id: "focus", args: { target } }],
            [`Shift+Arrow${d}`, { id: "expand", args: { target } }],
        ]),
        Escape: "leaveMode",
        KeyU: "unexpand",
        Slash: "root",
        "Shift+Comma": "parent",
        "Shift+Period": "child",
        Comma: "prevTab",
        Period: "nextTab",
        KeyN: "renameTab",
        "Shift+KeyN": "namePane",
        KeyW: "closeTab",
        "Shift+KeyW": "forceCloseTab",
        KeyM: "toggleMaximize",
        KeyF: "float",
        KeyG: "group",
        "Shift+KeyG": "collapse",
        KeyX: "mark",
        KeyV: "moveMarked",
        KeyL: "clear",
        BracketRight: resize("height", "grow"),
        "Shift+BracketRight": resize("width", "grow"),
        BracketLeft: resize("height", "shrink"),
        "Shift+BracketLeft": resize("width", "shrink"),
        KeyZ: "undo",
        "Shift+KeyZ": "redo",
        KeyK: "kill",
        KeyR: "rerun",
        KeyP: "focusPrompt",
    },
    prefixes: {
        KeyI: {
            Enter: { id: "insert", args: { target: "tab" } },
            KeyF: { id: "insert", args: { target: "float" } },
            ...each((d, target) => [
                [`Arrow${d}`, { id: "insert", args: { target, into: true } }],
                [`Shift+Arrow${d}`, { id: "insert", args: { target } }],
            ]),
        },
        KeyS: each((d, target) => [[`Arrow${d}`, { id: "swap", args: { target } }]]),
        KeyA: {
            // (Out of the prompt's stream, to a tab of its own beside the prompt's.)
            KeyT: { id: "move", args: { target: "tab" } },
            ...each((d, target) => [
                [`Arrow${d}`, { id: "move", args: { target, into: true } }],
                [`Shift+Arrow${d}`, { id: "move", args: { target } }],
            ]),
        },
    },
    shortcuts: {
        "Ctrl+Tab": "nextTab",
        "Ctrl+Shift+Tab": "prevTab",
        "Mod+KeyP": "focusPrompt",
        // (A new tab in the focused pane: an empty slot, asking what goes in it.)
        "Mod+KeyT": { id: "insert", args: { target: "tab" } },
        // (In Electron, the menu leaves Cmd+W to the page; in a browser, it's the browser's.)
        "Mod+KeyW": "closeTab",
        "Mod+ArrowRight": "nextTab",
        "Mod+ArrowLeft": "prevTab",
    },
};

/** What `Mod` stands for in chords: Cmd on macOS, Ctrl elsewhere (the page says which). */
let MOD: "Meta" | "Ctrl" = "Ctrl";
export function setMod(mod: "Meta" | "Ctrl"): void {
    MOD = mod;
}

const MODIFIER_CODE = /^(Alt|Control|Meta|Shift)(Left|Right)$/;
const MOD_FLAG: Record<Modifier, "ctrlKey" | "altKey" | "metaKey" | "shiftKey"> = { Control: "ctrlKey", Alt: "altKey", Meta: "metaKey", Shift: "shiftKey" };

interface KeyEvent {
    type: string;
    key?: string;
    code?: string;
    altKey?: boolean;
    ctrlKey?: boolean;
    metaKey?: boolean;
    shiftKey?: boolean;
    repeat?: boolean;
}

/** A chord as written in a config, in the canonical form (`Mod`: the page's). */
const canonical = (chord: string) => canonicalChord(chord, MOD);

function lookup<T>(table: Record<string, T> | undefined, chord: string): T | undefined {
    if (!table) return undefined;
    if (chord in table) return table[chord];
    for (const [k, v] of Object.entries(table)) if (canonical(k) === chord) return v;
    return undefined;
}

/** What the handler asks of the view. */
export interface KeyHost {
    navMode: "off" | "held";
    setNavMode(mode: "off" | "held"): void;
    run(action: string | ActionRef): void;
    bump(): void;
}

export class KeyHandler {
    private config: KeysConfig = DEFAULT_KEYS;
    prefix: string | null = null;
    private prefixHeld = false;
    private prefixUsed = false;
    private host: KeyHost;

    constructor(host: KeyHost) {
        this.host = host;
    }

    configure(config: KeysConfig | undefined): void {
        this.config = config ?? DEFAULT_KEYS;
    }

    /** The chords to capture whatever has the focus: the activation chord, and the shortcuts. */
    chords(): string[] {
        return [...Object.keys(this.config.shortcuts ?? {}).map(canonical), ...this.holds()];
    }

    /** The chords that start navigation mode, held while their modifier is (the page captures
     *  every key from them on, at once). */
    holds(): string[] {
        const a = this.config.activation;
        return a ? [canonical(`${a.modifier}+${a.code}`)] : [];
    }

    /** Whether every key is captured (in navigation mode). */
    capturing(): boolean {
        return this.host.navMode !== "off";
    }

    key(e: KeyEvent): void {
        if (e.type === "keyup") return this.keyup(e);
        const a = this.config.activation;
        const code = e.code ?? "";
        const shortcut = lookup(this.config.shortcuts, chordOf(e));
        if (this.host.navMode === "off") {
            if (a && code === a.code && e[MOD_FLAG[a.modifier]] && !e.repeat) {
                this.host.setNavMode("held");
                return;
            }
            if (shortcut) this.host.run(shortcut);
            return;
        }
        if (!a || e.key === a.modifier || MODIFIER_CODE.test(code)) return;
        if (code === a.code) return; // (the mode's own key, again)
        const chord = this.chord(e);
        if (this.prefix) {
            if (e.repeat && chord === this.prefix) return;
            const table = lookup(this.config.prefixes, this.prefix);
            const prefixMods = this.prefix.split("+").slice(0, -1);
            const bare = chord.split("+").filter((p) => !prefixMods.includes(p)).join("+");
            const action = lookup(table, chord) ?? lookup(table, bare);
            if (action) {
                this.host.run(action);
                this.prefixUsed = true;
                if (!this.prefixHeld) this.clearPrefix();
            } else this.clearPrefix();
            return;
        }
        if (lookup(this.config.prefixes, chord)) {
            this.prefix = chord;
            this.prefixHeld = true;
            this.prefixUsed = false;
            this.host.bump();
            return;
        }
        const action = lookup(this.config.bindings, chord) ?? shortcut;
        if (action) this.host.run(action);
    }

    /** A key event's chord, leaving out the activation modifier. */
    private chord(e: KeyEvent): string {
        const mod = this.config.activation?.modifier;
        return [
            e.shiftKey && mod !== "Shift" && "Shift",
            e.altKey && mod !== "Alt" && "Alt",
            e.ctrlKey && mod !== "Control" && "Ctrl",
            e.metaKey && mod !== "Meta" && "Meta",
            e.code,
        ].filter(Boolean).join("+");
    }

    private keyup(e: KeyEvent): void {
        if (this.prefix && e.code === this.prefix.split("+").pop()) {
            this.prefixHeld = false;
            if (this.prefixUsed) this.clearPrefix();
        }
        const a = this.config.activation;
        if (this.host.navMode === "held" && a && e.key === a.modifier) {
            this.clearPrefix();
            this.host.setNavMode("off");
        }
    }

    private clearPrefix(): void {
        if (!this.prefix) return;
        this.prefix = null;
        this.prefixHeld = false;
        this.prefixUsed = false;
        this.host.bump();
    }
}
