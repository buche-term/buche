// `buche:html`: HTML, given as is, with a style sheet of its own.
//
// Node: {style?: css, content: html} (each also as a `$component` parameter), where html is:
//   - a string: text;
//   - `{html: "<p>Some <b>markup</b></p>"}`: markup, parsed here;
//   - `{tag, attributes?, children?}`: an element (`children`: html, or a list of them);
//   - `{component: node}`: a node drawn by its own `$component`, as a boundary of its own
//     (`buche:json` if it names none: `{component: {$component: "buche:html", ...}}` nests);
//   - a list of them.
//
// Event attributes (`onclick`, `oninput`, `onkeydown`...) take one value only,
// `"message:<name>"` or `"message:<name>#<id>"`: the event sends the program
// `{html: name, id?, event}` (`event`: its type, key, modifiers, value, checked, x/y...).
// Any other value is dropped, as is everything the page refuses of any component (scripts,
// iframes, `javascript:` links...).

const VOID = new Set(["area", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);
const RAW = new Set(["script", "style", "textarea", "title"]);
const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", copy: "©", reg: "®", hellip: "…", mdash: "—", ndash: "–", laquo: "«", raquo: "»", times: "×", middot: "·", bull: "•", rarr: "→", larr: "←", uarr: "↑", darr: "↓" };

type Attrs = Record<string, string | true>;
interface PEl {
    tag: string;
    attributes: Attrs;
    children: (PEl | string)[];
}

function decode(s: string): string {
    return s.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z][a-z0-9]*);/gi, (m, e: string) => {
        if (e[0] === "#") {
            const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
            return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
        }
        return ENTITIES[e.toLowerCase()] ?? m;
    });
}

/** Markup, as elements and text: lenient (unclosed elements close with their parent). */
function parse(src: string): (PEl | string)[] {
    const root: PEl = { tag: "", attributes: {}, children: [] };
    const stack: PEl[] = [root];
    const top = () => stack[stack.length - 1]!;
    const text = (t: string) => {
        if (t) top().children.push(decode(t));
    };
    const tagRe = /<\/?([a-zA-Z][-a-zA-Z0-9:]*)((?:\s+[^\s"'>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>]+))?)*)\s*(\/?)>/y;
    const attrRe = /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
    let i = 0;
    while (i < src.length) {
        const lt = src.indexOf("<", i);
        if (lt < 0) {
            text(src.slice(i));
            break;
        }
        text(src.slice(i, lt));
        if (src.startsWith("<!--", lt)) {
            const end = src.indexOf("-->", lt + 4);
            i = end < 0 ? src.length : end + 3;
            continue;
        }
        if (src[lt + 1] === "!" || src[lt + 1] === "?") {
            const end = src.indexOf(">", lt);
            i = end < 0 ? src.length : end + 1;
            continue;
        }
        tagRe.lastIndex = lt;
        const m = tagRe.exec(src);
        if (!m) {
            text("<");
            i = lt + 1;
            continue;
        }
        i = tagRe.lastIndex;
        const tag = m[1]!.toLowerCase();
        if (m[0][1] === "/") {
            const at = stack.map((e) => e.tag).lastIndexOf(tag);
            if (at > 0) stack.length = at;
            continue;
        }
        const attributes: Attrs = {};
        for (const a of m[2]!.matchAll(attrRe)) {
            const v = a[2] ?? a[3] ?? a[4];
            attributes[a[1]!.toLowerCase()] = v === undefined ? true : decode(v);
        }
        const el: PEl = { tag, attributes, children: [] };
        top().children.push(el);
        if (RAW.has(tag)) {
            // (Its content is text, up to its end tag.)
            const end = src.toLowerCase().indexOf(`</${tag}`, i);
            const body = src.slice(i, end < 0 ? src.length : end);
            if (body) el.children.push(tag === "textarea" || tag === "title" ? decode(body) : body);
            const close = end < 0 ? -1 : src.indexOf(">", end);
            i = close < 0 ? src.length : close + 1;
        } else if (!m[3] && !VOID.has(tag)) {
            stack.push(el);
        }
    }
    return root.children;
}

const EVENT = /^message:([^#]*)(?:#(.*))?$/;

export default function html(node: any, ctx: any): unknown {
    const { h } = ctx;
    const opt = (k: string) => ctx.params?.[k] ?? node?.[k];
    const style = opt("style");
    if (typeof style === "string" && style) ctx.style(style);

    const handler = (spec: string) => {
        const m = EVENT.exec(spec);
        if (!m) return undefined;
        const [, name, id] = m;
        return (event: unknown) => ctx.send({ html: name, ...(id !== undefined ? { id } : {}), event });
    };

    const element = (tag: unknown, attributes: unknown, children: unknown[]): unknown => {
        if (typeof tag !== "string" || !/^[a-zA-Z][-a-zA-Z0-9:]*$/.test(tag)) return null;
        const props: Record<string, unknown> = {};
        if (attributes && typeof attributes === "object" && !ctx.isHandle(attributes)) {
            for (const [k, v] of Object.entries(attributes)) {
                if (/^on/i.test(k)) {
                    const fn = typeof v === "string" ? handler(v) : undefined;
                    if (fn) props[`on${k.slice(2).toLowerCase()}`] = fn;
                } else if (v === true) {
                    props[k] = "";
                } else if (typeof v === "string" || typeof v === "number") {
                    props[k] = String(v);
                } else if (k === "style" && v && typeof v === "object") {
                    props.style = v;
                }
            }
        }
        return h(tag, props, ...children);
    };

    const parsed = (items: (PEl | string)[]): unknown[] =>
        items.map((x) => (typeof x === "string" ? x : element(x.tag, x.attributes, parsed(x.children))));

    // `path`: where `v` is from the node (for `{component}`); null inside parsed markup.
    const draw = (v: any, path: (string | number)[]): unknown => {
        if (v === null || v === undefined || typeof v === "boolean") return null;
        if (typeof v === "string" || typeof v === "number") return String(v);
        if (ctx.isHandle(v)) return ctx.render(...path);
        if (Array.isArray(v)) return v.map((x, i) => draw(x, [...path, i]));
        if (typeof v !== "object") return null;
        if ("component" in v) return v.component == null ? null : ctx.render(...path, "component");
        if (typeof v.html === "string") return parsed(parse(v.html));
        if (typeof v.tag === "string") {
            const kids = v.children === undefined ? [] : Array.isArray(v.children) ? v.children.map((x: unknown, i: number) => draw(x, [...path, "children", i])) : [draw(v.children, [...path, "children"])];
            return element(v.tag, v.attributes, kids);
        }
        return null;
    };

    const fromParams = ctx.params?.content !== undefined;
    const content = opt("content");
    // (Content given as a parameter is not in the node: no `{component}` there.)
    return fromParams ? draw(stripComponents(content), []) : draw(content, ["content"]);
}

/** `{component}` nodes dropped (from content not in the node: they can't be drawn by path). */
function stripComponents(v: any): any {
    if (Array.isArray(v)) return v.map(stripComponents);
    if (v && typeof v === "object") {
        if ("component" in v) return null;
        if (Array.isArray(v.children)) return { ...v, children: v.children.map(stripComponents) };
        if (v.children && typeof v.children === "object") return { ...v, children: stripComponents(v.children) };
    }
    return v;
}
