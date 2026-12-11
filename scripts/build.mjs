// Build: dist/page.js (buche's window: the engine's host, with the workers' code inside, as
// text, and the session speaking to the shell) and dist/runtime.js (the engine alone, driven
// through `window.__buche`: tests, embedding).

import { copyFileSync, readFileSync, watch as watchDir, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import * as esbuild from "esbuild";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const watch = process.argv.includes("--watch");

// (Style sheets are imported as text: native components adopt them into shadow roots.)
const browser = { bundle: true, format: "iife", platform: "browser", target: "es2022", minify: false, legalComments: "none", loader: { ".css": "text" } };

/** A confined component's bundle, as one source (an expression: its definition, the
 *  module's export by that name). */
async function component(entry, name = "default") {
    const out = await esbuild.build({ ...browser, entryPoints: [join(root, entry)], write: false, globalName: "__component" });
    // (SES rejects source holding `<!--` or `-->` (HTML comments, in browsers' sloppy scripts),
    // even in a string or a regular expression, as parsers of HTML and markdown have them:
    // escaped, they mean the same there. Checked: it must still compile.)
    const text = out.outputFiles[0].text.replace(/<!--/g, "<\\!--").replace(/-->/g, "--\\>");
    const source = `(() => { ${text}; return __component[${JSON.stringify(name)}]; })()`;
    new vm.Script(source, { filename: entry });
    return source;
}

/** The stdlib's bundled components: name -> source. */
const BUNDLED = {
    "buche:carreau": ["src/components/carreau/index.ts"],
    "buche:pty": ["src/components/pty/index.ts", "pty"],
    "buche:pty-line": ["src/components/pty/index.ts", "line"],
    "buche:table": ["src/components/table/index.ts"],
    "buche:editor": ["src/components/editor/index.ts"],
    "buche:agent": ["src/components/agent/index.ts"],
    "buche:webpage": ["src/components/webpage/index.ts"],
    "buche:html": ["src/components/html/index.ts"],
    "buche:entry": ["src/components/shell/index.ts", "entry"],
    "buche:prompt": ["src/components/shell/index.ts", "prompt"],
    "buche:nest": ["src/components/shell/index.ts", "nest"],
};

/** The worker's bundle, as text (bundled components inside). */
async function worker() {
    const bundled = {};
    for (const [name, [entry, exp]] of Object.entries(BUNDLED)) {
        bundled[name] = await component(entry, exp);
    }
    const out = await esbuild.build({
        ...browser,
        entryPoints: [join(root, "src/worker/entry.ts")],
        write: false,
        define: { __BUCHE_BUNDLED__: JSON.stringify(bundled) },
    });
    return out.outputFiles[0].text;
}

/** The window's page (Electron loads it; the web server serves it: src/server/web.ts). */
function pageHtml() {
    const js = readFileSync(join(root, "dist/page.js"), "utf8").replace(/<\/script/gi, "<\\/script");
    return `<!doctype html><html><head><meta charset="utf-8"><title>buche</title></head><body><script>${js}</script></body></html>`;
}

async function buildAll() {
    const workerSource = await worker();
    await Promise.all([
        esbuild.build({
            ...browser,
            entryPoints: [join(root, "src/host/entry.ts")],
            outfile: join(root, "dist/runtime.js"),
            define: { __BUCHE_WORKER__: JSON.stringify(workerSource) },
        }),
        esbuild.build({
            ...browser,
            entryPoints: [join(root, "src/page/main.ts")],
            outfile: join(root, "dist/page.js"),
            define: { __BUCHE_WORKER__: JSON.stringify(workerSource) },
        }),
        // (A session's server: run detached, by Node or by Electron as Node.)
        esbuild.build({
            entryPoints: [join(root, "src/server/session.ts")],
            outfile: join(root, "dist/session.mjs"),
            bundle: true,
            format: "esm",
            // (CommonJS inside (Babel, in Endo's module compiler) requires Node's own modules.)
            banner: { js: 'import { createRequire as __bucheRequire } from "node:module"; const require = __bucheRequire(import.meta.url);' },
            platform: "node",
            target: "node22",
        }),
        esbuild.build({
            entryPoints: [join(root, "electron/main.ts")],
            outfile: join(root, "dist/electron/main.cjs"),
            bundle: true,
            format: "cjs",
            platform: "node",
            target: "node22",
            external: ["electron"],
        }),
    ]);
    writeFileSync(join(root, "dist/index.html"), pageHtml());
    copyFileSync(join(root, "electron/preload.cjs"), join(root, "dist/electron/preload.cjs"));
    copyFileSync(join(root, "electron/webview-preload.cjs"), join(root, "dist/electron/webview-preload.cjs"));
    // (The app icon: assets/buche.svg, rasterized by hand into buche.png; nativeImage reads SVG only on Linux.)
    copyFileSync(join(root, "assets/buche.png"), join(root, "dist/electron/buche.png"));
    // (The packaged app's manifest: electron-builder packages dist/ as is (electron-builder.yml).)
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    const manifest = { name: "buche", productName: "Buche", version: pkg.version, description: pkg.description, author: "Olivier Breuleux", main: "electron/main.cjs" };
    writeFileSync(join(root, "dist/package.json"), `${JSON.stringify(manifest, null, 2)}\n`);
}

await buildAll();
if (watch) {
    // (Everything again on any change, once things settle: the worker's bundle is in the others.)
    let timer = null;
    let running = Promise.resolve();
    const rebuild = () => {
        clearTimeout(timer);
        timer = setTimeout(() => {
            running = running.then(() => buildAll().then(() => console.error("built"), console.error));
        }, 100);
    };
    for (const dir of ["src", "electron"]) watchDir(join(root, dir), { recursive: true }, rebuild);
    console.error("watching...");
}
