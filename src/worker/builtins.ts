// Components every scope has, under `buche:`. They run like any other (as
// source, in the scope's compartment), and are a contract: their input only
// changes compatibly, or under a new name.

/** `buche:json`: a value, plainly; nodes naming a component, and nested
 *  scopes, are drawn by their own. */
function json(node: unknown, ctx: any): unknown {
    const { h } = ctx;
    const value = (v: any, path: (string | number)[], root: boolean): unknown => {
        if (ctx.isHandle(v)) {
            return ctx.render(...path);
        }
        if (!root && v && typeof v === "object" && !Array.isArray(v) && v.$component !== undefined) {
            return ctx.render(...path);
        }
        if (v === null || typeof v !== "object") {
            return h("span", { class: `json-${v === null ? "null" : typeof v}` }, JSON.stringify(v));
        }
        const entries: [string | number, unknown][] = Array.isArray(v)
            ? v.map((x, i) => [i, x])
            : Object.entries(v).filter(([k]) => !(root && k === "$component"));
        if (!entries.length) {
            return h("span", { class: "json-empty" }, Array.isArray(v) ? "[]" : "{}");
        }
        return h(
            "div",
            { class: "json-items" },
            entries.map(([k, x]) =>
                h("div", { class: "json-item", key: String(k) }, h("span", { class: "json-key" }, String(k)), value(x, [...path, k], false)),
            ),
        );
    };
    return h("div", { class: "json" }, value(node, [], true));
}

const JSON_STYLE = `
.json-items { padding-left: 1em; }
.json > .json-items { padding-left: 0; }
.json-key { color: var(--bu-accent); margin-right: 0.6em; }
.json-key::after { content: ":"; }
.json-string { color: var(--bu-series-2); }
.json-number, .json-boolean { color: var(--bu-series-3); }
.json-null, .json-empty { color: var(--bu-muted); }
`;

declare const __BUCHE_BUNDLED__: Record<string, string> | undefined;

/** A component's source, from a function and a style sheet. */
const source = (fn: Function, style?: string) =>
    style ? `{ render: ${fn.toString()}, style: ${JSON.stringify(style)} }` : fn.toString();

export const BUILTINS: Record<string, string> = {
    "buche:json": source(json, JSON_STYLE),
    // (Bundled from src/components by scripts/build.mjs: one source each. buche:carreau,
    // buche:pty and buche:pty-line, buche:table, buche:agent...)
    ...(typeof __BUCHE_BUNDLED__ === "object" ? __BUCHE_BUNDLED__ : {}),
};
