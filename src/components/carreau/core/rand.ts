// Random numbers, for ids and names. In a compartment, `Math.random` is
// disabled (SES); the worker endows `crypto.getRandomValues` instead.

const g = globalThis as { crypto?: { getRandomValues(a: Uint32Array): Uint32Array } };

export function random(): number {
    if (g.crypto?.getRandomValues) {
        return g.crypto.getRandomValues(new Uint32Array(1))[0]! / 2 ** 32;
    }
    return Math.random();
}
