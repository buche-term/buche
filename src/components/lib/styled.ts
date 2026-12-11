// Structured text and icons, as buche has them (buche's src/types.ts:
// `StructuredText`, `Icon`; rendering after src/components/utils.tsx), for
// confined components: trees made with `h` (a component's `ctx.h`). Data, not
// markup: a part is text in a style (an accent, resolved by buche's theme:
// color.ts), a group of parts, or a spacer. A part may have an `action` (a
// prompt's context: a command line, or `{command}` / `{builtin}`): given
// `onAction`, it's clickable (`.styled-text-action`: lit on hover), and a
// click calls `onAction` with it.

import { defaultTheme, styleToCss } from "./color.ts";

export type Accent = string;
export interface TextPart {
    text: string;
    style?: Accent | null;
    action?: unknown;
}
export interface SpacerPart {
    spacer: "grow";
    action?: unknown;
}
export interface GroupPart {
    group: Part[];
    style?: Accent | null;
    action?: unknown;
}
/** What a click on a part with an action calls. */
export type ActionHandler = (action: unknown) => void;
export type Part = TextPart | SpacerPart | GroupPart;
export interface StructuredText {
    parts: Part[];
}
export type Icon =
    | { type: "image"; mimetype: string; data: string; encoding?: "base64" | null; mask?: boolean }
    | { type: "glyph"; text: string; font?: string; color?: Accent; background?: Accent; shape?: "circle" | "square" };

type H = (tag: string, props: Record<string, unknown> | null, ...children: unknown[]) => unknown;

const combine = (outer: string | null | undefined, inner: string | null | undefined) =>
    [outer, inner].filter(Boolean).join(" ") || null;

function parts(t: unknown): Part[] {
    if (typeof t === "string") {
        return [{ text: t }];
    }
    const p = (t as StructuredText | null)?.parts;
    return Array.isArray(p) ? p : [];
}

/** The text alone (titles, drag labels, tooltips). */
export function plainText(t: unknown): string {
    const walk = (ps: Part[]): string =>
        ps.map((p) => (p && typeof (p as TextPart).text === "string" ? (p as TextPart).text : Array.isArray((p as GroupPart)?.group) ? walk((p as GroupPart).group) : " ")).join("");
    return walk(parts(t));
}

function cssOf(style: string | null): string | undefined {
    if (!style) {
        return undefined;
    }
    try {
        return styleToCss(defaultTheme.calculateStyle(style)) || undefined;
    } catch {
        return undefined;
    }
}

/** The props that make a part's span fire its action, if it has one (and there's `onAction`). */
function actionProps(p: Part, onAction: ActionHandler | undefined): Record<string, unknown> | null {
    const action = (p as TextPart).action;
    if (action == null || !onAction) {
        return null;
    }
    return { class: "styled-text-action", onClick: () => onAction(action) };
}

function textNodes(h: H, ps: Part[], outer: string | null = null, onAction?: ActionHandler): unknown[] {
    const out: unknown[] = [];
    for (const p of ps) {
        if (!p || typeof p !== "object") {
            continue;
        }
        const act = actionProps(p, onAction);
        if (Array.isArray((p as GroupPart).group)) {
            const inner = textNodes(h, (p as GroupPart).group, combine(outer, (p as GroupPart).style), onAction);
            if (act) out.push(h("span", act, inner));
            else out.push(...inner);
        } else if (typeof (p as TextPart).text === "string" && (p as TextPart).text) {
            const style = combine(outer, (p as TextPart).style);
            const css = style ? (cssOf(style) ?? null) : null;
            out.push(style || act ? h("span", { ...act, style: css }, (p as TextPart).text) : (p as TextPart).text);
        }
    }
    return out;
}

/** Structured text, drawn: a span; with spacers, a full-width row. Parts with an action fire it
 *  through `onAction`, when clicked (see the header). */
export function styled(h: H, t: unknown, onAction?: ActionHandler): unknown {
    const ps = parts(t);
    if (!ps.length) {
        return null;
    }
    if (!ps.some((p) => p && (p as SpacerPart).spacer)) {
        return h("span", { class: "styled-text" }, textNodes(h, ps, null, onAction));
    }
    const children: unknown[] = [];
    let segment: Part[] = [];
    const flush = () => {
        if (segment.length) {
            children.push(h("span", { class: "styled-text-segment" }, textNodes(h, segment, null, onAction)));
            segment = [];
        }
    };
    for (const p of ps) {
        if (p && (p as SpacerPart).spacer) {
            flush();
            const act = actionProps(p, onAction);
            children.push(h("span", { ...act, class: `styled-text-spacer${act ? " styled-text-action" : ""}` }));
        } else {
            segment.push(p);
        }
    }
    flush();
    return h("span", { class: "styled-text styled-text-spaced" }, children);
}

function iconUri(icon: Extract<Icon, { type: "image" }>): string | null {
    if (!/^image\/[\w.+-]+$/.test(icon.mimetype ?? "")) {
        return null;
    }
    if (icon.encoding === "base64") {
        return /^[A-Za-z0-9+/=\s]*$/.test(icon.data) ? `data:${icon.mimetype};base64,${icon.data}` : null;
    }
    return `data:${icon.mimetype};charset=utf-8,${encodeURIComponent(icon.data)}`;
}

/** An icon: an image (or its shape in the text color), or a character on an optional shape. */
export function icon(h: H, i: unknown): unknown {
    if (!i || typeof i !== "object") {
        return null;
    }
    const ic = i as Icon;
    if (ic.type === "image") {
        const uri = iconUri(ic);
        if (uri && ic.mask) {
            return h("span", { class: "buche-icon buche-icon-image buche-icon-mask", style: { "mask-image": `url("${uri}")`, "-webkit-mask-image": `url("${uri}")` } });
        }
        return h("span", { class: "buche-icon buche-icon-image" }, uri ? h("img", { src: uri, alt: "" }) : null);
    }
    if (ic.type !== "glyph") {
        return null;
    }
    const style: Record<string, string> = {};
    if (ic.font) {
        style["font-family"] = defaultTheme.fontFamilies[ic.font.toLowerCase()] ?? ic.font;
    }
    if (ic.color) {
        try {
            const s = defaultTheme.calculateStyle(ic.color);
            Object.assign(style, { color: s.color ?? "", "font-weight": s.fontWeight ?? "", "font-style": s.fontStyle ?? "" });
        } catch {
            // (the current color)
        }
    }
    let cls = "buche-icon buche-icon-glyph";
    if (ic.background) {
        cls += ` buche-icon-shaped buche-icon-${ic.shape === "square" ? "square" : "circle"}`;
        try {
            style["background-color"] = defaultTheme.calculateColor(ic.background);
        } catch {
            // (no background)
        }
    }
    return h("span", { class: cls, style }, String(ic.text ?? ""));
}

export const STYLED_CSS = `
.styled-text-spaced { display: flex; width: 100%; }
.styled-text-segment { flex: 0 1 auto; min-width: 0; }
.styled-text-spacer { flex: 1 1 0; }
/* (A part with an action: a slight light on hover, and a click fires it.) */
.styled-text-action { cursor: pointer; border-radius: 2px; }
.styled-text-action:hover { background: color-mix(in srgb, currentColor 14%, transparent); }
.buche-icon { display: inline-flex; align-items: center; justify-content: center; width: 14px; height: 14px; flex: none; line-height: 1; font-size: 13px; overflow: hidden; }
.buche-icon-image > img { width: 100%; height: 100%; object-fit: contain; }
.buche-icon-mask { background-color: currentColor; mask-size: contain; mask-repeat: no-repeat; mask-position: center; -webkit-mask-size: contain; -webkit-mask-repeat: no-repeat; -webkit-mask-position: center; }
.buche-icon-shaped { font-size: 10px; }
.buche-icon-circle { border-radius: 50%; }
.buche-icon-square { border-radius: 3px; }
`;
