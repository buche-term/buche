// The engine alone, as `dist/runtime.js`: a page with the host and nothing else, for tests (and
// embedding). The page that loads it says, before it does, where the host's events go
// (`window.__BUCHE_EVENTS`, a function) and the pool's options (`window.__BUCHE_OPTIONS`:
// `workers`, `hangMs`, `slowMs`); it drives the host as `window.__buche`. The workers' code is
// bundled in (`__BUCHE_WORKER__`, by scripts/build.mjs) and started from a `blob:` URL.

import { createHost, type Event } from "./host.ts";
import { defaultWorkers, mountPage } from "./theme.ts";

declare const __BUCHE_WORKER__: string;

const w = window as unknown as {
    __BUCHE_EVENTS?: (e: Event) => void;
    __BUCHE_OPTIONS?: { workers?: number; hangMs?: number; slowMs?: number };
    __buche?: unknown;
};

const container = mountPage(`
:root { color-scheme: dark; background: transparent; }
body { margin: 0; display: flow-root; }
.buche-page { padding: 2px 4px; }
`);
const options = w.__BUCHE_OPTIONS ?? {};
w.__buche = createHost({
    container,
    toProcess: (e) => w.__BUCHE_EVENTS?.(e),
    pool: {
        source: __BUCHE_WORKER__,
        size: options.workers ?? defaultWorkers(),
        ...(options.hangMs ? { hangMs: options.hangMs } : {}),
        ...(options.slowMs ? { slowMs: options.slowMs } : {}),
    },
});
