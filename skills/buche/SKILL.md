---
name: buche
description: Write programs that draw interactive interfaces in the buche terminal, over its raw JSON protocol on file descriptor 3 (its greeting: $BUCHE_CHANNEL). Covers detecting buche, the handshake (ack/welcome), sending a state and JSON Patches, defining confined components ((node, ctx) => tree), handling messages from the interface, the default components (buche:table, buche:editor, buche:agent, buche:html, buche:json, buche:carreau, buche:pty), tabs, closing, extra views, pipelines, frame components (sandboxed iframes), libraries and blobs (video, images, streams of frames by byte range). Use when writing or debugging any program, in any language, meant to show more than text in buche, or when asked how buche's protocol works.
---

# Programming for buche

buche is a terminal whose interface is a JSON **state**, drawn by **components**. A program
running in buche's shell (coquille, `cq`) can, besides printing, send buche a state and patches
on a channel; buche draws it in the program's cell (where its output would go), and what the
user does in it comes back to the program as messages.

Everything here is the raw protocol: newline-delimited JSON on one file descriptor. Any language
that can write lines to an fd can do it; a `bash` + `jq` script can.

Files next to this one:

- `references/components.md`: the default components (`buche:table`, `buche:editor`, ...), in full.
- `references/frames-and-libraries.md`: frame components (an HTML document in a sandboxed
  iframe, for DOM libraries, canvases, timers) and libraries (files buche serves to your
  components and frames).
- `examples/`: `counter.sh` (bash + jq), `files.py` (a table, Python standard library),
  `notes.py` (custom components, messages, refusing to close).

## 1. The channel

The shell gives each command it runs a channel: a socket on **fd 3**, and a **greeting** in
`$BUCHE_CHANNEL` that says all about it. It is the only variable: there is no other to look at.
Messages are JSON objects, **one per line**, in both directions (a line is at most 16 MB).

Detect it, and fall back to plain output when it isn't there (a pipe to a file, another
terminal, CI):

```sh
[ -n "$BUCHE_CHANNEL" ] && [ -S /dev/fd/3 ] || exec ls "$@"   # not in buche: behave as usual
```

```python
def channel_fd():
    """The channel's fd, as the greeting names it; None outside of buche."""
    try:
        greeting = json.loads(os.environ.get("BUCHE_CHANNEL") or "null")
        fd = greeting.get("fd", 3)
        st = os.fstat(fd)
    except (ValueError, AttributeError, OSError):
        return None
    socket = greeting.get("socket")   # [dev, ino]: a greeting naming another socket is stale
    return fd if not socket or [st.st_dev, st.st_ino] == socket else None
```

The greeting is JSON, with what is known of your channel:

- `protocol` (1), `fd` (3), `socket` (`[dev, ino]` of your end, compare with `fstat`);
- `address`, and `upstreams` / `downstreams` in a pipeline;
- `lib_salt`: your key for library proofs (section 9);
- `command`: the command request you run for, as buche sent it (`text`, the prompt's
  `selection`, `anchor`...);
- `session`: the session's name, for the shell of `buche --session`.

Your terminal's size, when you run in one, is in `$BUCHE_PTY_COLS` / `$BUCHE_PTY_ROWS` (not the
channel's business: they're there without one). Don't let your children inherit the channel
unless you mean to: set close-on-exec on fd 3 once you've claimed it, and take `BUCHE_CHANNEL`
out of their environment.

## 2. The handshake

**The first line you write must be the ack.** Anything else as a first line gets the process
killed (with a message saying why). Never writing on fd 3 is fine: you're a plain program.

```json
{"protocol": 1, "pid": 1234}
```

`{"protocol": 1}` alone is a complete ack. Optional fields:

- `pid`: your pid (the shell uses it for liveness and kills); `nonce`: a random token echoed in
  the welcome.
- `feedback_down: false`: you don't want messages from the interface.
- `reads: true`, `updates: "patch" | "full"`, `passthrough: true`: for a stage reading the
  state of the stage before it in a pipeline (section 8).

The shell answers with a **welcome**, `{"type": "welcome", "nonce", "address", ...}`.
Discard anything you read before it. You don't have to wait for it before sending: send your
components and state right after the ack.

## 3. Sending what to show: state and patches

```json
{"type": "state", "state": {"$component": "buche:table", "rows": [{"name": "a.txt", "size": 12}]}}
{"type": "patch", "patch": [{"op": "add", "path": "/rows/-", "value": {"name": "b.txt", "size": 3}}]}
```

- `state` replaces the whole state; `patch` is a JSON Patch (RFC 6902) on it. Send whichever is
  easier: a whole state each time is fine for small states; patches are cheaper for big or fast
  ones (a log, a progress bar).
- **Nodes** are plain JSON. Keys starting with `$` are buche's:
  - `$component`: how the node is drawn: `"name"` or `{"name": "...", ...params}` (params
    reach the component as `ctx.params`). Unknown or missing: `buche:json`, which lays the
    value out plainly and draws nested nodes that name a component with theirs.
  - `$id`: names an array member stably (`{"$id": "17", ...}`), so the item keeps its
    identity (and its drawing) as the array changes. Give list items one.
  - `$scope`: the subtree belongs to a nested scope, drawn by that scope's components (used by
    routers relaying other programs; rarely needed otherwise).
- At the root of your state, these say something to the shell:
  - `$tab: {"label", "icon"}`: what your cell's tab shows (default: the command line). `label`
    is a string or styled text (`{"parts": [{"text": "notes.md", "style": "sans"}]}`; part
    styles are accents: colors, `bold`, `italic`, fonts `mono`/`sans`/`serif`/`cursive`).
    `icon` is `{"type": "glyph", "text": "N", "color"?, "background"?, "shape"?: "circle" |
    "square", "font"?}` or `{"type": "image", "mimetype", "data", "encoding"?: "base64",
    "mask"?}`.
  - `$standby: true`: you keep running but are mostly looked at (a listing): the prompt keeps
    the keyboard, and the user's "clear" ends you like a finished command.
  - `$statusAware: true`: once you've ended, buche won't veil your drawing (dimmed, inert); your
    components show the end themselves (`ctx.ended`).
  - `$closing: false`: refuse a close (section 6).
- `{"type": "policy", "policy": {"/rows": {"retention": {"last": 1000}, "stream": true,
  "search": ["name"]}}}`: what you say about parts of your state, by JSON Pointer (`*` matches
  any one segment). `retention` keeps only the first/last items of a growing array on buche's
  side while you keep addressing the whole array. `stream`/`search` tell tools like `grep` what
  to filter.

## 4. Components

You can draw with the default components alone (a table, an editor: section 5). For anything
else, send your own, by name, **before the state that uses them**:

```json
{"type": "components", "components": {"notes:list": "(node, ctx) => ctx.html`<ul>${node.items.map((_, i) => ctx.render(\"items\", i))}</ul>`"}}
```

A component is **source text** for `(node, ctx) => tree` (it can't close over anything of
yours), or an object with the shape of a `$component` value:

- `{"render": source, "style"?: css}`: `style` is a style sheet for that component's own output
  only (its children's shadow roots are out of its reach).
- `{"base": name, "style"?: css, ...params}`: another component (yours or `buche:*`),
  specialized: its style sheet, then this one; `params` are defaults for `ctx.params` (a node's
  own `$component` params win). `{"myapp:card": {"base": "buche:html", "style": ".card {...}"}}`.
- `{"module": ...}`, `{"frame": ...}`: section 9.

On a node, `"$component": {"name": "buche:table", "style": "td { padding: 0 }"}` gives that one
node a style sheet, after its component's (`style` is never in `ctx.params`). Without a `name`,
`$component` is a definition, inline: `{"render": "(node, ctx) => ...", "style"?}` or `{"base":
"buche:html", "style"?}`, no `components` message needed. A shortcut for a one-off view: it is
evaluated each time the node is drawn, and every node carries it, so name components you repeat.

Sending a name again replaces it. Prefix your names (`myapp:row`); `buche:*` are the defaults.
Components are per program (per scope): another program's components never mix with yours.

**Components are confined.** They run in workers, in SES compartments: no `window`, `document`,
`fetch`, `setTimeout`; `Date.now()` and `Math.random()` are disabled. They see their node
(frozen) and `ctx`. What needs more goes in a frame component (`references/frames-and-libraries.md`).

What `ctx` offers:

- **Trees**: `` ctx.html`<div class="x" onClick=${fn}>${child}</div>` `` (htm syntax: `${}`
  for values, handlers, children) or `ctx.h(tag, props, ...children)`. Props: attributes,
  `class`, `style` (text or object), `value`/`checked`, `key`, `on*` handlers. Filtered out:
  `script`, `iframe`, `style`, `link`, `form`, `on*` attributes, `javascript:` URLs.
- **Handlers** get the event as data: `type`, `key`, `code`, modifiers, `value`, `checked`,
  `x`/`y`, `data` (a paste), `at` (the `data-at` attribute of the innermost element hit: one
  handler for a whole list). To cancel an event as it happens, declare it:
  `ctx.on(fn, {prevent: true})`, or `{prevent: ["Enter"]}` (keys or chords like
  `"Alt+KeyA"`), `{stop: true}`.
- **Children**: `ctx.render("items", i)` (a path from the node, or a handle) draws a child node
  with its own `$component`, as a separate boundary, re-drawn only when it changes. Options:
  `{component: "name", limit: n, key}`. Use child components for lists of more than a few items.
- **Talking to the program**: `ctx.send(message)`: arrives as
  `{"type": "message", "data": message}` on fd 3.
- **Changing the node in buche**: `ctx.set(path, value)`, `ctx.update(patch)`,
  `ctx.commit({patch?, message?, local?})` (patch and message together). These change buche's
  copy, *not* your program's state, and you're not told: use them for UI state (a draft being
  typed, an open section). Anything the program must know goes through `ctx.send`.
- **UI state**: `ctx.local` / `ctx.setLocal(v)` (the node's overlay value, kept with the view,
  never sent to you), `ctx.state` / `ctx.setState(v)` (ephemeral, per drawing).
- **Time**: `ctx.after(ms, fn)`: `fn(node, ctx)` in about `ms` (50 at least); returns a cancel
  function. Coarse on purpose.
- Also: `ctx.copy(text)` (clipboard, shortly after a user action), `ctx.memo(key, deps, fn)`
  (skip redrawing a subtree, for big lists), `ctx.ended`, `ctx.params`, `ctx.path`,
  `ctx.isHandle(v)`.
- **Props the page acts on** (components have no DOM): `focus: token` (when the token changes,
  the element takes the focus), `reveal: token` (scrolled into view), `stick: "bottom"` (a
  scroller stays at its end as content grows), `onResize` (`{width, height}`), `keys: {chords}`
  with `onKey` (those chords whatever has the focus; with `within: true`, only while the focus
  is inside the element, through the boundaries in it, the innermost such element first), `onAction` (`{action, args}`: a key the
  user bound to your component, `when: component == NAME` in their configuration, pressed with
  the focus in it; without an `onAction`, it comes to your program as a message,
  `{"action": ..., "args": ...}`), `data-keep="tag"` (keep a scroll
  position), `drag` with `onDragStart`/`onDragMove`/`onDragEnd`.

Styling: each component draws in a shadow root of its own. Its `style` applies there only, and
inherited properties (`font`, `color`, ...) don't come through from the parent component: style
each component's text itself. What does come through is buche's theme, as CSS custom properties: `--bu-fg`, `--bu-bg`, `--bu-bg-alt`,
`--bu-muted`, `--bu-border`, `--bu-accent`, `--bu-sel`, `--bu-err`, `--bu-ok`, `--bu-warn`,
`--bu-font-mono`, `--bu-font-sans`, `--bu-size`. Use them rather than fixed colors: the user's
theme may be light or dark.

## 5. The default components

Available in every scope, never sent. In brief (all parameters in `references/components.md`):

- **`buche:table`**: rows, keyboard first: a cursor, sorting, marks, editing in place,
  inserting, removing, reordering, copying, your own keys. `{rows, columns?, sortable?,
  editable?, checkboxes?, actions?, ...}`. Tells you `{table: "activate", index, row}` (Enter
  on a row), `{table: "edit" | "insert" | "remove" | "reorder" | "action", ...}`.
- **`buche:editor`**: a code editor (CodeMirror). `{value, language?, readOnly?,
  placeholder?, lineNumbers?, wrap?, tabSize?, maxRows?, focus?}`. Tells you
  `{editor: "change" | "save" (Mod+S) | "submit" (Mod+Enter), value}`; a new `value` from you
  replaces the text.
- **`buche:agent`**: an AI agent's output: `{blocks: [...], status?}`, blocks by `type`:
  `markdown`, `code` (highlighted), `thinking`, `tool` (input, diff, output, permission
  buttons), `user`, `notice`. Tells you `{agent: "stop" | "permission", ...}`.
- **`buche:webpage`**: a web page, embedded: `{url}`. Tells you `{webpage: "page", url, title,
  icon}` as it changes (name your `$tab` with it); the page itself can't reach you.
  `wire: true`: every request of the page's comes to you to fetch (`{webpage: "fetch", ...}`,
  answered in `responses`): see the reference.
- **`buche:html`**: HTML, no component to write: `{content}` (its style sheet:
  `$component: {name: "buche:html", style}`, or a component `{base: "buche:html", style}`),
  `content` being text, `{html: "<p>..."}`, `{tag, attributes?, children?}`, `{component:
  node}` (a nested node, its own component), or a list. Event attributes take
  `"message:name#id"`: it sends you `{html: name, id, event}`.
- **`buche:json`**: any JSON, laid out plainly (keys and values); nested nodes naming a
  component are drawn by it. The default for nodes without a component.
- **`buche:carreau`**: a tiling workspace (panes, tabs, splits, floating windows, drag and drop).
  buche's own window is one; you could draw your own.
- **`buche:pty`**: a terminal screen computed by its producer (rows of styled runs). The shell
  draws your terminal output with it.
- `buche:prompt`, `buche:entry`, `buche:nest`: the shell's own cells; not for programs.

## 6. Where your output goes, and its lifecycle

- Your **cell** is where your command's output goes: inline in the prompt's stream by default,
  or where the user said (`@right cmd`, `@tab cmd`, `@float cmd`, ...). It shows your terminal
  until you send a state; then it shows your drawing. If you also print, what you print goes to
  a tab of its own beside the drawing (`output`), the drawing in front: print to report (logs,
  errors), draw to interact.
- A drawing in the stream is as tall as its content (a frame: up to what an inline terminal
  gets, about 24 lines, then it scrolls). In a pane of its own it gets the pane's size: design
  for both (a layout that fills its box when it has one, a `max-height` on what may grow long).
- **When you end**, your drawing stays, marked `$ended` and veiled (inert), unless the state says
  `$statusAware: true`. Exit when the user is done (a quit button sends you a message; you
  exit).
- **`{"type": "close"}`** on fd 3, or the channel closing: nothing more will come (the window
  is going). Exit.
- **Closing your tab** (its ✕, Mod+W, Alt+Q W) sends you **SIGTERM**, and the shell marks your
  state `$closing: true` (your components see it). Default behavior: you die, the tab goes. To
  refuse (unsaved work), trap SIGTERM, ask the user in your drawing, and either exit or send
  `{"type": "patch", "patch": [{"op": "add", "path": "/$closing", "value": false}]}`
  to cancel the close. Closing again while closing forces it (SIGKILL).
- **Extra views**: cells of your own, beside your main one, under a scope you name:
  `{"type": "state", "scope": ["views"], "state": {"cells": {"log": {"$component": ...,
  "$place": {"zone": "tab"}, "$tab": {"label": "log"}}}}}`. `$place.zone`: `inline`, `tab`,
  `left`/`right`/`up`/`down` (the pane on that side), `sleft`/... (a new pane), `float`, `pop`,
  or a pane's name. `$place.outer: true`: placed from where your command runs but out of the
  shell's stream (a `tab` beside the stream's tab, not in it). When the user closes one, you get `{"type": "message", "scope": ["views"],
  "data": {"carreau": "close", "cells": ["log"]}}`: remove it from that state.

## 7. Receiving: the read loop

What comes on fd 3 after the welcome:

- `{"type": "message", "data": ...}`: what a component sent (`ctx.send`), or a default
  component's report (`{table: ...}`, `{editor: ...}`). `"scope"`: from an extra view's scope.
- `{"type": "close", ...}`: stop.

Read lines, parse each, dispatch on `type` and on your own `data` fields; answer by sending
patches. Lines may arrive split across reads: buffer until `\n`. In Python, without libraries:

```python
def send(m):
    os.write(FD, (json.dumps(m) + "\n").encode())

send({"protocol": 1, "pid": os.getpid()})
send({"type": "components", "components": {"app:main": MAIN}})
send({"type": "state", "state": {"$component": "app:main", "n": 0}})

buf = b""
while chunk := os.read(FD, 65536):
    buf += chunk
    while b"\n" in buf:
        line, buf = buf.split(b"\n", 1)
        m = json.loads(line)
        if m.get("type") == "close":
            sys.exit(0)
        data = m.get("data") if m.get("type") == "message" else None
        ...  # act on data, send patches
```

A program that also does other things (a timer, watching files) uses `select`/`poll` on fd 3,
or an async reader (`asyncio.open_connection(sock=socket.socket(fileno=FD))`).

The state is the program's: buche never changes it on its own (the interface's own changes,
`ctx.set`, stay on buche's side). The usual shape: the interface sends intents (`{action:
"toggle", id}`), the program updates its state and sends the patch, the interface redraws.

## 8. Pipelines

`producer | filter` in cq links the stages' channels: the producer's state goes down to the
filter instead of being drawn; the last stage's state is drawn. A filter acks with
`"reads": true` and receives the upstream `state`/`patch` messages (`"updates": "full"`: whole
states, patches applied for you; `"patch"`: as sent). `"passthrough": true` routes components
and messages around it: the drawing keeps the producer's components, and clicks still reach
the producer. What a filter does with the state is its own business (the shell only routes).
A filter ends when upstream sends `{"type": "close"}` for its data.

## 9. Libraries and frames, in brief

- A **library** is a set of files (JS modules, CSS, images, an HTML page) buche keeps and serves
  to your scope: `{"type": "library", "id": "<16-63 chars of [a-z0-9-]>", "files": {"main.js":
  {"file": "/abs/path", "mimetype": "text/javascript", "proof": "<hex>"}}, "import_map"?}`.
  The proof is HMAC-SHA256 of the file's content, keyed by the greeting's `lib_salt` (as UTF-8): the
  shell checks it, so you can only declare files you can read. Small files can go inline:
  `{"content": "...", "mimetype": "..."}`. Files cross once: buche keeps them by hash.
  A component from a library: `{"module": "/<id>/main.js", "export"?, "style"?}` (`style`: css,
  or one of the library's files, `{"file": "/<id>/main.css"}`).
- A **frame component** is an HTML document run in a sandboxed iframe, for what confined
  components can't do (DOM libraries like CodeMirror or d3 with transitions, canvas, timers):
  `{"frame": "<!doctype html>..."}` or `{"frame": "/<id>/index.html"}`. Inside, `window.buche`
  gives it its node (`buche.subscribe`), lets it `buche.send` to you and `buche.update` its node.
  No network.

- A **blob** is content your state refers to without carrying it: a video, an image, a stream of
  frames. Put `{"$blob": spec, "mimetype": "..."}` in your state, `spec` being `{"file":
  "/abs/path", "proof": "<hex>"}`, `{"content": "...", "encoding"?}`, or
  `{"stream": "name"}` (bytes you hold and serve yourself). The shell replaces the spec with a
  reference (`node.x.$blob`, a string). Show it with `<video src=${"/blob/" + ref}>` (the page
  reads it by byte ranges as it plays and seeks), `<img src=${"/blob/" + ref}>`, or one piece
  of it, `/blob/<ref>?range=N-M` (bytes N to M, included). For a stream, you'll be asked
  `{"type": "want", "blob": "name", "range": [start, end], "id"}` (end excluded) on fd 3, and
  answer `{"type": "blob", "blob": "name", "id", "offset": start, "content": "<base64>",
  "size"?}`, or `{"type": "blob", "blob": "name", "id", "error": "gone"}` for bytes you no
  longer keep. Keep an index of what's in the stream (frames' offsets, lengths, times) in your
  state, listing only what can still be had. A file's proof is not a library's (a video can be
  gigabytes, and should play at once): HMAC-SHA256, keyed by the salt, of its size in decimal,
  `"\n"`, its first 64 KiB, 16 pieces of 4 KiB at places the salt picks, and its last 64 KiB
  (for a small file, they overlap). Reading only those bytes:

  ```python
  def blob_proof(salt: bytes, path: str) -> str:
      size = os.path.getsize(path)
      h, p = min(65536, size), min(4096, size)
      with open(path, "rb") as f:
          def at(o, n): f.seek(o); return f.read(n)
          msg = b"%d\n" % size + at(0, h)
          for i in range(16):
              d = hmac.new(salt, b"sample %d" % i, hashlib.sha256).digest()
              msg += at(int.from_bytes(d[:8], "big") % (size - p + 1), p)
          msg += at(size - h, h)
      return hmac.new(salt, msg, hashlib.sha256).hexdigest()
  ```

Details, sizing rules and examples: `references/frames-and-libraries.md`.

## 10. Checklist and pitfalls

- First line on fd 3: the ack. Then components, then the state that uses them.
- One JSON object per line; flush each line (`os.write`, or `flush()` after `print`).
- Not in buche (no fd 3 socket): behave as a plain program.
- Components are source strings run elsewhere: no closures over your variables, no globals, no
  `Date.now()`/`Math.random()`, no network. Pass everything through the node.
- Give list items an `$id`, and draw big lists with child components (`ctx.render`) or
  `ctx.memo`, so one change doesn't redraw everything.
- `ctx.set` changes buche's copy only. To tell the program, `ctx.send`.
- Use the theme variables (`--bu-*`), and layouts that work both inline (content height) and in
  a pane (fill it). Each component sets its own font and color: nothing is inherited across
  components.
- Name your tab (`$tab`) after what the user is looking at (a file's name), not the command.
- On SIGTERM with unsaved work, ask instead of dying; on `close`, exit.
