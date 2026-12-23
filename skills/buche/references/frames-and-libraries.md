# Frames and libraries

## Libraries: files buche serves to your scope

A library is a set of files: JS modules importing each other, CSS, fonts, images, HTML. You
declare it once; the shell checks you can read the files, buche keeps them in a store shared by
its sessions (content-addressed: what it already has never crosses again), and serves them to
your components and frames.

```json
{"type": "library", "id": "chart-3f9a1c0d2b7e4a51",
 "files": {"chart.js":  {"file": "/abs/path/chart.js", "mimetype": "text/javascript", "proof": "<hex>"},
           "chart.css": {"content": ".axis { opacity: .6 }", "mimetype": "text/css"}},
 "import_map": {"d3-scale": "/d3-8c21e0aa47b9d3f6/d3-scale.js"}}
```

- `id`: 16 to 63 characters of `[a-z0-9-]`, unguessable, bound to its files: declaring the same
  id with other files is refused. Derive it from the files' hashes (`myapp-` + the first 40 hex
  digits of a hash over the names and contents): a new version of a file gets a new id.
- A file is either on disk, `{"file": "/absolute/path", "mimetype", "proof"}`, or inline,
  `{"content": "...", "encoding"?: "base64", "mimetype"}`.
- `proof`: HMAC-SHA256 of the file's content, keyed by the greeting's `lib_salt` (`$BUCHE_CHANNEL`) taken as UTF-8 bytes,
  in hex. The shell recomputes it and refuses a file whose proof doesn't match (you can't make
  it read a file you can't read). When there is no salt, send the content inline.
- `import_map`: what bare specifiers in your modules mean, as in a browser import map. Targets
  must be libraries declared to your scope too.
- Paths are `/<id>/<file>`. Your scope sees only libraries declared to it.

```python
import hashlib, hmac, json, os
salt = json.loads(os.environ.get("BUCHE_CHANNEL") or "{}").get("lib_salt")
def entry(path, mimetype):
    data = open(path, "rb").read()
    if salt:
        return {"file": os.path.abspath(path), "mimetype": mimetype,
                "proof": hmac.new(salt.encode(), data, hashlib.sha256).hexdigest()}
    return {"content": data.decode(), "mimetype": mimetype}
```

### A confined component from a library

```json
{"type": "components", "components": {
  "chart": {"module": "/chart-3f9a1c0d2b7e4a51/chart.js", "export": "default",
            "style": {"file": "/chart-3f9a1c0d2b7e4a51/chart.css"}}}}
```

An ES module whose export (`default` unless said) is the component's render, `(node, ctx) =>
tree`; its style sheet is the definition's `style` (css, or `{"file"}`: one of the library's). It may import `./util.js` (same library), `/<other-id>/x.js` (another
library of the scope), and bare names through `import_map`; static imports only. buche compiles
it and links it in your scope's compartment: still confined (no DOM, no network). Pure libraries
work this way (d3's scales and shapes, date math, parsers). The style sheet's `url(...)`s and
`/<id>/...` in URL attributes (`<img src>`) load from the scope's libraries.

## Frame components: a document in a sandboxed iframe

For what confined components can't do: a library that wants the DOM (CodeMirror with plugins,
d3 transitions, a map), a canvas, WebGL, timers, fine-grained input.

```json
{"type": "components", "components": {"sketch": {"frame": "<!doctype html><html>...</html>"}}}
{"type": "components", "components": {"sketch": {"frame": "/sketch-0a1b2c3d4e5f6a7b/index.html"}}}
```

Then draw it like any component: `{"$component": "sketch", ...}`. The frame gets that node.

- **Inline** (`{"frame": "<html>"}`): everything the document needs must be inside it (inline
  scripts and styles; `data:`/`blob:` URLs).
- **From a library** (`{"frame": "/<id>/index.html"}`): loaded from your scope's root, so
  relative URLs, `<script type="module" src="app.js">`, CSS, fonts, `fetch("data.json")` work as
  on any site, for files of your scope's libraries; the library's `import_map` is installed.
- **Sandboxed**: `allow-scripts` only. An opaque origin: nothing of buche's page is reachable.
  **No network**: a Content Security Policy allows only your scope's libraries (and `data:`,
  `blob:`). A library that phones home (analytics, remote fonts, tiles) fails there.

### `window.buche`, inside the frame

Present before your scripts run, no import needed:

- `buche.subscribe((node, buche) => ...)`: called with your node (plain data) now if it's
  there, and whenever it changes. Returns an unsubscribe function.
- `buche.send(message)`: to your program (`{"type": "message", "data": message}`), as
  `ctx.send`.
- `buche.update(patch)` / `buche.set(path, value)`: change the node in buche (relative to it),
  as `ctx.update` / `ctx.set`: UI state; your program isn't told.
- `buche.setLocal(value)` / `buche.local`: the node's overlay value, kept with the view (a
  scroll position, a selection), back when the frame starts over.
- `buche.ended`: your program has ended (also `data-buche-ended` on `<html>`, and a
  `buche-status` event).
- `buche.info`: `{width, height, fill, maxHeight}` (a `buche-info` event when it changes).
- `buche.focusTarget = () => element`: what takes the focus when it comes into the frame (else
  `[autofocus]`, else what had it last).

The page sends the frame buche's theme: the `--bu-*` custom properties and the color scheme are
set on its `:root`. Build your colors on them (`background: var(--bu-bg)`), and don't override
`color-scheme` on `:root` with higher specificity than buche's rule (`:where(:root)` for a
fallback), or `light-dark()` theme colors resolve to the wrong side.

### Sizing

- Inline in a stream (`buche.info.fill` false): the frame is as tall as its body, up to
  `buche.info.maxHeight` (what an inline terminal gets, about 24 lines), then it scrolls. Let the
  body size itself (no `100vh`, no `min-height` on `body`), or, for an app with internal
  scrolling (a sidebar and a viewer), set its height to `maxHeight` in pixels.
- With a size of its own (a pane, a maximized cell; `buche.info.fill` true, `data-buche-fill`
  on `<html>`): `html, body` are `height: 100%`; fill them.
- Follow `buche-info` events: the user moves cells between the stream and panes.

### Keys and focus

buche's own shortcuts (Alt+Q navigation, Mod+P, ...) keep working while the frame has the
focus: the page tells the frame which chords are buche's, and the frame hands those over.
Don't rely on catching them yourself.

### Starting over

A frame moved in the page (its tab dragged to another pane, a window reattaching to a session)
may be started over: its document loads again and gets the node again. Keep what matters in
the node (your program's state) or in `buche.setLocal` (view state such as scroll), not only in
the document's variables. If your program holds state the node doesn't carry (unsaved edits sent
as messages), have the frame ask for it on start (`buche.send({sync: true})`) and have the
program publish it.

### A state-only design

The simplest frame programs keep everything the frame shows in the node, and everything the
user does goes up as messages: the frame never needs an answer channel. For request/response
(open this file), put the answer in the state with the request's id (`answer: {id, ...}`), and
let the frame match it.
