// Loading a component map: scope -> component name -> definition (core/directory.ts).
//
// A definition is source text, or `{render | base, style?, ...params}`, where `render` is source
// text and `style` a style sheet; either may also be `{"file": "relative/path"}` (the file's
// content), and `{"file": ...}` alone is `{render: {file}}`. In a `.js` / `.mjs` module (its
// default export), `render` (or the definition itself) may also be a real function: it is
// turned back into source, so it must not close over anything from the module.

import { readFileSync } from "node:fs";
import { dirname, extname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { type Definition, type Directory, definitionOf } from "../core/directory.ts";
import type { Json } from "../core/types.ts";

function definitionFrom(def: unknown, base: string, where: string): Definition {
    const fileOf = (v: unknown) =>
        v && typeof v === "object" && typeof (v as { file?: unknown }).file === "string" && Object.keys(v).length === 1 ? (v as { file: string }).file : undefined;
    const read = (file: string) => readFileSync(resolve(base, file), "utf8").trim().replace(/;$/, "");
    const text = (v: unknown) => (typeof v === "function" ? functionSource(v) : fileOf(v) !== undefined ? read(fileOf(v)!) : v);
    try {
        if (typeof def === "string" || typeof def === "function" || fileOf(def) !== undefined) {
            return { render: text(def) as string };
        }
        if (!def || typeof def !== "object" || Array.isArray(def)) throw new Error("not an object");
        const obj: Record<string, unknown> = { ...(def as object) };
        if (obj.render !== undefined) obj.render = text(obj.render);
        if (obj.style !== undefined) obj.style = fileOf(obj.style) !== undefined ? read(fileOf(obj.style)!) : obj.style;
        return definitionOf(JSON.parse(JSON.stringify(obj)) as Json);
    } catch (e) {
        throw new Error(`${where}: ${(e as Error).message}`);
    }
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
            out[scope][name] = definitionFrom(def, base, `${scope} ${name}`);
        }
    }
    return out;
}
