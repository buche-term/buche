// Components whose code isn't source: frames, and modules of libraries.
//
// Frame components: `{"type": "components", "components": {name: {"frame": html}}}`. The document goes to
// the host (by scope, then name); the scope's directory gets, by that name, a confined component
// drawing it as a `frame` native (src/natives/frame.ts), with its node as plain data (nested
// scopes, which it can't hand over, as null).

/** A component's code, if it is a frame's: its document. */
export function frameOf(code: unknown): string | undefined {
    if (code && typeof code === "object" && !Array.isArray(code)) {
        const f = (code as { frame?: unknown }).frame;
        if (typeof f === "string") return f;
    }
    return undefined;
}

/** A component in a library's module: `{"module": "/<id>/file.js", "export"?, "style"?}`, where
 *  `style` is a style sheet, or one of the library's files (`{"file": "/<id>/file.css"}`). */
export interface ModuleCode {
    module: string;
    export?: string;
    style?: string | { file: string };
}

/** A component's code, if it names a module. */
export function moduleOf(code: unknown): ModuleCode | undefined {
    if (!code || typeof code !== "object" || Array.isArray(code)) return undefined;
    const c = code as { module?: unknown; export?: unknown; style?: unknown };
    if (typeof c.module !== "string") return undefined;
    const style = c.style;
    const file = style && typeof style === "object" ? (style as { file?: unknown }).file : undefined;
    return {
        module: c.module,
        ...(typeof c.export === "string" ? { export: c.export } : {}),
        ...(typeof style === "string" ? { style } : typeof file === "string" ? { style: { file } } : {}),
    };
}

/** The confined component standing for frame component `name`. */
export function frameStub(name: string): string {
    return `(node, ctx) => {
    const plain = (v) => ctx.isHandle(v) ? null : Array.isArray(v) ? v.map(plain)
        : v !== null && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)])) : v;
    return ctx.h("buche-native", { kind: "frame", data: { component: ${JSON.stringify(name)}, node: plain(node), local: ctx.local, ended: ctx.ended } });
}`;
}

// What names libraries' files and blobs (docs/libraries.md), wherever they are checked: the page,
// the host, the node side.

/** A library's id. */
export const LIB_ID = /^[a-z0-9-]{16,63}$/;
/** A file of a library: `/<id>/<path>`, served at its scope's root. */
export const LIB_FILE = /^\/[a-z0-9-]{16,63}\/[^\s<>"']+$/;
/** A blob's reference: its content's hash (a file, inline content), or a stream's. */
export const BLOB_REF = /^(sha256:[0-9a-f]{64}|(?:file|stream)-[0-9a-f]{32})$/;
/** A scope's root's token (`<token>.localhost`, `lib://<token>`). */
export const ROOT_TOKEN = /^[0-9a-f]{32}$/;

/** Whether `path` is something a scope's root serves: a library's file, or a blob
 *  (`/blob/<ref>`, maybe `?range=start-end`). */
export function isRootPath(path: string): boolean {
    if (LIB_FILE.test(path)) return true;
    const m = /^\/blob\/([^?]+)(?:\?range=\d+-\d+)?$/.exec(path);
    return !!m && BLOB_REF.test(m[1]!);
}
