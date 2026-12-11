// Keys, as the viewer sends them (data: key, code, modifiers), into what a terminal program
// reads: here, next to the emulator, which knows the modes (application cursor keys,
// bracketed paste).

export interface KeyData {
    key?: string;
    code?: string;
    altKey?: boolean;
    ctrlKey?: boolean;
    metaKey?: boolean;
    shiftKey?: boolean;
}

const CSI = "\x1b[";
const SS3 = "\x1bO";

const TILDE: Record<string, number> = { Insert: 2, Delete: 3, PageUp: 5, PageDown: 6, F5: 15, F6: 17, F7: 18, F8: 19, F9: 20, F10: 21, F11: 23, F12: 24 };
const CURSOR: Record<string, string> = { ArrowUp: "A", ArrowDown: "B", ArrowRight: "C", ArrowLeft: "D", Home: "H", End: "F" };
const SS3_F: Record<string, string> = { F1: "P", F2: "Q", F3: "R", F4: "S" };

/** The bytes for a key (empty: none, e.g. a modifier alone). */
export function keyBytes(k: KeyData, modes: { appCursor?: boolean } = {}): string {
    const key = k.key ?? "";
    const mod = 1 + (k.shiftKey ? 1 : 0) + (k.altKey ? 2 : 0) + (k.ctrlKey ? 4 : 0);
    if (k.metaKey) return ""; // (the system's: copy, paste...)
    if (key in CURSOR) {
        const c = CURSOR[key]!;
        if (mod > 1) return `${CSI}1;${mod}${c}`;
        return (modes.appCursor ? SS3 : CSI) + c;
    }
    if (key in TILDE) return mod > 1 ? `${CSI}${TILDE[key]};${mod}~` : `${CSI}${TILDE[key]}~`;
    if (key in SS3_F) return mod > 1 ? `${CSI}1;${mod}${SS3_F[key]}` : SS3 + SS3_F[key];
    switch (key) {
        case "Enter":
            return k.altKey ? "\x1b\r" : "\r";
        case "Backspace":
            return k.ctrlKey ? "\x08" : k.altKey ? "\x1b\x7f" : "\x7f";
        case "Tab":
            return k.shiftKey ? `${CSI}Z` : "\t";
        case "Escape":
            return "\x1b";
    }
    if ([...key].length !== 1) return "";
    if (k.ctrlKey) {
        const c = key.toUpperCase().charCodeAt(0);
        let b = "";
        if (c >= 64 && c <= 95) b = String.fromCharCode(c & 31);
        else if (key === " " || key === "2") b = "\x00";
        else if (key === "/") b = "\x1f";
        else return "";
        return k.altKey ? `\x1b${b}` : b;
    }
    return k.altKey ? `\x1b${key}` : key;
}

/** Pasted text: bracketed if the program asked; lines end in CR, as typed. */
export function pasteBytes(text: string, modes: { bracketedPaste?: boolean } = {}): string {
    const t = text.replace(/\r?\n/g, "\r");
    return modes.bracketedPaste ? `\x1b[200~${t}\x1b[201~` : t;
}
