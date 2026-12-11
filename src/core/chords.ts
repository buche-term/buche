// Key chords, as the page says them: modifiers (Shift, Alt, Ctrl, Meta, in that order), then the
// key's code (`Ctrl+Shift+KeyP` is `Shift+Ctrl+KeyP`). Shared by the host (gestures, `prevent`)
// and the components that read chords from configs (carreau's keys, the shell's prompt).
// (natives/prelude.ts has its own copy: it is serialized into frames, and can't import.)

export const MOD_ORDER = ["Shift", "Alt", "Ctrl", "Meta"];

const ALIASES: Record<string, string> = {
    shift: "Shift",
    alt: "Alt",
    option: "Alt",
    ctrl: "Ctrl",
    control: "Ctrl",
    meta: "Meta",
    cmd: "Meta",
    command: "Meta",
    super: "Meta",
};

interface KeyFlags {
    code?: string;
    shiftKey?: boolean;
    altKey?: boolean;
    ctrlKey?: boolean;
    metaKey?: boolean;
}

/** A key event's chord. */
export function chordOf(e: KeyFlags): string {
    return [e.shiftKey && "Shift", e.altKey && "Alt", e.ctrlKey && "Ctrl", e.metaKey && "Meta", e.code].filter(Boolean).join("+");
}

/** A chord as written in a config, in the canonical form: modifiers by any of their names (any
 *  case; `Mod`: `mod`, Cmd on macOS, Ctrl elsewhere), in order; a letter or a digit as its code
 *  (`a`: `KeyA`), a space as `Space`. */
export function canonicalChord(chord: string, mod: "Meta" | "Ctrl" = "Ctrl"): string {
    const parts = chord.split("+");
    let key = parts.pop() ?? "";
    const mods = parts
        .map((m) => (m === "Mod" ? mod : (ALIASES[m.toLowerCase()] ?? m)))
        .sort((a, b) => MOD_ORDER.indexOf(a) - MOD_ORDER.indexOf(b));
    if (/^[a-zA-Z]$/.test(key)) key = `Key${key.toUpperCase()}`;
    else if (/^[0-9]$/.test(key)) key = `Digit${key}`;
    else if (key === " " || key.toLowerCase() === "space") key = "Space";
    return [...mods, key].join("+");
}
