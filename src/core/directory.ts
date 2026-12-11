// The component directory: scope name -> component name -> definition.
//
// Scope names are the chain of `$scope`s from the root, as a path: "" (or
// "/") for the root, "/notes", "/notes/sketch". A scope sees its own
// components and the stdlib's (`buche:*`, src/worker/builtins.ts), nothing
// else: nothing is inherited from enclosing scopes, so where a scope is drawn
// never changes how it's drawn.
//
// A definition is JavaScript source, evaluated in the scope's compartment (in
// a worker: see src/worker):
//
// - a function `(node, ctx) => tree`: a component;
// - an object `{render(node, ctx), style?}`: a component with a style sheet
//   (it applies to its own output only: see src/host/dom.ts).

// - a module's export (`ModuleDef`): a component in a library (docs/libraries.md), its module
//   and all it imports, compiled, linked in the compartment.

/** A component from a library's module: the module (a URL, `/<id>/file.js`), its export, its
 *  style sheet's text, and every module it needs, compiled (precompiled sources for SES), with
 *  what each one's specifiers resolve to. */
export interface ModuleDef {
    module: string;
    export: string;
    style?: string;
    modules: Record<string, { source: unknown; imports: Record<string, string> }>;
}

export type Definitions = Record<string, string | ModuleDef>;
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
