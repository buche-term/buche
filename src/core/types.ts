// Plain JSON: what the state, the overlay and every message are made of.

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

export type JsonObject = { [key: string]: Json };

export function isRecord(value: unknown): value is JsonObject {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** How a node is drawn: a component's name, and parameters for it. */
export interface Spec {
    name: string;
    params: JsonObject;
}

/** `$component` is a name, or `{name, ...params}`. */
export function specOf(node: Json | undefined, override?: Json, fallback = "buche:json"): Spec {
    const given = override ?? (isRecord(node) ? node.$component : undefined);
    if (typeof given === "string") {
        return { name: given, params: {} };
    }
    if (isRecord(given) && typeof given.name === "string") {
        const { name, ...params } = given;
        return { name: name as string, params };
    }
    return { name: fallback, params: {} };
}
