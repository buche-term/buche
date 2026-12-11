// Loading a component map: scope -> component name -> definition.
//
// - A `.json` file: definitions are JavaScript source strings, or
//   `{"file": "relative/path.js"}` (the file's content is the source).
// - A `.js` / `.mjs` module: its default export, where definitions may also
//   be real functions (`(node, ctx) => ...`) or objects of functions
//   (`{mount(el, node, ctx) {...}}`): they are turned back into source, so
//   they must not close over anything from the module.

import { readFileSync } from "node:fs";
import { dirname, extname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { Directory } from "../core/directory.ts";

function sourceOf(def: unknown, base: string, where: string): string {
    if (typeof def === "string") {
        return def;
    }
    if (typeof def === "function") {
        return functionSource(def);
    }
    if (def && typeof def === "object") {
        const obj = def as Record<string, unknown>;
        if (typeof obj.file === "string" && Object.keys(obj).length === 1) {
            return readFileSync(resolve(base, obj.file), "utf8").trim().replace(/;$/, "");
        }
        const members = Object.entries(obj).map(([k, v]) => {
            if (typeof v === "function") {
                const src = v.toString();
                // (A method, `mount(el) {...}`, goes in as is; anything else
                // as `key: value`.)
                return isMethod(src, k) ? src : `${JSON.stringify(k)}: ${src}`;
            }
            return `${JSON.stringify(k)}: ${JSON.stringify(v)}`;
        });
        return `{${members.join(",\n")}}`;
    }
    throw new Error(`${where}: a definition is source text, {file}, a function or an object`);
}

function functionSource(fn: Function): string {
    const src = fn.toString();
    if (isMethod(src, fn.name)) {
        return `function ${src.replace(/^async\s+/, "")}`;
    }
    return src;
}

function isMethod(src: string, name: string): boolean {
    return (
        name !== "" &&
        !/^(async\s+)?function\b/.test(src) &&
        !/^(async\s+)?(\([^)]*\)|[\w$]+)\s*=>/.test(src) &&
        src.replace(/^async\s+/, "").startsWith(name)
    );
}

export async function loadComponents(path: string): Promise<Directory> {
    const full = resolve(path);
    const base = dirname(full);
    const raw: unknown =
        extname(full) === ".json"
            ? JSON.parse(readFileSync(full, "utf8"))
            : (await import(pathToFileURL(full).href)).default;
    if (!raw || typeof raw !== "object") {
        throw new Error(`${path}: expected an object (scope -> name -> definition)`);
    }
    const out: Directory = {};
    for (const [scope, defs] of Object.entries(raw as Record<string, unknown>)) {
        if (!defs || typeof defs !== "object") {
            throw new Error(`${path}: scope ${JSON.stringify(scope)}: expected an object`);
        }
        out[scope] = {};
        for (const [name, def] of Object.entries(defs as Record<string, unknown>)) {
            out[scope][name] = sourceOf(def, base, `${scope} ${name}`);
        }
    }
    return out;
}
