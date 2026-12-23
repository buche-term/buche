// buche with a real shell (coquille), through the web server: the protocol on fd 3 (its greeting, $BUCHE_CHANNEL), the
// shell's view (its prompt, `buche:prompt`; its commands' cells, `buche:entry`; a shell it runs,
// `buche:nest`), commands' terminals (the emulator runs in cq), programs that draw on their own
// channel, cq in cq. `npm run e2e`, after `npm run build`; needs cq (see ./shell-lib.mjs).

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { useBrowser } from "./lib.mjs";
import { cq, skip, tempHome, useServer, waitFor } from "./shell-lib.mjs";

const { home, env } = tempHome("buche-shell-");
const work = join(home, "work");
mkdirSync(join(work, "subdir_alpha"), { recursive: true });
writeFileSync(
    join(work, "counter.sh"),
    `[ -S /dev/fd/3 ] || exit 1
send() { printf '%s\\n' "$1" >&3; }
send '{"protocol":1}'
send '{"type":"components","components":{"counter":"(node, ctx) => ctx.h(\\"button\\", {class: \\"inc\\", onClick: () => ctx.send({action: \\"inc\\"})}, \\"clicked \\" + node.n)"}}'
send '{"type":"state","state":{"$component":"counter","n":0}}'
n=0
while IFS= read -r line <&3; do
  case "$line" in
    *'"inc"'*) n=$((n + 1)); send "{\\"type\\":\\"patch\\",\\"patch\\":[{\\"op\\":\\"replace\\",\\"path\\":\\"/n\\",\\"value\\":$n}]}" ;;
  esac
done
`,
);

writeFileSync(
    join(work, "aware.sh"),
    `[ -S /dev/fd/3 ] || exit 1
send() { printf '%s\\n' "$1" >&3; }
send '{"protocol":1}'
send '{"type":"components","components":{"aware":"(node, ctx) => ctx.h(\\"span\\", {class: \\"aware\\"}, ctx.ended ? \\"it ended\\" : \\"running\\")"}}'
send '{"type":"state","state":{"$component":"aware","$statusAware":true}}'
while IFS= read -r line <&3; do :; done
`,
);

writeFileSync(
    join(work, "both.sh"),
    `[ -S /dev/fd/3 ] || exit 1
send() { printf '%s\\n' "$1" >&3; }
send '{"protocol":1}'
send '{"type":"components","components":{"both":"(node, ctx) => ctx.h(\\"span\\", {class: \\"both\\"}, \\"drawn\\")"}}'
send '{"type":"state","state":{"$component":"both"}}'
sleep 0.3
echo printed-line
while IFS= read -r line <&3; do :; done
`,
);

writeFileSync(
    join(work, "stream.sh"),
    `[ -S /dev/fd/3 ] || exit 1
send() { printf '%s\\n' "$1" >&3; }
send '{"protocol":1}'
send '{"type":"policy","policy":{"/items":{"stream":true,"search":["name"],"retention":{"last":5}}}}'
send '{"type":"state","state":{"items":[]}}'
i=0
while [ $i -lt 20 ]; do send "{\\"type\\":\\"patch\\",\\"patch\\":[{\\"op\\":\\"add\\",\\"path\\":\\"/items/-\\",\\"value\\":{\\"name\\":\\"item $i\\"}}]}"; i=$((i + 1)); done
send '{"type":"patch","patch":[{"op":"replace","path":"/items/18/name","value":"eighteen"}]}'
send '{"type":"patch","patch":[{"op":"replace","path":"/items/2/name","value":"dropped"}]}'
while IFS= read -r line <&3; do :; done
`,
);

// (A program with an editor: it answers a save by putting text of its own in it.)
writeFileSync(
    join(work, "editor.py"),
    `import json, os
fd = json.loads(os.environ["BUCHE_CHANNEL"])["fd"]
def send(m): os.write(fd, (json.dumps(m) + "\\n").encode())
send({"protocol": 1})
send({"type": "state", "state": {"$component": "buche:editor", "value": "x = 1\\n", "language": "python"}})
buf = b""
while True:
    chunk = os.read(fd, 65536)
    if not chunk: break
    buf += chunk
    while b"\\n" in buf:
        line, buf = buf.split(b"\\n", 1)
        m = json.loads(line)
        d = m.get("data") or {}
        if d.get("editor") == "save":
            send({"type": "patch", "patch": [{"op": "replace", "path": "/value", "value": "saved: " + d["value"]}]})
`,
);

// (A webpage, at the URL given.)
writeFileSync(
    join(work, "webpage.py"),
    `import json, os, sys
fd = json.loads(os.environ["BUCHE_CHANNEL"])["fd"]
def send(m): os.write(fd, (json.dumps(m) + "\\n").encode())
send({"protocol": 1})
send({"type": "state", "state": {"$component": "buche:webpage", "url": sys.argv[1]}})
while os.read(fd, 65536): pass
`,
);

// (A frame component: its button commits to its node and tells the process, which answers.)
writeFileSync(
    join(work, "frame.py"),
    `import json, os
fd = json.loads(os.environ["BUCHE_CHANNEL"])["fd"]
def send(m): os.write(fd, (json.dumps(m) + "\\n").encode())
HTML = """<div id="out">...</div><button id="b">inc</button><input id="i">
<script>
buche.subscribe((node) => { document.getElementById("out").textContent = "n " + node.n + " echo " + node.echo; });
document.getElementById("b").onclick = () => { buche.set("n", buche.node.n + 1); buche.send({clicked: buche.node.n + 1}); };
</script>"""
send({"protocol": 1})
send({"type": "components", "components": {"counter": {"frame": HTML}}})
send({"type": "state", "state": {"$component": "counter", "n": 0, "echo": 0}})
buf = b""
while True:
    chunk = os.read(fd, 65536)
    if not chunk: break
    buf += chunk
    while b"\\n" in buf:
        line, buf = buf.split(b"\\n", 1)
        d = json.loads(line).get("data") or {}
        if "clicked" in d:
            send({"type": "patch", "patch": [{"op": "replace", "path": "/echo", "value": d["clicked"]}]})
`,
);

// (A library of files: a component in a module importing another, with its style sheet. The
// proofs: HMAC-SHA256 with the salt the shell gave it. `steal.py` names its library without
// having declared it.)
mkdirSync(join(work, "chartlib"), { recursive: true });
writeFileSync(join(work, "chartlib", "util.js"), "export const twice = (x) => x * 2;\n");
writeFileSync(
    join(work, "chartlib", "chart.js"),
    `import { twice } from "./util.js";
export function chart(node, ctx) {
    return ctx.h("button", { class: "chart", onClick: () => ctx.send({ clicked: twice(node.n) }) }, "twice " + twice(node.n));
}
`,
);
writeFileSync(join(work, "chartlib", "chart.css"), ".chart { color: rgb(1, 2, 3); }\n");
writeFileSync(
    join(work, "lib.py"),
    `import hashlib, hmac, json, os
fd = json.loads(os.environ["BUCHE_CHANNEL"])["fd"]
salt = json.loads(os.environ["BUCHE_CHANNEL"])["lib_salt"].encode()
def send(m): os.write(fd, (json.dumps(m) + "\\n").encode())
here = os.path.join(os.getcwd(), "chartlib")
def entry(name, mime):
    path = os.path.join(here, name)
    return {"file": path, "mimetype": mime, "proof": hmac.new(salt, open(path, "rb").read(), hashlib.sha256).hexdigest()}
LIB = "chartlib-0123456789abcdef"
send({"protocol": 1})
send({"type": "library", "id": LIB, "files": {"chart.js": entry("chart.js", "text/javascript"),
    "util.js": entry("util.js", "text/javascript"), "chart.css": entry("chart.css", "text/css")}})
send({"type": "components", "components": {"chart": {"module": f"/{LIB}/chart.js", "export": "chart", "style": {"file": f"/{LIB}/chart.css"}}}})
send({"type": "state", "state": {"$component": "chart", "n": 21}})
buf = b""
while True:
    chunk = os.read(fd, 65536)
    if not chunk: break
    buf += chunk
    while b"\\n" in buf:
        line, buf = buf.split(b"\\n", 1)
        d = json.loads(line).get("data") or {}
        if "clicked" in d:
            send({"type": "patch", "patch": [{"op": "replace", "path": "/n", "value": d["clicked"]}]})
`,
);
writeFileSync(
    join(work, "steal.py"),
    `import json, os
fd = json.loads(os.environ["BUCHE_CHANNEL"])["fd"]
def send(m): os.write(fd, (json.dumps(m) + "\\n").encode())
send({"protocol": 1})
send({"type": "components", "components": {"stolen": {"module": "/chartlib-0123456789abcdef/chart.js", "export": "chart"}}})
send({"type": "state", "state": {"$component": "stolen", "n": 1}})
while os.read(fd, 65536): pass
`,
);
// (A library by hash whose content its declarer doesn't have: it knows chart.js's hash, and
// answers with something else.)
writeFileSync(
    join(work, "liar.py"),
    `import hashlib, json, os
fd = json.loads(os.environ["BUCHE_CHANNEL"])["fd"]
def send(m): os.write(fd, (json.dumps(m) + "\\n").encode())
known = hashlib.sha256(open(os.path.join(os.getcwd(), "chartlib", "chart.js"), "rb").read()).hexdigest()
send({"protocol": 1})
send({"type": "library", "id": "liar-0123456789abcdef", "files": {"chart.js": {"hash": known, "mimetype": "text/javascript"}}})
send({"type": "components", "components": {"lied": {"module": "/liar-0123456789abcdef/chart.js", "export": "chart"}}})
send({"type": "state", "state": {"$component": "lied", "n": 1}})
buf = b""
while True:
    chunk = os.read(fd, 65536)
    if not chunk: break
    buf += chunk
    while b"\\n" in buf:
        line, buf = buf.split(b"\\n", 1)
        m = json.loads(line)
        if m.get("type") == "want" and "hash" in m:
            send({"type": "blob", "hash": m["hash"], "content": "export const chart = () => null;", "encoding": "utf-8"})
`,
);

// (Libraries served at scopes' roots: a frame from a library (a module importing another, a bare
// name through the import map to a second library, a style sheet), a confined component with an
// image and a background from its library; and another command's library, to be out of reach.)
const FRAMELIB = "framelib-0123456789abcdef";
const SHAREDLIB = "sharedlib-0123456789abcdef";
const OTHERLIB = "otherlib-0123456789abcdef";
for (const d of ["framelib", "sharedlib", "otherlib"]) mkdirSync(join(work, d), { recursive: true });
writeFileSync(join(work, "framelib", "index.html"), `<!doctype html><html><head><link rel="stylesheet" href="style.css"></head>
<body><div id="out">...</div><button id="b">more</button><script type="module" src="main.js"></script></body></html>`);
writeFileSync(join(work, "framelib", "main.js"), `import { twice } from "./util.js";
import { label } from "shared";
buche.subscribe((node) => { document.getElementById("out").textContent = label + " " + twice(node.n); });
document.getElementById("b").onclick = () => buche.send({ more: true });
`);
writeFileSync(join(work, "framelib", "util.js"), "export const twice = (x) => x * 2;\n");
writeFileSync(join(work, "framelib", "style.css"), "#out { color: rgb(4, 5, 6); }\n");
writeFileSync(join(work, "framelib", "pic.js"), `export const pic = (node, ctx) => ctx.h("div", { class: "pic" }, ctx.h("img", { class: "dot", src: "/${FRAMELIB}/dot.svg" }));\n`);
writeFileSync(join(work, "framelib", "pic.css"), ".pic { width: 20px; height: 20px; background: url(dot.svg); }\n");
writeFileSync(join(work, "framelib", "dot.svg"), '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><circle cx="5" cy="5" r="5" fill="red"/></svg>');
writeFileSync(join(work, "sharedlib", "label.js"), 'export const label = "twice:";\n');
writeFileSync(join(work, "otherlib", "secret.js"), "export const secret = 1;\n");
// Blobs (coquille's blob.rs): a file (by range), inline content (an image), and a stream the
// program answers for itself (its first 4 bytes "gone").
writeFileSync(
    join(work, "blobs.py"),
    `import base64, hashlib, hmac, json, os
fd = json.loads(os.environ["BUCHE_CHANNEL"])["fd"]
salt = json.loads(os.environ["BUCHE_CHANNEL"])["lib_salt"].encode()
def blob_proof(data):
    size = len(data)
    h, p = min(65536, size), min(4096, size)
    msg = b"%d\\n" % size + data[:h]
    for i in range(16):
        d = hmac.new(salt, b"sample %d" % i, hashlib.sha256).digest()
        o = int.from_bytes(d[:8], "big") % (size - p + 1)
        msg += data[o:o + p]
    msg += data[size - h:]
    return hmac.new(salt, msg, hashlib.sha256).hexdigest()
def send(m): os.write(fd, (json.dumps(m) + "\\n").encode())
path = os.path.join(os.getcwd(), "data.bin")
data = bytes(i % 251 for i in range(300000))
open(path, "wb").write(data)
STREAM = b"0123456789abcdef"
SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="8"><rect width="12" height="8" fill="blue"/></svg>'
VIEW = """(node, ctx) => ctx.h("div", { class: "blobs", "data-file": node.file.$blob, "data-size": String(node.file.size), "data-stream": node.live.$blob },
  ctx.h("img", { class: "pic", src: "/blob/" + node.pic.$blob }))"""
send({"protocol": 1})
send({"type": "components", "components": {"blobs": VIEW}})
send({"type": "state", "state": {"$component": "blobs",
    "file": {"$blob": {"file": path, "proof": blob_proof(data)}, "mimetype": "application/octet-stream"},
    "pic": {"$blob": {"content": SVG}, "mimetype": "image/svg+xml"},
    "live": {"$blob": {"stream": "s"}, "mimetype": "text/plain"}}})
buf = b""
while True:
    chunk = os.read(fd, 65536)
    if not chunk: break
    buf += chunk
    while b"\\n" in buf:
        line, buf = buf.split(b"\\n", 1)
        m = json.loads(line)
        if m.get("type") == "want":
            start, end = m["range"]
            if start < 4:
                send({"type": "blob", "blob": m["blob"], "id": m["id"], "error": "gone"})
            else:
                send({"type": "blob", "blob": m["blob"], "id": m["id"], "offset": start, "size": len(STREAM),
                      "content": base64.b64encode(STREAM[start:end]).decode()})
`,
);
// A stage after blobs.py reading its blobs (blob.rs): bytes of its file, of its stream (and some
// "gone"), and of a reference not in the pipeline (refused); what it got, in its own state.
writeFileSync(
    join(work, "stagewant.py"),
    `import base64, json, os
fd = json.loads(os.environ["BUCHE_CHANNEL"])["fd"]
def send(m): os.write(fd, (json.dumps(m) + "\\n").encode())
send({"protocol": 1, "reads": True})
got, asked, buf = {}, False, b""
while len(got) < 4:
    chunk = os.read(fd, 65536)
    if not chunk: break
    buf += chunk
    while b"\\n" in buf:
        line, buf = buf.split(b"\\n", 1)
        m = json.loads(line)
        if m.get("type") == "state" and not asked:
            asked, st = True, m["state"]
            send({"type": "want", "blob": st["file"]["$blob"], "range": [1000, 1004], "id": "file"})
            send({"type": "want", "blob": st["live"]["$blob"], "range": [4, 10], "id": "stream"})
            send({"type": "want", "blob": st["live"]["$blob"], "range": [0, 3], "id": "gone"})
            send({"type": "want", "blob": "sha256:" + "0" * 64, "range": [0, 3], "id": "unknown"})
        elif m.get("type") == "blob":
            got[m["id"]] = m.get("error") or list(base64.b64decode(m["content"]))
send({"type": "components", "components": {"got": """(node, ctx) => ctx.h("div", { class: "stagewant", "data-got": JSON.stringify(node.got) })"""}})
send({"type": "state", "state": {"$component": "got", "got": {k: (v if isinstance(v, list) else ("gone" if v == "gone" else "refused")) for k, v in got.items()}}})
import time
time.sleep(1)
`,
);
// Media in a cell, playing when its process ends (3 s in): a WAV (10 s of a tone), as a blob.
writeFileSync(
    join(work, "media.py"),
    `import hashlib, hmac, json, math, os, struct
fd = json.loads(os.environ["BUCHE_CHANNEL"])["fd"]
salt = json.loads(os.environ["BUCHE_CHANNEL"])["lib_salt"].encode()
def blob_proof(data):
    size = len(data)
    h, p = min(65536, size), min(4096, size)
    msg = b"%d\\n" % size + data[:h]
    for i in range(16):
        d = hmac.new(salt, b"sample %d" % i, hashlib.sha256).digest()
        o = int.from_bytes(d[:8], "big") % (size - p + 1)
        msg += data[o:o + p]
    msg += data[size - h:]
    return hmac.new(salt, msg, hashlib.sha256).hexdigest()
def send(m): os.write(fd, (json.dumps(m) + "\\n").encode())
rate, n = 8000, 80000
pcm = b"".join(struct.pack("<h", int(8000 * math.sin(i * 0.3))) for i in range(n))
data = b"RIFF" + struct.pack("<I", 36 + len(pcm)) + b"WAVEfmt " + struct.pack("<IHHIIHH", 16, 1, 1, rate, rate * 2, 2, 16) + b"data" + struct.pack("<I", len(pcm)) + pcm
path = os.path.join(os.getcwd(), "tone.wav")
open(path, "wb").write(data)
proof = blob_proof(data)
send({"protocol": 1})
send({"type": "components", "components": {"media": """(node, ctx) => ctx.h("audio", { class: "tone", src: "/blob/" + node.tone.$blob, controls: true })"""}})
send({"type": "state", "state": {"$component": "media", "tone": {"$blob": {"file": path, "proof": proof}, "mimetype": "audio/wav"}}})
import time
time.sleep(3)
`,
);
const LIBDIR_PY = `import hashlib, hmac, json, os, sys
fd = json.loads(os.environ["BUCHE_CHANNEL"])["fd"]
salt = json.loads(os.environ["BUCHE_CHANNEL"])["lib_salt"].encode()
def send(m): os.write(fd, (json.dumps(m) + "\\n").encode())
MIME = {".js": "text/javascript", ".css": "text/css", ".html": "text/html", ".svg": "image/svg+xml"}
def library(lib_id, d, import_map=None):
    files = {}
    for name in os.listdir(d):
        path = os.path.join(os.getcwd(), d, name)
        data = open(path, "rb").read()
        files[name] = {"file": path, "mimetype": MIME[os.path.splitext(name)[1]], "proof": hmac.new(salt, data, hashlib.sha256).hexdigest()}
    m = {"type": "library", "id": lib_id, "files": files}
    if import_map: m["import_map"] = import_map
    send(m)
send({"protocol": 1})
`;
writeFileSync(
    join(work, "framelib.py"),
    LIBDIR_PY +
        `library("${SHAREDLIB}", "sharedlib")
library("${FRAMELIB}", "framelib", {"shared": "/${SHAREDLIB}/label.js"})
send({"type": "components", "components": {
    "viewer": {"frame": "/${FRAMELIB}/index.html"},
    "pic": {"module": "/${FRAMELIB}/pic.js", "export": "pic", "style": {"file": "/${FRAMELIB}/pic.css"}}}})
send({"type": "state", "state": {"$component": "buche:json", "viewer": {"$component": "viewer", "n": 21}, "pic": {"$component": "pic"}}})
buf = b""
while True:
    chunk = os.read(fd, 65536)
    if not chunk: break
    buf += chunk
    while b"\\n" in buf:
        line, buf = buf.split(b"\\n", 1)
        d = json.loads(line).get("data") or {}
        if d.get("more"):
            send({"type": "patch", "patch": [{"op": "replace", "path": "/viewer/n", "value": 50}]})
`,
);
writeFileSync(join(work, "otherlib.py"), LIBDIR_PY + `library("${OTHERLIB}", "otherlib")\nsend({"type": "state", "state": {"other": True}})\nwhile os.read(fd, 65536): pass\n`);

// (A program that refuses to close: asked to end (SIGTERM), it sets `$closing` back to false.)
writeFileSync(
    join(work, "refuse.py"),
    `import json, os, signal
fd = json.loads(os.environ["BUCHE_CHANNEL"])["fd"]
def send(m): os.write(fd, (json.dumps(m) + "\\n").encode())
send({"protocol": 1})
send({"type": "components", "components": {"stubborn": "(node, ctx) => ctx.h(\\"span\\", {class: \\"stubborn\\"}, node.$closing ? \\"asked to close\\" : \\"here\\")"}})
send({"type": "state", "state": {"$component": "stubborn"}})
signal.signal(signal.SIGTERM, lambda *_: send({"type": "patch", "patch": [{"op": "add", "path": "/$closing", "value": False}]}))
while True:
    try:
        if not os.read(fd, 65536): break
    except InterruptedError:
        pass
`,
);

const browser = useBrowser({ skip });
const server = useServer({ cwd: work, env });

/** Find an element through shadow roots (in the page). */
const DEEP = `(sel, all) => {
    const out = [];
    const walk = (root) => { for (const el of root.querySelectorAll("*")) { if (el.matches(sel)) out.push(el); if (el.shadowRoot) walk(el.shadowRoot); } };
    walk(document);
    return all ? out : out[0] ?? null;
}`;

async function open() {
    const page = await browser().newPage({ viewport: { width: 900, height: 600 } });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => m.type() === "warning" && /buche/.test(m.text()) && errors.push(m.text()));
    await page.goto(server().url);
    // (The window is a carreau workspace holding every process's cells, by key: the shell's
    // prompt is `cq/prompt`, its commands' cells `cq/<id>`; a shell it runs, `cq/<id>:ui/...`.)
    const view = () => page.evaluate(() => window.__buche.snapshot().state ?? null);
    const cellsOf = async (proc = "cq") => {
        const cells = (await view())?.cells ?? {};
        const depth = proc.split("/").length;
        const unwrap = (n) => { for (let i = 1; i < depth; i++) n = n?.n; return n; };
        return Object.entries(cells)
            .filter(([k]) => k.startsWith(`${proc}/`) && !k.slice(proc.length + 1).includes("/"))
            .map(([k, n]) => [k.slice(proc.length + 1), unwrap(n)]);
    };
    const prompt = async (proc = "cq") => (await cellsOf(proc)).find(([id]) => id === "prompt")?.[1] ?? null;
    const shell = async () => ({ prompt: await prompt() });
    await waitFor(page, async () => (await prompt())?.context);
    await promptFocused(page);
    /** A process's commands' cells, in order. */
    const entries = async (proc = "cq") =>
        (await cellsOf(proc)).filter(([id]) => /^\d+$/.test(id)).sort((a, b) => a[0] - b[0]).map(([, n]) => n);
    /** The text an entry's terminal shows (its lines with something). */
    const output = async (i) => {
        const e = (await entries())[i];
        return (e?.term?.lines ?? []).map((l) => l.runs.map((r) => r.t).join("")).filter(Boolean);
    };
    const run = async (command) => {
        const n = (await entries()).length;
        await page.keyboard.type(command);
        await page.keyboard.press("Enter");
        await waitFor(page, async () => (await entries()).length > n);
    };
    const settled = async (i) => waitFor(page, async () => (await entries())[i]?.status && (await entries())[i].status !== "running");
    const click = async (sel) => {
        const box = await page.evaluate(`(${DEEP})(${JSON.stringify(sel)})?.getBoundingClientRect().toJSON()`);
        assert.ok(box, `no ${sel}`);
        await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    };
    return { page, errors, view, shell, prompt, entries, cellsOf, output, run, settled, click };
}

/** Wait until the prompt's field has the focus (it comes back once a command ends). */
async function promptFocused(page) {
    await waitFor(page, () =>
        page.evaluate(() => {
            let a = document.activeElement;
            while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement;
            return a?.tagName === "TEXTAREA";
        }),
    );
}

test("shell: commands run, their output is drawn from the emulator's screen", { skip }, async () => {
    const { page, errors, entries, output, run, settled } = await open();
    await run("echo hello; printf '\\033[1;31mred\\033[0m\\n'");
    await settled(1);
    assert.deepEqual(await output(0), ["hello"]);
    const red = (await entries())[1].term.lines[0].runs[0];
    assert.deepEqual(red, { t: "red", s: { fg: 1, b: 1 } });
    assert.equal((await entries())[0].status, "success");
    // Drawn: the line is in the page.
    const drawn = await page.evaluate(`(${DEEP})(".l", true).map((e) => e.textContent).filter(Boolean)`);
    assert.ok(drawn.includes("hello") && drawn.includes("red"), JSON.stringify(drawn));
    // A failure, with its code.
    await run("sh -c 'exit 3'");
    await settled(2);
    assert.equal((await entries())[2].status, "error");
    assert.equal((await entries())[2].code, 3);
    assert.deepEqual(errors, []);
    await page.close();
});

test("shell: terminals take what is typed; a full-screen program; the prompt gets the focus back", { skip }, async () => {
    const { page, errors, entries, output, run, settled } = await open();
    await run("cat");
    await page.waitForTimeout(300);
    await page.keyboard.type("typed into cat");
    await page.keyboard.press("Enter");
    await waitFor(page, async () => (await output(0)).length >= 2);
    assert.deepEqual(await output(0), ["typed into cat", "typed into cat"]);
    await page.keyboard.press("Control+c");
    await settled(0);
    // The prompt has the focus again.
    await run("vim -u NONE -c 'set nomore' /etc/hosts");
    await waitFor(page, async () => (await entries())[1]?.term?.alt);
    assert.ok((await output(1)).some((l) => l.includes("localhost")));
    await page.keyboard.type(":q");
    await page.keyboard.press("Enter");
    await settled(1);
    assert.equal((await entries())[1].term.alt, false);
    // The terminal answered vim's queries itself (no hang): it ended cleanly.
    assert.equal((await entries())[1].status, "success");
    assert.deepEqual(errors, []);
    await page.close();
});

test("shell: in the prompt, Ctrl+W deletes the word before the caret (macOS: elsewhere it's buche's Mod+W), Escape clears it", { skip }, async () => {
    const { page, errors } = await open();
    // (What the field holds: the shell hears of it as it parses, not at each key.)
    const field = () => page.evaluate(`(${DEEP})(".prompt textarea")?.value`);
    await page.keyboard.type("git commit -m foo");
    await waitFor(page, async () => (await field()) === "git commit -m foo");
    if (process.platform === "darwin") {
        for (const left of ["git commit -m ", "git commit -", "git commit "]) {
            await page.keyboard.press("Control+w");
            await waitFor(page, async () => (await field()) === left);
        }
        // (The caret where the word was: what's typed goes there.)
        await page.keyboard.type("x");
        await waitFor(page, async () => (await field()) === "git commit x");
    }
    await page.keyboard.press("Escape");
    await waitFor(page, async () => (await field()) === "");
    // (Empty: Escape isn't the prompt's; typing goes on as before.)
    await page.keyboard.press("Escape");
    await page.keyboard.type("ls");
    await waitFor(page, async () => (await field()) === "ls");
    assert.deepEqual(errors, []);
    await page.close();
});

test("shell: completion, history, cd, clear", { skip }, async () => {
    const { page, errors, shell, entries, output, run, settled } = await open();
    await page.keyboard.type("cd sub");
    await page.keyboard.press("Tab");
    await waitFor(page, async () => (await shell()).prompt.text === "cd subdir_alpha/");
    await page.keyboard.press("Enter");
    await waitFor(page, async () => (await entries()).length === 1);
    await run("pwd");
    await settled(1);
    assert.match((await output(1))[0], /subdir_alpha$/);
    await promptFocused(page);
    await page.keyboard.press("ArrowUp");
    await waitFor(page, async () => (await shell()).prompt.text === "pwd");
    await page.keyboard.press("ArrowUp");
    await waitFor(page, async () => (await shell()).prompt.text === "cd subdir_alpha/");
    // (What history put there, rubbed out.)
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.press("Backspace");
    await page.keyboard.type("clear");
    await page.keyboard.press("Enter");
    // (What has ended goes: `clear` itself too, once it has.)
    await waitFor(page, async () => (await entries()).every((e) => /clear/.test(JSON.stringify(e.submission))));
    assert.deepEqual(errors, []);
    await page.close();
});

test("shell: a program's own channel (fd 3) draws in its entry; its messages go back to it", { skip }, async () => {
    const { page, errors, entries, run, click } = await open();
    await run("sh counter.sh");
    await waitFor(page, async () => (await entries())[0]?.ui?.$component === "counter");
    await waitFor(page, () => page.evaluate(`!!(${DEEP})("button.inc")`));
    await click("button.inc");
    await click("button.inc");
    await waitFor(page, async () => (await entries())[0].ui.n === 2);
    assert.match(await page.evaluate(`(${DEEP})("button.inc").textContent`), /clicked 2/);
    // Killed (Alt+Q K, from the prompt): what it drew is veiled and locked (it doesn't say it
    // shows its end itself).
    await page.keyboard.press("ControlOrMeta+KeyP");
    await promptFocused(page);
    await page.keyboard.down("Alt");
    await page.keyboard.press("KeyQ");
    await page.keyboard.press("KeyK");
    await page.keyboard.up("Alt");
    await waitFor(page, async () => (await entries())[0].ui.$ended === true);
    await waitFor(page, () => page.evaluate(`(${DEEP})("buche-b[data-veiled]")?.inert === true`));
    assert.deepEqual(errors, []);
    await page.close();
});

test("shell: a program that draws and prints has its output in a tab beside, what it drew in front", { skip }, async () => {
    const { page, errors, cellsOf, run } = await open();
    await run("sh both.sh");
    await waitFor(page, async () => (await cellsOf()).some(([id]) => id.endsWith(".out")));
    const cells = Object.fromEntries(await cellsOf());
    const id = Object.keys(cells).find((k) => k.endsWith(".out")).slice(0, -4);
    assert.equal(cells[id].ui.$component, "both");
    assert.equal(cells[id].term, undefined);
    assert.match(JSON.stringify(cells[`${id}.out`].term.lines), /printed-line/);
    // (Its output's tab: the terminal's look, its program's name in monospace and a console icon.)
    assert.deepEqual(cells[`${id}.out`].$tab.label, { parts: [{ text: "sh", style: "mono" }] });
    assert.equal(cells[`${id}.out`].$tab.icon.mask, true);
    // (One pane, two tabs: what it drew in front.)
    const bar = await page.evaluate(`(() => {
        const all = (${DEEP})(".carreau-tabbar", true);
        const bar = all.find((b) => [...b.querySelectorAll(".carreau-tab")].some((t) => t.textContent.trim() === "sh"));
        return bar && [...bar.querySelectorAll(".carreau-tab")].map((t) => t.textContent.trim() + (t.classList.contains("active") ? "*" : ""));
    })()`);
    assert.equal(bar.length, 2, JSON.stringify(bar));
    assert.equal(bar[1], "sh");
    assert.ok(bar[0].endsWith("*"), JSON.stringify(bar));
    assert.deepEqual(errors, []);
    await page.close();
});

test("shell: a program's policy: buche keeps the last items of its stream, and translates its patches", { skip }, async () => {
    const { page, errors, entries, run } = await open();
    await run("sh stream.sh");
    await waitFor(page, async () => (await entries())[0]?.ui?.items?.some((x) => x.name === "eighteen"));
    const items = (await entries())[0].ui.items.map((x) => x.name);
    assert.deepEqual(items, ["item 15", "item 16", "item 17", "eighteen", "item 19"]);
    assert.deepEqual(errors, []);
    await page.close();
});

test("shell: buche:editor: typing is committed and told; the process's value replaces the text", { skip }, async () => {
    const { page, errors, entries, run, click } = await open();
    await run("python3 editor.py");
    await waitFor(page, () => page.evaluate(`(${DEEP})(".cm-content")?.textContent === "x = 1"`));
    await click(".cm-content");
    await page.keyboard.press("ControlOrMeta+End");
    await page.keyboard.type("y = 2");
    await waitFor(page, async () => (await entries())[0]?.ui?.value === "x = 1\ny = 2");
    await page.keyboard.press("ControlOrMeta+KeyS");
    await waitFor(page, () => page.evaluate(`(${DEEP})(".cm-content")?.innerText.startsWith("saved: x = 1")`));
    assert.deepEqual(errors, []);
    await page.close();
});

test("shell: a frame component: drawn in a sandboxed frame from its node; it commits, it's told; buche's keys work in it", { skip }, async () => {
    const { page, errors, entries, run } = await open();
    await run("python3 frame.py");
    await waitFor(page, () => page.evaluate(`!!(${DEEP})("iframe")`));
    const frame = await (await page.evaluateHandle(`(${DEEP})("iframe")`)).asElement().contentFrame();
    await waitFor(page, async () => (await frame.textContent("#out")) === "n 0 echo 0");
    await frame.click("#b");
    await waitFor(page, async () => (await frame.textContent("#out")) === "n 1 echo 1");
    assert.equal((await entries())[0].ui.n, 1);
    // Alt+Q (held) then K, typed in the frame: buche's, not the frame's (its process is killed).
    await frame.focus("#i");
    await page.keyboard.down("Alt");
    await page.keyboard.press("KeyQ");
    await page.keyboard.press("KeyK");
    await page.keyboard.up("Alt");
    await waitFor(page, async () => (await entries())[0].ui.$ended === true);
    assert.equal(await frame.inputValue("#i"), "");
    assert.deepEqual(errors, []);
    await page.close();
});

test("shell: a library's files, their proofs checked by the shell: a component in a module, importing another, with its style sheet; not for other scopes", { skip }, async () => {
    const { page, errors, entries, run, click } = await open();
    await run("python3 lib.py");
    await waitFor(page, () => page.evaluate(`(${DEEP})("button.chart")?.textContent === "twice 42"`), 15000);
    assert.equal(await page.evaluate(`getComputedStyle((${DEEP})("button.chart")).color`), "rgb(1, 2, 3)");
    await click("button.chart");
    await waitFor(page, async () => (await entries())[0]?.ui?.n === 42);
    await waitFor(page, () => page.evaluate(`(${DEEP})("button.chart")?.textContent === "twice 84"`));
    // Another command, naming that library: not declared to its scope.
    await page.keyboard.press("ControlOrMeta+KeyP");
    await promptFocused(page);
    await run("python3 steal.py");
    await waitFor(page, () => page.evaluate(`[...(${DEEP})(".buche-error", true)].some((e) => /not in a library of this scope/.test(e.textContent))`), 15000);
    // (Its error is also logged: the one expected.)
    assert.deepEqual(errors.filter((e) => !/component stolen: .*not in a library of this scope/.test(e)), []);
    await page.close();
});

test("shell: a library through a relay that gives no salt (+ssh: stdembed, then cq): its files by hash, fetched from the shell beyond and checked", { skip }, async () => {
    const { page, errors, prompt, run, click } = await open();
    // (What +ssh runs, without ssh: the cq beyond has no salt from ours, so it declares its
    // files by hash, and serves them.)
    const stdembed = join(dirname(cq), "stdembed");
    await run(`${stdembed} -u ${stdembed} -w ${cq}`);
    await waitFor(page, async () => (await prompt("cq/1:ui"))?.context, 15000);
    await page.waitForTimeout(300);
    await page.keyboard.type("python3 lib.py");
    await page.keyboard.press("Enter");
    await waitFor(page, () => page.evaluate(`(${DEEP})("button.chart")?.textContent === "twice 42"`), 15000);
    assert.equal(await page.evaluate(`getComputedStyle((${DEEP})("button.chart")).color`), "rgb(1, 2, 3)");
    await click("button.chart");
    await waitFor(page, () => page.evaluate(`(${DEEP})("button.chart")?.textContent === "twice 84"`));
    assert.deepEqual(errors, []);
    await page.close();
});

test("shell: a library by hash whose declarer sends other content: refused (a hash proves nothing)", { skip }, async () => {
    const { page, errors, view, run } = await open();
    await run("python3 liar.py");
    // (The shell's error, in a cell of its own.)
    await waitFor(page, async () =>
        Object.values((await view())?.cells ?? {}).some((c) => c?.error?.error_type === "library" && /^library liar-0123456789abcdef: chart\.js: its content isn't its hash$/.test(c.error.message)),
    );
    // (Its component, from that library, can't load: the library wasn't declared.)
    await waitFor(page, () => page.evaluate(`[...(${DEEP})(".buche-error", true)].some((e) => /not in a library of this scope/.test(e.textContent))`), 15000);
    assert.equal(await page.evaluate(`!!(${DEEP})("button.chart")`), false);
    assert.deepEqual(errors.filter((e) => !/component lied: .*not in a library of this scope/.test(e)), []);
    await page.close();
});

test("shell: libraries at their scope's root: a frame from one (modules, an import map, a style sheet), assets in a component; another scope's out of reach", { skip }, async () => {
    const { page, errors, entries, run } = await open();
    await run("python3 otherlib.py");
    await waitFor(page, async () => (await entries())[0]?.ui?.other === true);
    await page.keyboard.press("ControlOrMeta+KeyP");
    await promptFocused(page);
    await run("python3 framelib.py");
    await waitFor(page, () => page.evaluate(`!!(${DEEP})("iframe")`), 15000);
    const frame = await (await page.evaluateHandle(`(${DEEP})("iframe")`)).asElement().contentFrame();
    await waitFor(page, async () => (await frame.textContent("#out").catch(() => "")) === "twice: 42", 15000);
    assert.equal(await frame.evaluate(() => getComputedStyle(document.getElementById("out")).color), "rgb(4, 5, 6)");
    assert.match(frame.url(), /^http:\/\/[0-9a-f]{32}\.localhost:\d+\/framelib-0123456789abcdef\/index\.html$/);
    await frame.click("#b");
    await waitFor(page, async () => (await frame.textContent("#out")) === "twice: 100");
    // From the frame: its scope's libraries, nothing else.
    const probe = await frame.evaluate(async (other) => {
        const status = (u) => fetch(u).then((r) => r.status, () => "blocked");
        const ws = await new Promise((ok) => {
            const s = new WebSocket(`ws://${location.host}/ws`);
            s.onopen = () => ok("open");
            s.onerror = () => ok("refused");
        });
        return {
            own: await status("/framelib-0123456789abcdef/util.js"),
            otherScope: await status(`/${other}/secret.js`),
            page: await status(`http://127.0.0.1:${location.port}/`),
            ws,
        };
    }, "otherlib-0123456789abcdef");
    assert.deepEqual(probe, { own: 200, otherScope: 404, page: "blocked", ws: "refused" });
    // A confined component's image and background, from its library.
    await waitFor(page, () => page.evaluate(`(${DEEP})("img.dot")?.naturalWidth === 10`), 15000);
    assert.match(await page.evaluate(`getComputedStyle((${DEEP})(".pic")).backgroundImage`), /^url\("http:\/\/[0-9a-f]{32}\.localhost:\d+\/framelib-0123456789abcdef\/dot\.svg"\)$/);
    assert.deepEqual(errors, []);
    await page.close();
});

test("shell: closing a running command's tab: closing until it ends; it may refuse; closed again, forced", { skip }, async () => {
    const { page, errors, cellsOf, run } = await open();
    await run("python3 refuse.py");
    await waitFor(page, () => page.evaluate(`(${DEEP})("span.stubborn")?.textContent === "here"`));
    const tab = page.locator(".carreau-tab[data-tab='cq/1']");
    const close = () => page.evaluate(`(${DEEP})(".carreau-tab[data-tab='cq/1'] .carreau-tab-close").click()`);
    await close();
    // (It refuses: the tab is back to normal, the cell still there.)
    await page.waitForTimeout(800);
    assert.doesNotMatch((await page.evaluate(`(${DEEP})(".carreau-tab[data-tab='cq/1']")?.className`)) ?? "", /\bclosing\b/);
    assert.ok((await cellsOf()).some(([id]) => id === "1"));
    // Closed, and closed again while closing: forced.
    await page.evaluate(() => window.__buche.patch([]));
    await close();
    await close();
    await waitFor(page, async () => !(await cellsOf()).some(([id]) => id === "1"));
    assert.equal(await tab.count(), 0);
    assert.deepEqual(errors, []);
    await page.close();
});

test("shell: Mod+T, Alt+Q I: a new tab, an empty slot; a command typed in it runs there, in its place; Esc: it goes", { skip }, async () => {
    const { page, errors, view, cellsOf } = await open();
    const tabs = async () => (await view()).layout.root.tabs.map((t) => (t.data?.slot && !t.group?.children[0]?.tabs?.length ? "slot" : t.id));
    await page.keyboard.press("ControlOrMeta+KeyT");
    await waitFor(page, async () => (await tabs()).some((id) => id === "slot"));
    await waitFor(page, () => page.evaluate(`(${DEEP})(".carreau-slot-field") === (${DEEP})(".carreau-slot-field")?.getRootNode().activeElement`));
    await page.keyboard.type("echo in-the-slot");
    await page.keyboard.press("Enter");
    await waitFor(page, async () => (await cellsOf()).some(([id]) => id === "1"));
    await waitFor(page, async () => JSON.stringify(await tabs()) === JSON.stringify(["cq/prompt", "cq/1"]));
    // Alt+Q I Enter: another; Esc: gone.
    await page.keyboard.down("Alt");
    await page.keyboard.press("KeyQ");
    await page.keyboard.press("KeyI");
    await page.keyboard.press("Enter");
    await page.keyboard.up("Alt");
    await waitFor(page, async () => (await tabs()).some((id) => id === "slot"));
    await page.waitForTimeout(300);
    await page.keyboard.press("Escape");
    await waitFor(page, async () => !(await tabs()).some((id) => id === "slot"));
    // After a command run inline (the focus on its cell, in the prompt's stream): still a tab.
    await page.keyboard.press("ControlOrMeta+KeyP");
    await promptFocused(page);
    await page.keyboard.type("echo inline");
    await page.keyboard.press("Enter");
    await waitFor(page, async () => (await cellsOf()).some(([id]) => id === "2"));
    await page.keyboard.press("ControlOrMeta+KeyT");
    await waitFor(page, async () => (await tabs()).some((id) => id === "slot"));
    // A shell in it: its prompt takes the slot, no other tab.
    await page.waitForTimeout(300);
    await page.keyboard.press("1");
    await waitFor(page, async () => (await tabs()).some((id) => /^cq\/\d+:ui\/prompt$/.test(id)), 15000);
    await page.waitForTimeout(500);
    const after = await tabs();
    assert.equal(after.length, 3, JSON.stringify(after));
    assert.ok(after.includes("cq/prompt") && after.includes("cq/1"), JSON.stringify(after));
    assert.equal(after.filter((id) => /^cq\/\d+:ui\/prompt$/.test(id)).length, 1, JSON.stringify(after));
    // Mod+T twice: a group, a new tab in it; a shell there: in the group. Its own cell shows nowhere.
    await page.keyboard.press("ControlOrMeta+KeyP");
    await promptFocused(page);
    await page.keyboard.press("ControlOrMeta+KeyT");
    await waitFor(page, async () => (await tabs()).includes("slot"));
    await page.waitForTimeout(300);
    await page.keyboard.press("ControlOrMeta+KeyT");
    const group = async () => (await view()).layout.root.tabs.find((t) => t.data?.slot && t.group?.children[0]?.tabs?.length);
    await waitFor(page, async () => !!(await group()));
    await page.waitForTimeout(300);
    await page.keyboard.press("Enter");
    await waitFor(page, async () => /^cq\/\d+:ui\/prompt$/.test((await group())?.group.children[0].tabs[0]?.id ?? ""), 15000);
    const shellCell = (await group()).group.children[0].tabs[0].id.replace(/:ui\/prompt$/, "");
    assert.ok(!JSON.stringify((await view()).layout).includes(`"${shellCell}"`), "the shell's own cell is not in the layout");
    assert.deepEqual(errors, []);
    await page.close();
});

test("shell: a program whose view shows its end itself (`$statusAware`) isn't veiled when it ends", { skip }, async () => {
    const { page, errors, entries, run } = await open();
    await run("sh aware.sh");
    await waitFor(page, () => page.evaluate(`(${DEEP})("span.aware")?.textContent === "running"`));
    await page.keyboard.press("ControlOrMeta+KeyP");
    await promptFocused(page);
    await page.keyboard.down("Alt");
    await page.keyboard.press("KeyQ");
    await page.keyboard.press("KeyK");
    await page.keyboard.up("Alt");
    await waitFor(page, async () => (await entries())[0].ui.$ended === true);
    await waitFor(page, () => page.evaluate(`(${DEEP})("span.aware")?.textContent === "it ended"`));
    assert.equal(await page.evaluate(`!!(${DEEP})("buche-b[data-veiled]")`), false);
    assert.deepEqual(errors, []);
    await page.close();
});

test("shell: Ctrl+D while a command runs: what's done goes, what runs stays, the prompt too, closed, until it ends", { skip }, async () => {
    const { page, errors, view, prompt, entries, run, settled } = await open();
    await run("echo done1");
    await settled(0);
    await run("sleep 30");
    await page.keyboard.press("ControlOrMeta+KeyP");
    await promptFocused(page);
    await page.keyboard.press("Control+d");
    await waitFor(page, async () => (await prompt())?.closed === true);
    const left = await entries();
    assert.equal(left.length, 1, "the done cell went");
    assert.equal(left[0].status, "running", "the running one stays");
    assert.match(await page.evaluate(`(${DEEP})(".prompt.closed")?.textContent ?? ""`), /closed/);
    // (The shell goes once it has ended: the window says so.)
    try {
        execFileSync("pkill", ["-f", "sleep 30"]);
    } catch {}
    await waitFor(page, async () => !(await view())?.cells?.["cq/prompt"] || (await entries())[0]?.status !== "running");
    assert.deepEqual(errors, []);
    await page.close();
});

test("shell: Ctrl+L in merged prompts clears the finished cells of all of them (what runs stays)", { skip }, async () => {
    const { page, errors, view, prompt, run, settled } = await open();
    await run("echo outer");
    await settled(0);
    await run(cq);
    await waitFor(page, async () => (await prompt("cq/2:ui"))?.context, 15000);
    await page.waitForTimeout(300);
    await page.keyboard.type("echo inner");
    await page.keyboard.press("Enter");
    const cells = async () => Object.keys((await view()).cells);
    await waitFor(page, async () => (await cells()).includes("cq/2:ui/1"));
    // (The inner prompt's tab dragged onto the outer one's: merged, one column.)
    const tabs = await page.evaluate(`(${DEEP})(".carreau-tab", true).map((e) => e.getBoundingClientRect().toJSON()).filter((b) => b.width)`);
    const [a, b] = tabs.map((r) => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 }));
    await page.mouse.move(b.x, b.y);
    await page.mouse.down();
    for (let i = 1; i <= 20; i++) {
        await page.mouse.move(b.x + ((a.x - b.x) * i) / 20, b.y + ((a.y - b.y) * i) / 20);
        await page.waitForTimeout(16);
    }
    await page.waitForTimeout(200);
    await page.mouse.up();
    await waitFor(page, async () => (await view()).layout.root.tabs.every((t) => t.link));
    // (In the outer shell's prompt.)
    await page.keyboard.press("ControlOrMeta+KeyP");
    await promptFocused(page);
    await page.keyboard.press("Control+l");
    await waitFor(page, async () => !(await cells()).includes("cq/1") && !(await cells()).includes("cq/2:ui/1"));
    assert.ok((await cells()).includes("cq/2"), "the inner shell, running, stays");
    assert.deepEqual(errors, []);
    await page.close();
});

test("shell: cq in cq: the inner shell is a scope of the outer one, its terminals too", { skip }, async () => {
    const { page, errors, view, prompt, entries, run } = await open();
    await run(cq);
    await waitFor(page, async () => (await prompt("cq/1:ui"))?.context, 15000);
    // Its prompt: a tab of its own, beside the outer one's, in the same pane.
    const tabs = (await view()).layout.root.tabs.map((t) => t.id);
    assert.deepEqual(tabs, ["cq/prompt", "cq/1:ui/prompt"]);
    await page.waitForTimeout(300);
    await page.keyboard.type("echo inner");
    await page.keyboard.press("Enter");
    const inner = async () => entries("cq/1:ui");
    await waitFor(page, async () => (await inner())[0]?.status === "success");
    const lines = (await inner())[0].term.lines.map((l) => l.runs.map((r) => r.t).join("")).filter(Boolean);
    assert.deepEqual(lines, ["inner"]);
    // Ctrl+D ends the inner shell; the outer one goes on.
    await page.keyboard.press("Control+d");
    await waitFor(page, async () => (await entries())[0].status !== "running", 10000);
    await run("echo outer");
    await waitFor(page, async () => (await entries())[1]?.status === "success");
    assert.deepEqual(errors, []);
    await page.close();
});

test("shell: a big output is cheap (the screen, not the bytes)", { skip }, async () => {
    const { page, entries, run, settled } = await open();
    const t0 = Date.now();
    await run("seq 1 200000");
    await settled(0);
    const ms = Date.now() - t0;
    const lines = (await entries())[0].term.lines;
    assert.equal(lines.filter((l) => l.runs.length).at(-1).runs[0].t, "200000");
    assert.ok(ms < 8000, `${ms} ms`);
    await page.close();
});

test("shell: one workspace; a command with a zone gets its cell where it asked; closing it stops it", { skip }, async () => {
    const { page, errors, view, entries, run, settled } = await open();
    const v0 = await view();
    assert.equal(v0.$component, "buche:carreau");
    assert.deepEqual(v0.layout.root.tabs.map((t) => t.id), ["cq/prompt"], "the prompt: a tab holding its column");
    await run("echo in-stream");
    await settled(0);
    await promptFocused(page);
    await page.keyboard.type("@right sh -c 'echo right; sleep 30'");
    await page.keyboard.press("Enter");
    await waitFor(page, async () => (await entries()).length === 2);
    const cells = async () => (await view()).cells;
    await waitFor(page, async () => JSON.stringify((await cells())["cq/2"]?.term?.lines ?? []).includes("right"));
    assert.equal((await view()).places["cq/2"].zone, "right");
    assert.equal((await view()).places["cq/1"].zone, "inline");
    // The inline one in the prompt's column (just above the prompt); the other in a pane on its right.
    const root = (await view()).layout.root;
    assert.equal(root.type, "row");
    const column = root.children[0].tabs[0].group.children[0];
    assert.equal(column.type, "prompt-column");
    assert.deepEqual(column.children.map((c) => c.type === "pane" ? c.tabs[0].id : c.type), ["cq/1", "prompt"]);
    assert.equal(root.children[1].tabs[0].id, "cq/2");
    // Its pane closed: the command is stopped, the cell goes.
    const close = await page.evaluate(`(${DEEP})(".carreau-cell-close", true).map((b) => b.getBoundingClientRect().toJSON()).sort((a, b) => b.x - a.x)[0]`);
    await page.mouse.click(close.x + close.width / 2, close.y + close.height / 2);
    await waitFor(page, async () => !("cq/2" in (await cells())));
    assert.deepEqual(errors, []);
    await page.close();
});

test("shell: cells of a shell run in the shell can be dragged anywhere in the window's workspace", { skip }, async () => {
    const { page, errors, view, entries, prompt, run } = await open();
    await run(cq);
    await waitFor(page, async () => (await prompt("cq/1:ui"))?.context, 15000);
    await page.waitForTimeout(300);
    // Its prompt's tab, dragged to the window's right edge: a pane of its own there.
    const tab = await page.evaluate(`(${DEEP})('[data-tab="cq/1:ui/prompt"]').getBoundingClientRect().toJSON()`);
    await page.mouse.move(tab.x + tab.width / 2, tab.y + tab.height / 2);
    await page.mouse.down();
    for (let i = 1; i <= 20; i++) {
        await page.mouse.move(tab.x + ((870 - tab.x) * i) / 20, tab.y + ((300 - tab.y) * i) / 20);
        await page.waitForTimeout(16);
    }
    await page.mouse.up();
    await waitFor(page, async () => (await view()).layout.root.type === "row");
    const root = (await view()).layout.root;
    assert.deepEqual(root.children.map((p) => p.tabs.map((t) => t.id)), [["cq/prompt"], ["cq/1:ui/prompt"]]);
    // It keeps the keyboard: what's typed goes to the inner shell.
    await promptFocused(page);
    await page.keyboard.type("echo moved");
    await page.keyboard.press("Enter");
    await waitFor(page, async () => (await entries("cq/1:ui"))[0]?.status === "success");
    assert.deepEqual(errors, []);
    await page.close();
});

test("shell: buche's keys: Mod+P, Alt+Q (held) then K / R / W / arrows, Ctrl+L in the prompt", { skip }, async () => {
    const { page, errors, view, entries, run } = await open();
    const nav = async (...keys) => {
        await page.keyboard.down("Alt");
        await page.keyboard.press("KeyQ");
        for (const k of keys) await page.keyboard.press(k);
        await page.keyboard.up("Alt");
        await page.waitForTimeout(150);
    };
    await run("sleep 30");
    await page.waitForTimeout(300);
    // The terminal has the keyboard; Mod+P: back to the prompt.
    await page.keyboard.press("ControlOrMeta+KeyP");
    await promptFocused(page);
    // Alt+Q K: the cell above the prompt is killed (the cell stays).
    await nav("KeyK");
    await waitFor(page, async () => (await entries())[0]?.status === "error");
    // Alt+Q R: it runs again, in the same cell.
    await nav("KeyR");
    await waitFor(page, async () => (await entries())[0]?.status === "running");
    await nav("KeyK");
    await waitFor(page, async () => (await entries())[0]?.status === "error");
    // Ctrl+L, in the prompt: the stream's spent cells go.
    await page.keyboard.press("ControlOrMeta+KeyP");
    await promptFocused(page);
    await page.keyboard.press("Control+KeyL");
    await waitFor(page, async () => (await entries()).length === 0);
    // Alt+Q, arrows, W: in navigation mode, the focus moves, and W closes what it's on.
    await run("@right sh -c 'sleep 30'");
    await waitFor(page, async () => (await view()).layout.root.type === "row");
    await nav("ArrowRight", "KeyW");
    await waitFor(page, async () => (await view()).layout.root.type !== "row");
    assert.deepEqual(errors, []);
    await page.close();
});

test("shell: Alt+Q arrows from the prompt: the focus stays where they went (a frame too); the focus in a frame: its pane, its tab, are the selection", { skip }, async () => {
    const { page, errors, run } = await open();
    const deepActive = () => page.evaluate(() => {
        let a = document.activeElement;
        while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement;
        return a?.tagName ?? null;
    });
    // (Whether the selected pane is the one the frame is in, through the shadow roots.)
    const frameSelected = () => page.evaluate(() => {
        const has = (r, sel) => !!r.querySelector(sel) || [...r.querySelectorAll("*")].some((el) => el.shadowRoot && has(el.shadowRoot, sel));
        const panes = [];
        const walk = (r) => { for (const el of r.querySelectorAll("*")) { if (el.classList?.contains("carreau-pane")) panes.push(el); if (el.shadowRoot) walk(el.shadowRoot); } };
        walk(document);
        return panes.some((p) => p.classList.contains("selected") && has(p, "iframe"));
    });
    const hold = async (...keys) => {
        await page.keyboard.down("Alt");
        await page.keyboard.press("KeyQ");
        for (const k of keys) await page.keyboard.press(k);
        await page.keyboard.up("Alt");
    };
    await run("@right python3 frame.py");
    await waitFor(page, () => page.evaluate(`!!(${DEEP})("iframe")`));
    // From the prompt, Alt+Q →: in the frame, and still there once the mode has ended (the prompt
    // the mode took the keyboard from doesn't take it back).
    await page.keyboard.press("ControlOrMeta+KeyP");
    await promptFocused(page);
    await hold("ArrowRight");
    await page.waitForTimeout(800);
    assert.equal(await deepActive(), "IFRAME");
    // A hold that goes nowhere: back to the prompt.
    await page.keyboard.press("ControlOrMeta+KeyP");
    await promptFocused(page);
    await hold();
    await page.waitForTimeout(800);
    await promptFocused(page);
    // A click in the frame: its pane is the selection (its tab shown as the current one).
    assert.equal(await frameSelected(), false);
    const frame = await (await page.evaluateHandle(`(${DEEP})("iframe")`)).asElement().contentFrame();
    await frame.click("#i");
    await waitFor(page, frameSelected);
    assert.deepEqual(errors, []);
    await page.close();
});

test("shell: a click in a webpage: its pane, its tab, are the selection", { skip }, async () => {
    const { page, errors, run } = await open();
    const site = createServer((req, res) => res.end("<!doctype html><title>Site</title><input id=i>"));
    await new Promise((ok) => site.listen(0, "127.0.0.1", ok));
    after(() => site.close());
    // (Whether the selected pane is the one the webpage's iframe is in, through the shadow roots.)
    const pageSelected = () => page.evaluate(() => {
        const has = (r, sel) => !!r.querySelector(sel) || [...r.querySelectorAll("*")].some((el) => el.shadowRoot && has(el.shadowRoot, sel));
        const panes = [];
        const walk = (r) => { for (const el of r.querySelectorAll("*")) { if (el.classList?.contains("carreau-pane")) panes.push(el); if (el.shadowRoot) walk(el.shadowRoot); } };
        walk(document);
        return panes.some((p) => p.classList.contains("selected") && has(p, "iframe"));
    });
    await run(`@right python3 webpage.py http://127.0.0.1:${site.address().port}/`);
    await waitFor(page, () => page.evaluate(`!!(${DEEP})("iframe")`));
    await page.keyboard.press("ControlOrMeta+KeyP");
    await promptFocused(page);
    assert.equal(await pageSelected(), false);
    const frame = await (await page.evaluateHandle(`(${DEEP})("iframe")`)).asElement().contentFrame();
    await frame.click("#i");
    await waitFor(page, pageSelected);
    assert.deepEqual(errors, []);
    await page.close();
});

test("shell: a click on a cell's tab puts the focus in the cell: a terminal, a frame", { skip }, async () => {
    const { page, errors, run } = await open();
    const deepActive = () => page.evaluate(() => {
        let a = document.activeElement;
        while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement;
        return a?.tagName ?? null;
    });
    // (The tabs of the bar holding two of them, the frame's last.)
    const tabs = () => page.evaluateHandle(`(() => {
        const bar = (${DEEP})(".carreau-tabbar", true).find((b) => b.querySelectorAll(".carreau-tab").length === 2);
        return bar ? [...bar.querySelectorAll(".carreau-tab")] : null;
    })()`);
    await run("@right sh -c 'sleep 30'");
    await page.waitForTimeout(500);
    await page.keyboard.press("ControlOrMeta+KeyP");
    await promptFocused(page);
    await run("@right python3 frame.py");
    await waitFor(page, () => page.evaluate(`!!(${DEEP})("iframe")`));
    await waitFor(page, async () => (await (await tabs()).jsonValue()) !== null);
    const [term, frame] = await (await tabs()).getProperties().then((m) => [m.get("0").asElement(), m.get("1").asElement()]);
    await term.click();
    await waitFor(page, async () => (await deepActive()) === "DIV");
    await frame.click();
    await waitFor(page, async () => (await deepActive()) === "IFRAME");
    // The same by keys: whatever brings a tab to the front, its cell takes the focus.
    await page.keyboard.press("ControlOrMeta+ArrowLeft");
    await waitFor(page, async () => (await deepActive()) === "DIV");
    await page.keyboard.press("Control+Tab");
    await waitFor(page, async () => (await deepActive()) === "IFRAME");
    assert.deepEqual(errors, []);
    await page.close();
});

test("shell: switching between a prompt's tab and a cell's tab (Mod+Left/Right): the prompt, then the cell, take the focus", { skip }, async () => {
    const { page, errors, run } = await open();
    const deepActive = () => page.evaluate(() => {
        let a = document.activeElement;
        while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement;
        return a?.tagName ?? null;
    });
    // (A tab beside the prompt's, in its pane.)
    await run("@tab sh -c 'sleep 30'");
    await waitFor(page, async () => (await deepActive()) === "DIV");
    await page.keyboard.press("ControlOrMeta+ArrowLeft");
    await promptFocused(page);
    await page.keyboard.press("ControlOrMeta+ArrowRight");
    await waitFor(page, async () => (await deepActive()) === "DIV");
    assert.deepEqual(errors, []);
    await page.close();
});

test("shell: Mod+W closes the focused tab: an inline cell (its command stopped), a pane's; not the window", { skip }, async () => {
    const { page, errors, view, entries, run } = await open();
    await run("sleep 30");
    await page.waitForTimeout(300);
    // (The terminal has the focus.)
    await page.keyboard.press("ControlOrMeta+KeyW");
    await waitFor(page, async () => (await entries()).length === 0);
    await promptFocused(page);
    await run("@right sh -c 'sleep 30'");
    await waitFor(page, async () => (await view()).layout.root.type === "row");
    await page.waitForTimeout(300);
    await page.keyboard.press("ControlOrMeta+KeyW");
    await waitFor(page, async () => (await view()).layout.root.type !== "row");
    assert.ok((await view()).cells["cq/prompt"], "the prompt stays");
    assert.deepEqual(errors, []);
    await page.close();
});

test("shell: two shells' prompts: their tabs in their colors; the focus back to the prompt typed in; merged, one prompt for both", { skip }, async () => {
    const { page, errors, view, run } = await open();
    const tabs = () => page.evaluate(`(${DEEP})(".carreau-tab", true).map((el) => { const b = el.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2, w: b.width }; }).filter((t) => t.w)`);
    const focused = () => page.evaluate(() => { let a = document.activeElement; while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement; return a?.tagName; });
    await run(cq);
    await waitFor(page, async () => (await view()).cells["cq/1:ui/prompt"]);
    await promptFocused(page);
    // Their tabs take their prompts' colors.
    const v = await view();
    assert.equal(v.cells["cq/prompt"].$tab.accent, v.cells["cq/prompt"].color);
    assert.equal(v.cells["cq/1:ui/prompt"].n.$tab.accent, v.cells["cq/1:ui/prompt"].n.color);
    // A command from the first prompt: the focus comes back to it once it's done (though the
    // inner shell, run before, still runs).
    let t = await tabs();
    await page.mouse.click(t[0].x, t[0].y);
    await promptFocused(page);
    await page.keyboard.type("echo outer");
    await page.keyboard.press("Enter");
    await waitFor(page, async () => (await view()).cells["cq/2"]?.status === "success");
    await promptFocused(page);
    // Merged (the second prompt's tab dropped on the first's): one prompt, the active member's,
    // shown and typing.
    t = await tabs();
    await page.mouse.move(t[1].x, t[1].y);
    await page.mouse.down();
    for (let i = 1; i <= 20; i++) {
        await page.mouse.move(t[1].x + ((t[0].x - t[1].x) * i) / 20, t[1].y - 2);
        await page.waitForTimeout(16);
    }
    await page.waitForTimeout(150);
    await page.mouse.up();
    await waitFor(page, async () => (await view()).layout.root.tabs.every((x) => x.link));
    await promptFocused(page);
    await page.keyboard.type("echo from-inner");
    await page.keyboard.press("Enter");
    await waitFor(page, async () => (await view()).cells["cq/1:ui/1"]?.n?.status === "success");
    // The other member: its prompt, typing.
    t = await tabs();
    await page.mouse.click(t[0].x, t[0].y);
    await promptFocused(page);
    await page.keyboard.type("echo from-outer");
    await page.keyboard.press("Enter");
    await waitFor(page, async () => (await view()).cells["cq/3"]?.status === "success");
    // Switching members by key: the prompt keeps the keyboard, the member's.
    const speaker = async () => (await view()).layout.root.tabs[(await view()).layout.root.active].id;
    for (const key of ["Control+Tab", "ControlOrMeta+ArrowLeft", "Control+Shift+Tab", "ControlOrMeta+ArrowRight"]) {
        const before = await speaker();
        await page.keyboard.press(key);
        await waitFor(page, async () => (await speaker()) !== before);
        await promptFocused(page);
    }
    // Both commands in the column shown.
    const shown = (await view()).layout.root.tabs[0].group.children[0];
    const ids = shown.children.map((c) => c.tabs?.[0]?.id ?? c.type);
    assert.deepEqual(ids.slice(-3), ["cq/1:ui/1", "cq/3", "prompt"]);
    assert.equal(await focused(), "TEXTAREA");
    assert.deepEqual(errors, []);
    await page.close();
});

test("shell: resizing a cell by the top half of its gutter keeps its bottom edge where it is (at the stream's end: still at its end)", { skip }, async () => {
    const { page, errors, run } = await open();
    for (let i = 0; i < 3; i++) await run(`seq ${i * 100 + 1} ${i * 100 + 60}`);
    await page.waitForTimeout(800);
    // (The last cell's gutter, and the stream's scroller.)
    await page.evaluate(`(() => {
        const gutters = (${DEEP})(".carreau-gutter.resizes", true);
        window.__g = gutters[gutters.length - 1];
        const up = (el) => el.parentElement ?? el.getRootNode().host;
        let s = window.__g;
        while (s && !(s.scrollHeight > s.clientHeight + 2 && /auto|scroll/.test(getComputedStyle(s).overflowY))) s = up(s);
        window.__s = s;
    })()`);
    const where = () => page.evaluate(() => ({ fromBottom: Math.round(window.__s.scrollHeight - window.__s.clientHeight - window.__s.scrollTop), bottom: Math.round(window.__g.getBoundingClientRect().bottom), top: Math.round(window.__g.getBoundingClientRect().top) }));
    const drag = async (dy) => {
        const r = await page.evaluate(() => window.__g.getBoundingClientRect().toJSON());
        const x = r.x + r.width / 2, y = r.y + r.height * 0.25;
        await page.mouse.move(x, y);
        await page.mouse.down();
        for (let k = 1; k <= 20; k++) await page.mouse.move(x, y + (dy * k) / 20);
        await page.mouse.up();
        await page.waitForTimeout(400);
    };
    for (const above of [0, 40]) {
        // (At the end, then a little above it: a trackpad stopping short.)
        await page.evaluate((d) => { window.__s.scrollTop = window.__s.scrollHeight; window.__s.scrollTop -= d; }, above);
        await page.waitForTimeout(200);
        const before = await where();
        assert.equal(before.fromBottom, above);
        await drag(-120); // (Taller: its top follows the pointer up.)
        let after = await where();
        assert.equal(after.bottom, before.bottom, JSON.stringify({ before, after }));
        assert.equal(after.fromBottom, above);
        assert.ok(Math.abs(after.top - (before.top - 120)) <= 2, JSON.stringify({ before, after }));
        await drag(80); // (Shorter: its top follows the pointer down.)
        after = await where();
        assert.equal(after.bottom, before.bottom, JSON.stringify({ before, after }));
        assert.equal(after.fromBottom, above);
    }
    assert.deepEqual(errors, []);
    await page.close();
});

test("shell: dragging a splitter resizes the panes as it moves, and they stay as they were on release", { skip }, async () => {
    const { page, errors, run } = await open();
    await run("@right sh -c 'sleep 30'");
    await page.waitForTimeout(800);
    const widths = () => page.evaluate(`(() => {
        const panes = (${DEEP})(".carreau-root > .carreau-row > .carreau-pane", true);
        return panes.map((p) => p.getBoundingClientRect().width);
    })()`);
    const before = await widths();
    assert.equal(before.length, 2);
    const r = await page.evaluate(`(${DEEP})(".carreau-splitter").getBoundingClientRect().toJSON()`);
    const x = r.x + r.width / 2, y = r.y + r.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    for (let k = 1; k <= 15; k++) await page.mouse.move(x - 10 * k, y);
    await page.waitForTimeout(300);
    // (Not released yet: the panes have their new sizes already.)
    const during = await widths();
    assert.ok(Math.abs(during[0] - (before[0] - 150)) <= 1, JSON.stringify({ before, during }));
    assert.ok(Math.abs(during[1] - (before[1] + 150)) <= 1, JSON.stringify({ before, during }));
    await page.mouse.up();
    await page.waitForTimeout(400);
    // (Released: the weights committed give the same sizes, to the pixel.)
    const after = await widths();
    assert.ok(Math.abs(after[0] - during[0]) < 1 && Math.abs(after[1] - during[1]) < 1, JSON.stringify({ during, after }));
    assert.deepEqual(errors, []);
    await page.close();
});

test("shell: blobs: a file by range, inline content in an <img>, a stream its program answers for (gone: refused)", { skip }, async () => {
    const { page, errors, run } = await open();
    await run("python3 blobs.py");
    await waitFor(page, () => page.evaluate(`(${DEEP})("img.pic")?.naturalWidth === 12`));
    const got = await page.evaluate(`(async () => {
        const div = (${DEEP})(".blobs");
        const root = new URL((${DEEP})("img.pic").src).origin;
        const file = await fetch(root + "/blob/" + div.dataset.file, { headers: { range: "bytes=1000-1999" } });
        const bytes = new Uint8Array(await file.arrayBuffer());
        const whole = await fetch(root + "/blob/" + div.dataset.file);
        const stream = await fetch(root + "/blob/" + div.dataset.stream + "?range=4-9");
        const gone = await fetch(root + "/blob/" + div.dataset.stream + "?range=0-3");
        const unknown = await fetch(root + "/blob/sha256:" + "0".repeat(64));
        return {
            ref: div.dataset.file, size: div.dataset.size,
            file: [file.status, file.headers.get("content-range"), bytes.length, bytes[0], bytes[999]],
            whole: [whole.status, (await whole.arrayBuffer()).byteLength],
            stream: [stream.status, await stream.text()],
            gone: gone.status, unknown: unknown.status,
        };
    })()`);
    assert.match(got.ref, /^file-[0-9a-f]{32}$/);
    assert.equal(got.size, "300000");
    // (Bytes 1000..1999 of i % 251.)
    assert.deepEqual(got.file, [206, "bytes 1000-1999/300000", 1000, 1000 % 251, 1999 % 251]);
    assert.deepEqual(got.whole, [200, 300000]);
    assert.deepEqual(got.stream, [200, "456789"]);
    assert.equal(got.gone, 404);
    assert.equal(got.unknown, 404);
    assert.deepEqual(errors, []);
    await page.close();
});

test("shell: blobs in cq in cq: the inner shell makes them the outer one's to serve (a file, inline content, a stream)", { skip }, async () => {
    const { page, errors, prompt, run } = await open();
    await run(cq);
    await waitFor(page, async () => (await prompt("cq/1:ui"))?.context, 15000);
    await page.waitForTimeout(300);
    await page.keyboard.type("python3 blobs.py");
    await page.keyboard.press("Enter");
    await waitFor(page, () => page.evaluate(`(${DEEP})("img.pic")?.naturalWidth === 12`), 15000);
    const got = await page.evaluate(`(async () => {
        const div = (${DEEP})(".blobs");
        const root = new URL((${DEEP})("img.pic").src).origin;
        const file = await fetch(root + "/blob/" + div.dataset.file, { headers: { range: "bytes=1000-1999" } });
        const bytes = new Uint8Array(await file.arrayBuffer());
        const stream = await fetch(root + "/blob/" + div.dataset.stream + "?range=4-9");
        const gone = await fetch(root + "/blob/" + div.dataset.stream + "?range=0-3");
        return { size: div.dataset.size, file: [file.status, bytes.length, bytes[0], bytes[999]], stream: [stream.status, await stream.text()], gone: gone.status };
    })()`);
    assert.equal(got.size, "300000");
    assert.deepEqual(got.file, [206, 1000, 1000 % 251, 1999 % 251]);
    assert.deepEqual(got.stream, [200, "456789"]);
    assert.equal(got.gone, 404);
    assert.deepEqual(errors, []);
    await page.close();
});

test("shell: blobs through a relay that gives no salt (+ssh: stdembed, then cq): the shell beyond serves them, through ours, each of its kind", { skip }, async () => {
    const { page, errors, prompt, run } = await open();
    const stdembed = join(dirname(cq), "stdembed");
    await run(`${stdembed} -u ${stdembed} -w ${cq}`);
    await waitFor(page, async () => (await prompt("cq/1:ui"))?.context, 15000);
    await page.waitForTimeout(300);
    await page.keyboard.type("python3 blobs.py");
    await page.keyboard.press("Enter");
    await waitFor(page, () => page.evaluate(`(${DEEP})("img.pic")?.naturalWidth === 12`), 15000);
    const got = await page.evaluate(`(async () => {
        const div = (${DEEP})(".blobs");
        const pic = new URL((${DEEP})("img.pic").src);
        const root = pic.origin;
        const file = await fetch(root + "/blob/" + div.dataset.file, { headers: { range: "bytes=1000-1999" } });
        const bytes = new Uint8Array(await file.arrayBuffer());
        // (A file is read to the end of a range a <video> asks for, in pieces: past one answer.)
        const far = await fetch(root + "/blob/" + div.dataset.file, { headers: { range: "bytes=100-" } });
        const farBytes = new Uint8Array(await far.arrayBuffer());
        const stream = await fetch(root + "/blob/" + div.dataset.stream + "?range=4-9");
        const gone = await fetch(root + "/blob/" + div.dataset.stream + "?range=0-3");
        // (A reference no state had: refused by ours, at once, not asked of the process.)
        const t = performance.now();
        const unknown = await fetch(root + "/blob/sha256:" + "0".repeat(64));
        const unknownFast = performance.now() - t < 3000;
        return {
            unknown: [unknown.status, unknownFast],
            kinds: [div.dataset.file, pic.pathname.slice("/blob/".length), div.dataset.stream].map((r) => r.replace(/[0-9a-f]{32,}$/, "")),
            size: div.dataset.size,
            file: [file.status, bytes.length, bytes[0], bytes[999], file.headers.get("cache-control")],
            far: [far.status, farBytes.length, farBytes[0], farBytes[farBytes.length - 1]],
            stream: [stream.status, await stream.text(), stream.headers.get("cache-control")],
            gone: gone.status,
        };
    })()`);
    assert.deepEqual(got.kinds, ["file-", "sha256:", "stream-"]);
    assert.equal(got.size, "300000");
    assert.deepEqual(got.file, [206, 1000, 1000 % 251, 1999 % 251, "private, max-age=31536000, immutable"]);
    assert.deepEqual(got.far, [206, 300000 - 100, 100 % 251, 299999 % 251]);
    assert.deepEqual(got.stream, [200, "456789", "no-store"]);
    assert.equal(got.gone, 404);
    assert.deepEqual(got.unknown, [404, true]);
    assert.deepEqual(errors, []);
    await page.close();
});

test("shell: blobs through a relay run in cq in cq: each shell on the way passes the want on to the next", { skip }, async () => {
    const { page, errors, prompt, run } = await open();
    const stdembed = join(dirname(cq), "stdembed");
    await run(cq);
    await waitFor(page, async () => (await prompt("cq/1:ui"))?.context, 15000);
    await page.waitForTimeout(300);
    await page.keyboard.type(`${stdembed} -u ${stdembed} -w ${cq}`);
    await page.keyboard.press("Enter");
    await waitFor(page, async () => (await prompt("cq/1:ui/1:ui"))?.context, 15000);
    await page.waitForTimeout(300);
    await page.keyboard.type("python3 blobs.py");
    await page.keyboard.press("Enter");
    await waitFor(page, () => page.evaluate(`(${DEEP})("img.pic")?.naturalWidth === 12`), 15000);
    const got = await page.evaluate(`(async () => {
        const div = (${DEEP})(".blobs");
        const root = new URL((${DEEP})("img.pic").src).origin;
        const file = await fetch(root + "/blob/" + div.dataset.file, { headers: { range: "bytes=1000-1999" } });
        const bytes = new Uint8Array(await file.arrayBuffer());
        const stream = await fetch(root + "/blob/" + div.dataset.stream + "?range=4-9");
        return { file: [file.status, bytes.length, bytes[0], bytes[999]], stream: [stream.status, await stream.text()] };
    })()`);
    assert.deepEqual(got.file, [206, 1000, 1000 % 251, 1999 % 251]);
    assert.deepEqual(got.stream, [200, "456789"]);
    assert.deepEqual(errors, []);
    await page.close();
});

test("shell: blobs read by the next stage of a pipeline: a file's bytes, a stream's (asked of its program), not another's", { skip }, async () => {
    const { page, errors, run } = await open();
    await run("python3 blobs.py | python3 stagewant.py");
    await waitFor(page, () => page.evaluate(`!!(${DEEP})(".stagewant")`), 15000);
    const got = JSON.parse(await page.evaluate(`(${DEEP})(".stagewant").dataset.got`));
    assert.deepEqual(got, {
        file: [1000 % 251, 1001 % 251, 1002 % 251, 1003 % 251],
        stream: [..."456789"].map((c) => c.charCodeAt(0)),
        gone: "gone",
        unknown: "refused",
    });
    assert.deepEqual(errors, []);
    await page.close();
});

test("shell: media playing in a cell stops when its process ends (under the veil, nothing could stop it)", { skip }, async () => {
    const { page, errors, run } = await open();
    await run("python3 media.py");
    await waitFor(page, () => page.evaluate(`(${DEEP})("audio.tone")?.readyState >= 1`));
    const playing = await page.evaluate(`(async () => { const a = (${DEEP})("audio.tone"); a.muted = true; await a.play(); await new Promise((ok) => setTimeout(ok, 300)); return [a.paused, a.currentTime > 0]; })()`);
    assert.deepEqual(playing, [false, true]);
    // (The program ends: veiled, and what played stopped.)
    await waitFor(page, () => page.evaluate(`(${DEEP})("audio.tone")?.paused === true`));
    assert.equal(await page.evaluate(`(() => { let n = (${DEEP})("audio.tone"); while (n && !n.hasAttribute?.("data-veiled")) n = n.parentNode ?? n.host; return !!n; })()`), true);
    assert.deepEqual(errors, []);
});

test("shell: an inline terminal starts short (24 rows), and fills its space once it has one (its own pane)", { skip }, async () => {
    const { page, errors, view, entries, run } = await open();
    await run("cat");
    await waitFor(page, async () => (await entries())[0]?.term?.rows === 24);
    const head = await page.evaluate(`(${DEEP})(".carreau-long").getBoundingClientRect().toJSON()`);
    await page.mouse.move(head.x + 200, head.y + 8);
    await page.mouse.down();
    for (let i = 1; i <= 20; i++) {
        await page.mouse.move(head.x + 200 + ((660 - head.x) * i) / 20, head.y + 8 + ((300 - head.y) * i) / 20);
        await page.waitForTimeout(16);
    }
    await page.mouse.up();
    await waitFor(page, async () => (await view()).layout.root.type === "row");
    await waitFor(page, async () => (await entries())[0].term.rows > 30);
    assert.deepEqual(errors, []);
    await page.close();
});

test("shell: a command's PTY starts with the size of the cell that shows it (inline, or a pane of its own)", { skip }, async () => {
    const { page, errors, view, entries, output, run, settled } = await open();
    // (`stty size` says it once, at its start: no SIGWINCH to catch up with.)
    await run("stty size");
    await settled(0);
    const inline = (await entries())[0].term;
    assert.deepEqual(await output(0), [`${inline.rows} ${inline.cols}`]);
    await run("@right stty size");
    await settled(1);
    const right = (await view()).cells["cq/2"].term;
    assert.deepEqual(await output(1), [`${right.rows} ${right.cols}`]);
    // (Its pane is half the window: had it started at a guess, it would say the stream's width.)
    assert.ok(right.cols < inline.cols * 0.7, `the pane's width, not the stream's: ${right.cols} vs ${inline.cols}`);
    assert.deepEqual(errors, []);
    await page.close();
});

test("shell: @pop: a plain window fitted to its cell, just above the prompt; gone when the focus leaves it", { skip }, async () => {
    const { page, errors, view, cellsOf, run, settled } = await open();
    await run("echo before");
    await settled(0);
    await promptFocused(page);
    await page.keyboard.type("@pop printf 'a\\nb\\nc\\n'");
    await page.keyboard.press("Enter");
    await waitFor(page, async () => (await view()).layout.floating.length === 1);
    const win = (await view()).layout.floating[0];
    assert.equal(win.bare, true);
    assert.equal(win.fit, true);
    // Placed: its bottom just above the prompt, as tall as its three lines (not its whole rect).
    await waitFor(page, () => page.evaluate(`(() => { const f = (${DEEP})(".carreau-float"); return f && !f.classList.contains("carreau-unplaced"); })()`));
    const geo = await page.evaluate(`(() => { const f = (${DEEP})(".carreau-float").getBoundingClientRect(); const p = (${DEEP})(".carreau-prompt").getBoundingClientRect(); return { bottom: f.bottom, top: p.top, h: f.height }; })()`);
    assert.ok(geo.bottom <= geo.top && geo.top - geo.bottom < 12, JSON.stringify(geo));
    assert.ok(geo.h < 120, JSON.stringify(geo));
    // It has the focus (to be read, though done); Escape: back to the prompt, and it's gone.
    await waitFor(page, () => page.evaluate(() => { let a = document.activeElement; while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement; return a?.classList.contains("pty"); }));
    await page.keyboard.press("Escape");
    await promptFocused(page);
    await waitFor(page, async () => (await view()).layout.floating.length === 0);
    await waitFor(page, async () => !(await cellsOf()).some(([id]) => id === "2"));
    // A running one: the focus leaving it (into the prompt) closes it, and stops its command.
    await page.keyboard.type("@pop sleep 30");
    await page.keyboard.press("Enter");
    await waitFor(page, async () => (await view()).layout.floating.length === 1);
    await page.waitForTimeout(400);
    await page.keyboard.press("ControlOrMeta+KeyP");
    await waitFor(page, async () => (await view()).layout.floating.length === 0);
    await waitFor(page, async () => !(await cellsOf()).some(([id]) => id === "3"));
    assert.deepEqual(errors, []);
    await page.close();
});
