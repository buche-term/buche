// Key bindings: the configuration's `bindings` (see DEFAULTS in config.ts), a list of rules as VS
// Code's keybindings, turned into what the workspace's key handler takes (`keys` on the
// `buche:carreau` node: src/components/carreau/keys.ts):
//
//   - { key: alt+q, action: setMode, args: { mode: nav, hold: alt } }  → its activation chord
//   - { key: ctrl+tab, action: nextTab }                               → a shortcut
//   - { key: left, action: focusLeft, when: mode == nav }              → a binding in the mode
//   - { key: i left, action: insertIntoLeft, when: mode == nav }       → a prefix (I), then a key
//   - { key: ctrl+l, action: clear, when: component == cq:prompt }     → a component's (the page
//     sends the action to the boundary of that component the focus is in: src/host/gestures.ts)
//
// Layers (the defaults, then the user's) are concatenated; for a key, the last rule wins.
// `action: -NAME` removes the rules before it for that action (and that key, and that
// condition, if given). Actions are carreau's (checked against its registry), under their names
// or the old directional ones (focusLeft, insertIntoUp, growWidth...); a component's are its own
// (any name, any arguments).

import { carreauActions, type ActionRef, type Args } from "../components/carreau/core/actions.ts";
import type { Binding, KeysConfig, Modifier } from "../components/carreau/keys.ts";
import type { ActionBinding } from "../host/gestures.ts";
import type { Json } from "../core/types.ts";
import type { BucheConfig } from "./config.ts";

/** What the page is told of the configuration (for each window): the keys (null: the key
 *  handler's own defaults), the components' (`Mod` unresolved), and what was wrong. */
export interface WindowConfig {
    keys: KeysConfig | null;
    actions: ActionBinding[];
    errors: string[];
}

// ── Chords ──────────────────────────────────────────────────────────────────

const MOD_NAMES: Record<string, string> = {
    ctrl: "Ctrl",
    control: "Ctrl",
    alt: "Alt",
    option: "Alt",
    opt: "Alt",
    shift: "Shift",
    meta: "Meta",
    cmd: "Meta",
    command: "Meta",
    super: "Meta",
    win: "Meta",
    mod: "Mod",
};
const MOD_ORDER = ["Shift", "Alt", "Ctrl", "Meta", "Mod"];

const PUNCTUATION: Record<string, string> = {
    "-": "Minus",
    "=": "Equal",
    "[": "BracketLeft",
    "]": "BracketRight",
    "\\": "Backslash",
    ";": "Semicolon",
    "'": "Quote",
    "`": "Backquote",
    ",": "Comma",
    ".": "Period",
    "/": "Slash",
};
/** Punctuation typed with Shift (on a US layout): "<" is Shift+Comma. */
const SHIFTED: Record<string, string> = {
    "!": "Digit1",
    "@": "Digit2",
    "#": "Digit3",
    $: "Digit4",
    "%": "Digit5",
    "^": "Digit6",
    "&": "Digit7",
    "*": "Digit8",
    "(": "Digit9",
    ")": "Digit0",
    _: "Minus",
    "{": "BracketLeft",
    "}": "BracketRight",
    "|": "Backslash",
    ":": "Semicolon",
    '"': "Quote",
    "~": "Backquote",
    "<": "Comma",
    ">": "Period",
    "?": "Slash",
};
const NAMED_KEYS: Record<string, string> = {
    left: "ArrowLeft",
    right: "ArrowRight",
    up: "ArrowUp",
    down: "ArrowDown",
    arrowleft: "ArrowLeft",
    arrowright: "ArrowRight",
    arrowup: "ArrowUp",
    arrowdown: "ArrowDown",
    enter: "Enter",
    return: "Enter",
    tab: "Tab",
    space: "Space",
    esc: "Escape",
    escape: "Escape",
    backspace: "Backspace",
    delete: "Delete",
    del: "Delete",
    insert: "Insert",
    home: "Home",
    end: "End",
    pageup: "PageUp",
    pagedown: "PageDown",
};
const CODES = new Set(Object.values(PUNCTUATION));

/** A key as written (a, 7, ",", left, f5, KeyQ...): its code, and whether it implies Shift. */
function keyCode(token: string): { code: string; shift?: boolean } | null {
    if (/^[a-z]$/i.test(token)) return { code: `Key${token.toUpperCase()}` };
    if (/^[0-9]$/.test(token)) return { code: `Digit${token}` };
    if (token in PUNCTUATION) return { code: PUNCTUATION[token] };
    if (token in SHIFTED) return { code: SHIFTED[token], shift: true };
    const named = NAMED_KEYS[token.toLowerCase()];
    if (named) return { code: named };
    if (/^f([1-9]|1[0-9]|2[0-4])$/i.test(token)) return { code: token.toUpperCase() };
    if (/^(Key[A-Z]|Digit[0-9]|Numpad\w+|Arrow(Left|Right|Up|Down))$/.test(token) || CODES.has(token)) return { code: token };
    return null;
}

interface Chord {
    mods: string[];
    code: string;
}

/** Parse a chord ("ctrl+shift+tab", "shift+,", "mod+p"). Throws (a message) if malformed. */
function parseChord(text: string): Chord {
    const tokens = text.split("+").map((t) => t.trim());
    const keyToken = tokens.pop() ?? "";
    const mods = new Set<string>();
    for (const token of tokens) {
        const mod = MOD_NAMES[token.toLowerCase()];
        if (!mod) throw new Error(`"${token}" is not a modifier`);
        mods.add(mod);
    }
    const key = keyCode(keyToken);
    if (!key) throw new Error(`"${keyToken}" is not a key`);
    if (key.shift) mods.add("Shift");
    return { mods: MOD_ORDER.filter((m) => mods.has(m)), code: key.code };
}

/** A chord in the key handler's form ("Shift+Mod+KeyP": it resolves `Mod` itself). */
const chordString = (c: Chord) => [...c.mods, c.code].join("+");

// ── Actions ─────────────────────────────────────────────────────────────────

/** The workspace view's own actions (src/components/carreau/view.ts, `defineActions`): defined
 *  with the view, so not in the registry here. None takes arguments. */
const VIEW_ACTIONS = new Set(["leaveMode", "focusPrompt", "kill", "rerun", "toggleCellLimit"]);

const DIRS = ["Left", "Right", "Up", "Down"];
/** The old names: an action and some of its arguments. */
const ALIASES: Record<string, ActionRef> = {
    insertInto: { id: "insert", args: { target: "tab" } },
    insertFloat: { id: "insert", args: { target: "float" } },
    growWidth: { id: "resize", args: { axis: "width", by: "grow" } },
    growHeight: { id: "resize", args: { axis: "height", by: "grow" } },
    shrinkWidth: { id: "resize", args: { axis: "width", by: "shrink" } },
    shrinkHeight: { id: "resize", args: { axis: "height", by: "shrink" } },
    ...Object.fromEntries(
        DIRS.flatMap((d) => {
            const target = d.toLowerCase();
            return [
                [`focus${d}`, { id: "focus", args: { target } }],
                [`expand${d}`, { id: "expand", args: { target } }],
                [`swap${d}`, { id: "swap", args: { target } }],
                [`move${d}`, { id: "move", args: { target } }],
                [`moveInto${d}`, { id: "move", args: { target, into: true } }],
                [`insert${d}`, { id: "insert", args: { target } }],
                [`insertInto${d}`, { id: "insert", args: { target, into: true } }],
            ];
        }),
    ),
};

/** An action's name and arguments as written: its id and the arguments given (an old name's
 *  included), not checked. */
function named(name: string, args: Args | undefined): ActionRef {
    const alias = ALIASES[name];
    return alias ? { id: alias.id, args: { ...alias.args, ...args } } : { id: name, ...(args ? { args } : {}) };
}

/** The canonical reference for an action as written. Throws (a message) if it isn't one. */
function resolveAction(name: string, args: Args | undefined): ActionRef {
    const ref = named(name, args);
    if (VIEW_ACTIONS.has(ref.id)) {
        if (ref.args && Object.keys(ref.args).length) throw new Error(`${ref.id}: takes no arguments`);
        return { id: ref.id };
    }
    return carreauActions.resolve(ref.id, ref.args);
}

// ── Rules ───────────────────────────────────────────────────────────────────

interface Rule {
    /** The key: one chord, or a sequence of them. */
    chords: Chord[];
    ref: ActionRef;
    /** The mode it applies in (none: always). */
    mode?: string;
    /** The component it's for: the focus in a boundary it draws. */
    component?: string;
    /** setMode's. */
    setMode?: { mode: string; hold: Modifier };
}

const HOLD: Record<string, Modifier> = { alt: "Alt", option: "Alt", ctrl: "Control", control: "Control", shift: "Shift", meta: "Meta", cmd: "Meta", super: "Meta" };
const HOLD_CHORD: Record<Modifier, string> = { Alt: "Alt", Control: "Ctrl", Shift: "Shift", Meta: "Meta" };

/** A condition: none, `mode == NAME`, or `component == NAME`. Throws (a message) for any other. */
function parseWhen(when: unknown): { mode?: string; component?: string } {
    if (when === undefined || when === null) return {};
    if (typeof when !== "string") throw new Error("`when` must be a string");
    const m = /^\s*(mode|component)\s*==\s*([\w.:/@-]+)\s*$/.exec(when);
    if (!m) throw new Error(`when: "${when}": expected \`mode == NAME\` or \`component == NAME\``);
    return m[1] === "mode" ? { mode: m[2] } : { component: m[2] };
}

/**
 * The keys from configs' bindings (the defaults', then the user's), and what's wrong in them
 * (the rule is skipped). With no `bindings` anywhere, the key handler's own defaults.
 */
export function resolveKeys(layers: (BucheConfig | null | undefined)[]): WindowConfig {
    const errors: string[] = [];
    let rules: Rule[] = [];
    let any = false;
    layers.forEach((config, layer) => {
        const raw = config?.bindings;
        if (raw === undefined || raw === null) return;
        any = true;
        const where = `bindings${layer < layers.length - 1 ? " (in the defaults)" : ""}`;
        if (!Array.isArray(raw)) {
            errors.push(`${where}: expected a list of { key, action, when, args }`);
            return;
        }
        raw.forEach((item: unknown, i) => {
            const fail = (message: string) => errors.push(`${where}[${i}]${item && typeof item === "object" && "key" in item ? ` (${String((item as { key: unknown }).key)})` : ""}: ${message}`);
            try {
                if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error("expected { key, action, when, args }");
                const { key, action, when, args, ...rest } = item as Record<string, unknown>;
                if (Object.keys(rest).length) throw new Error(`unknown field(s): ${Object.keys(rest).join(", ")}`);
                if (typeof action !== "string" || !action) throw new Error("`action` must be a name");
                if (args !== undefined && (!args || typeof args !== "object" || Array.isArray(args))) throw new Error("`args` must be a table");
                const { mode, component } = parseWhen(when);
                if (key !== undefined && typeof key !== "string") throw new Error("`key` must be a string (quote it if it has , [ ] { } in it)");
                const chords = typeof key === "string" ? key.trim().split(/\s+/).map(parseChord) : [];
                if (action.startsWith("-") && component !== undefined) {
                    // (A component's actions are its own: removed by name and arguments as given.)
                    const k = chords.length ? chords.map(chordString).join(" ") : null;
                    const want = (args ?? {}) as Record<string, unknown>;
                    rules = rules.filter(
                        (r) =>
                            !(
                                r.component === component &&
                                r.ref.id === action.slice(1) &&
                                Object.entries(want).every(([a, v]) => JSON.stringify(r.ref.args?.[a]) === JSON.stringify(v)) &&
                                (k === null || r.chords.map(chordString).join(" ") === k)
                            ),
                    );
                    return;
                }
                if (action.startsWith("-")) {
                    // (A removal: the rules before it for that action, key and condition.)
                    const want = named(action.slice(1), args as Args | undefined);
                    if (!VIEW_ACTIONS.has(want.id) && want.id !== "setMode" && !carreauActions.get(want.id)) throw new Error(`unknown action "${action.slice(1)}"`);
                    const k = chords.length ? chords.map(chordString).join(" ") : null;
                    rules = rules.filter(
                        (r) =>
                            !(
                                r.ref.id === want.id &&
                                Object.entries(want.args ?? {}).every(([a, v]) => r.ref.args?.[a] === v) &&
                                (k === null || r.chords.map(chordString).join(" ") === k) &&
                                (when === undefined || (r.mode === mode && r.component === component))
                            ),
                    );
                    return;
                }
                if (!chords.length) throw new Error("needs a `key`");
                if (chords.length > 2) throw new Error("a key is one chord, or two (a prefix, then a key)");
                if (component !== undefined) {
                    if (chords.length > 1) throw new Error("a component's key is one chord");
                    rules.push({ chords, ref: { id: action, ...(args !== undefined ? { args: args as Args } : {}) }, component });
                    return;
                }
                if (action === "setMode") {
                    const { mode: name, hold, ...other } = (args ?? {}) as Record<string, unknown>;
                    if (Object.keys(other).length) throw new Error(`setMode: unknown argument(s): ${Object.keys(other).join(", ")}`);
                    if (typeof name !== "string" || !name) throw new Error("setMode: needs a `mode` name");
                    const modifier = typeof hold === "string" ? HOLD[hold.toLowerCase().replace(/^(left|right)|(left|right)$/, "")] : undefined;
                    if (!modifier) throw new Error("setMode: needs `hold`, a modifier (alt, ctrl, shift, meta): modes last while it is held");
                    if (chords.length !== 1 || chords[0].mods.join("+") !== HOLD_CHORD[modifier]) throw new Error(`setMode: the key must be one chord, with ${hold} as its only modifier`);
                    if (mode !== undefined) throw new Error("setMode: no `when` (modes don't nest)");
                    rules.push({ chords, ref: { id: "setMode" }, setMode: { mode: name, hold: modifier } });
                    return;
                }
                rules.push({ chords, ref: resolveAction(action, args as Args | undefined), ...(mode !== undefined ? { mode } : {}) });
            } catch (e) {
                fail((e as Error).message);
            }
        });
    });
    if (!any) return { keys: null, actions: [], errors };

    const keys: Required<KeysConfig> = { activation: null, bindings: {}, prefixes: {}, shortcuts: {} };
    const modeRule = rules.filter((r) => r.setMode).pop();
    const mode = modeRule?.setMode;
    if (mode) keys.activation = { modifier: mode.hold, code: modeRule.chords[0].code };
    const binding = (ref: ActionRef): Binding => (ref.args && Object.keys(ref.args).length ? ref : ref.id);
    const actions: ActionBinding[] = [];
    for (const r of rules) {
        if (r.setMode) continue;
        if (r.component !== undefined) {
            actions.push({ chord: chordString(r.chords[0]), component: r.component, action: r.ref.id, ...(r.ref.args !== undefined ? { args: r.ref.args as Json } : {}) });
            continue;
        }
        const shown = r.chords.map(chordString).join(" ");
        if (r.mode === undefined) {
            const [c] = r.chords;
            if (r.chords.length > 1) errors.push(`bindings: ${shown}: a sequence needs a mode (when: mode == NAME)`);
            else if (!c.mods.some((m) => m !== "Shift") && !/^F\d+$/.test(c.code)) errors.push(`bindings: ${shown}: a key without ctrl, alt or cmd needs a mode (when: mode == NAME): it would take the key away from typing`);
            else keys.shortcuts[chordString(c)] = binding(r.ref);
            continue;
        }
        if (!mode || r.mode !== mode.mode) {
            errors.push(`bindings: ${shown}: no setMode enters mode "${r.mode}"`);
            continue;
        }
        // (In the mode, its modifier is left out of keys: Alt+Left is Left.)
        const strip = (c: Chord) => chordString({ mods: c.mods.filter((m) => m !== HOLD_CHORD[mode.hold]), code: c.code });
        const [first, second] = r.chords.map(strip);
        if (second === undefined) keys.bindings[first] = binding(r.ref);
        else (keys.prefixes[first] ??= {})[second] = binding(r.ref);
    }
    for (const p of Object.keys(keys.prefixes)) if (p in keys.bindings) errors.push(`bindings: ${p}: both a key and a prefix in mode "${mode?.mode}" (the prefix wins)`);
    return { keys, actions, errors };
}
