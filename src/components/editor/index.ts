// `buche:editor`: a code editor. Confined, it only hands its node's fields to the page's `editor`
// native (src/natives/editor.ts: CodeMirror), which commits what the user types to `/value`, and
// tells the process (`{editor: "change" | "save" | "submit", value}`).
//
// Node: `value` (the text), `language` (javascript, typescript, jsx, tsx, python, json, markdown,
// css, html, rust; or their usual extensions), `readOnly`, `placeholder`, `lineNumbers` (true),
// `wrap` (false), `tabSize` (4), `maxRows` (24: the most lines it grows to before it scrolls;
// in a pane, it fills it), `focus` (a token: when it changes, the editor takes the focus).

const FIELDS = ["value", "language", "readOnly", "placeholder", "lineNumbers", "wrap", "tabSize", "maxRows", "focus"];

export default function editor(node: any, ctx: any): unknown {
    const data: Record<string, unknown> = { ended: !!ctx.ended };
    for (const k of FIELDS) {
        const v = node?.[k];
        if (v !== undefined && !ctx.isHandle(v)) data[k] = v;
    }
    return ctx.h("buche-native", { kind: "editor", data });
}
