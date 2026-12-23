// The component directory: scope name -> component name -> definition.
//
// Scope names are the chain of `$scope`s from the root, as a path: "" (or
// "/") for the root, "/notes", "/notes/sketch". A scope sees its own
// components and the stdlib's (`buche:*`, src/worker/builtins.ts), nothing
// else: nothing is inherited from enclosing scopes, so where a scope is drawn
// never changes how it's drawn.
//
// A definition is what draws a component, its style sheet, and default params: one shape, the
// same as a `$component` value's (`{name, style?, ...params}`), where the component is named by
// one of:
//
// - `render`: JavaScript source for a function `(node, ctx) => tree`, evaluated in the scope's
//   compartment (in a worker: see src/worker). A string alone is `{render: string}`.
// - `base`: another component, specialized: its render, its params under these, its style sheet
//   before this one. Looked up in the same scope (its own components, or the stdlib's).
// - `module` (and `export`): a function exported by a library's module (docs/libraries.md),
//   compiled, with all it imports, linked in the compartment. (What a program says, `{module,
//   export?, style?}`, is compiled by the page: src/page/session.ts.)
// - `frame`: a document, drawn in a frame (core/frames.ts): the page turns it into `render`.
//
// `style` is a style sheet: it applies to the component's own output only (see src/host/dom.ts).
// Every other key is a default param: a node's own `$component` params win.

import { isRecord, type Json, type JsonObject } from "./types.ts";

/** A library's module, compiled: its URL (`/<id>/file.js`), the export, and every module it
 *  needs (precompiled sources for SES), with what each one's specifiers resolve to. */
export interface CompiledModule {
    url: string;
    export: string;
    modules: Record<string, { source: unknown; imports: Record<string, string> }>;
}

/** A definition, as the worker takes it: what renders (one of `render`, `base`, `module`). */
export interface Definition {
    render?: string;
    base?: string;
    module?: CompiledModule;
    style?: string;
    params?: JsonObject;
}

/** Keys a definition (or a `$component` value) has that aren't params. */
export const RESERVED = new Set(["render", "base", "module", "export", "frame", "style", "name"]);

/** A definition's params: its keys but the reserved ones. */
export function paramsOf(code: JsonObject): JsonObject {
    return Object.fromEntries(Object.entries(code).filter(([k]) => !RESERVED.has(k)));
}

/** A definition as a program gives it (source, `{render}` or `{base}`; not `module` or
 *  `frame`, which the page resolves), for the worker; an error if it is none of them. */
export function definitionOf(code: Json | undefined): Definition {
    if (typeof code === "string") return { render: code };
    if (!isRecord(code)) throw new Error("a definition is source, or an object");
    const style = code.style;
    if (style !== undefined && typeof style !== "string") throw new Error("style: a style sheet (text)");
    const common = { ...(style ? { style } : {}), params: paramsOf(code) };
    if (typeof code.render === "string") return { render: code.render, ...common };
    if (typeof code.base === "string") return { base: code.base, ...common };
    throw new Error("a definition says `render`, `base`, `module` or `frame`");
}

export type Definitions = Record<string, string | Definition>;
export type Directory = Record<string, Definitions>;

export function normalizeScope(name: string): string {
    const parts = name.split("/").filter((p) => p !== "");
    return parts.length === 0 ? "" : `/${parts.join("/")}`;
}

/** A scope's own definitions (by its chain of `$scope` names). (The stdlib's
 *  are added by the worker.) */
export function visible(directory: Directory, scopes: readonly string[]): Definitions {
    const name = normalizeScope(scopes.join("/"));
    let out: Definitions = {};
    for (const [key, defs] of Object.entries(directory)) {
        if (normalizeScope(key) === name) {
            out = { ...out, ...defs };
        }
    }
    return out;
}
