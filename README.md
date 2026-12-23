# buche

A terminal whose whole interface is a scoped JSON state, drawn by confined components. Programs
send buche states and patches on the file descriptor their greeting (`$BUCHE_CHANNEL`, JSON) names (3), and buche draws
them: a shell's prompt and what its commands print (as terminal screens the shell computes),
tables, workspaces, anything a component can draw. This repository merges what were buche
(the terminal) and scaphandre (the engine): the engine is `src/core`, `src/worker` and
`src/host`; the tiling workspace is carreau (`buche:carreau`).

```sh
npm install && npm run build
bin/buche                      # an Electron window running cq (coquille: ~/bu2/coquille)
bin/buche --web                # the same in the browser (a local web server)
bin/buche -c /path/to/cq -d ~  # another shell, another working directory
```

Sessions: `bin/buche --session NAME` (or `-s NAME`, with `--web` too) shows the session NAME,
starting it if it isn't running. The shell then runs in a session server of its own, which
outlives the window: closing the window leaves it running, and the next `buche --session NAME`
gets it back, its cells (terminals as they are, the processes it relays) and the window's
arrangement included. Ctrl+D in the shell ends it (once what it runs is done), and so does
`buche --shutdown NAME` (what it runs too; its window closes). `buche --sessions` lists them. One window shows a session at a time: a window attaching takes it, and the one
that had it offers to steal it back. Components' ephemeral state (`ctx.state`: a half-typed
command, a table's cursor), what of it is plain data, is kept with the overlay, so it comes
back too. (Cmd+N opens a window with a shell of its own; Cmd+W closes the focused tab, as Alt+Q W
does, and Cmd+Shift+W the window.) The server listens on `$XDG_RUNTIME_DIR` (else the temp dir)
`/buche-UID/sessions/NAME.sock`, logs next to it, and is `src/server/session.ts` (its front,
what it keeps for windows: `front.ts`).

The shell: `-c`, else `$BUCHE_SHELL`, else `cq` on PATH. It must speak the protocol
(`docs/protocol.md`): an ack on its channel, then its view as a state and patches; coquille's
`new-buche` branch does.

Keys, as in old buche (`src/components/carreau/keys.ts`; `Mod` is Cmd on macOS, Ctrl elsewhere):

- Anywhere: `Mod+P` a prompt; `Ctrl+Tab` / `Ctrl+Shift+Tab`, `Mod+Right` / `Mod+Left` the next and previous tab; in a prompt, `Ctrl+L` clears its stream (the cells of what has ended), and the shell's own bindings (`Enter`, `Tab`, `Up` / `Down`, `Ctrl+D`...).
- Navigation mode: `Alt+Q`, while Alt is held (`Escape` leaves it). Arrows move the focus, `Shift+arrows` widen it, `U` narrows it back, `/` `<` `>` root, parent, child; `,` `.` previous and next tab; `N` rename the tab, `Shift+N` name the pane; `W` close, `Shift+W` close by force; `M` maximize, `F` float, `G` group, `Shift+G` collapse; `X` mark, `V` move the marked; `L` clear; `]` `[` (with Shift: width) grow and shrink; `Z` / `Shift+Z` undo, redo; `K` kill the cell's process (from a prompt: the cell above it), `R` run it again; `P` a prompt; `S` then an arrow: swap; `A` then an arrow: move into the tabs there (`Shift+arrow`: beside); `I` then an arrow, `F` or `Enter`: insert (no new-tab chooser yet: nothing to insert).

Docs: `docs/protocol.md` (what programs and buche say), `docs/engine.md` (how states are drawn:
confinement, rendering, limits, gestures), `docs/new-protocol.md` (the protocol's design, most
of it not implemented yet), `docs/archive/` (the engine's first brief and its review).

## The state

- `$component`: `"name"` or `{"name": ..., "style"?: css, ...params}` (`style`: a style sheet for this node, after its component's; not a param); unknown or missing → `buche:json`. Without a `name`, it is a definition, inline (`{render | base, style?, ...params}`, see below): a shortcut for one-off views, evaluated again each time the node is drawn, so for repeated nodes, name a component.
- `$id`: names an array member in addresses (`/items/@17`).
- `$scope`: the subtree belongs to another scope: drawn by that scope's components, and an opaque handle to the enclosing scope's (drawable, unreadable).

## Components

`{scope: {name: definition}}`. Scopes are `""` (root), `"/notes"`, `"/notes/sketch"`; each sees its own components and the stdlib's, nothing inherited from enclosing scopes. A definition has the shape of a `$component` value, `{render | base | module | frame, style?, ...params}` (`src/core/directory.ts`):

- `render`: source text for `(node, ctx) => tree` (in a `.mjs` map, a real function, turned back into source: it must not close over anything). Source alone is `{render: source}`.
- `base`: another component, specialized: its render, its style sheet then this one's, its params under these. Looked up in the same scope (its own components, `base` ones too, or the stdlib's). Key bindings for the base apply to it too. E.g. `"myapp:warning": {"base": "buche:html", "style": "* { color: red }"}`.
- `module` (`export`?): a function exported by a library's module; `frame`: a document in a sandboxed iframe (see the buche skill's references).
- `style`: a style sheet for the component's own output only (it can't reach its children, its parent can't reach it). For a module, `{"file": "/<id>/x.css"}` names one of the library's files.
- Any other key: a default param (a node's own `$component` params win).

Components run **confined**, in workers: one SES compartment per scope, with no globals (no `window`, `document`, `fetch`; `Date.now()` and `Math.random()` are disabled). A component sees its node (frozen; nested scopes as handles) and its `ctx`:

- `ctx.h(tag, props, ...children)`, `` ctx.html`...` `` (htm): trees. Props are attributes, `class`, `style` (text or object), `value`/`checked`, `key`, and `on*` handlers: functions, or `ctx.on(fn, {prevent, except, stop})` to cancel an event as it happens (`prevent: true`, or the keys to cancel: `["Enter"]`; `except`: chords left alone, `["Meta+KeyC"]`). A handler gets the event as data: `type`, `key`, modifiers, `x`/`y` (relative to the element), `value`, `checked`, a paste's text (`data`), `at` (the `data-at` of the innermost element hit, up to the handler's: one handler for a whole table), `time` (to the 16 ms)...
- `ctx.render(...path)` or `ctx.render(handle)`, with options `{component, limit}`: a placeholder for the child, drawn on its own. `component` draws it with another component; `limit` caps how many nodes (elements and texts) its subtree may draw: past it, the output is cut, marked, and reported (`truncated`). An instance's own limit (all it draws) is 100,000 nodes unless its parent gives it one.
- `ctx.commit({patch?, message?, local?})`, `ctx.set(path, value)`, `ctx.update(patch)`, `ctx.send(message)`, `ctx.setLocal(value)`: from handlers (and timers) only.
- `ctx.after(ms, fn)`: run `fn(node, ctx)` in about `ms` (at least 50, and a little later at random), with the node and its ctx as they are then; returns a function to cancel it. Timers go when their node is no longer drawn; at most 64 pending per instance. (A delay that's only visual, like a tooltip's, can also be pure CSS: `transition-delay`.)
- `ctx.copy(text)`: to the clipboard; the page does it only shortly (2 s) after the user did something in that instance.
- `ctx.memo(key, deps, fn)`: `fn()` (one element), drawn again only when `deps` (an array, compared by identity) change; until then neither the worker nor the page goes through it. `key` is unique in the boundary. Use it for rows of a big list in one component: `rows.map((row, i) => ctx.memo(row.$id, [row, i === cur], () => h("tr", ...)))`. What `fn` draws must depend on `deps` alone, its handlers included (those of the drawing that's kept stay).
- `ctx.local` (the node's overlay entry), `ctx.params`, `ctx.path`, `ctx.address`, `ctx.scope`, `ctx.ended`, `ctx.isHandle(v)`.
- `ctx.state` / `ctx.setState(v)`: the boundary's ephemeral state, kept in the worker while it's drawn (any value; never committed). What of it is plain data (up to 64 KB of JSON) is kept with the overlay too, so a new instance (a window reattaching to a session) starts with it; `ctx.first` says a render is the boundary's first there. `ctx.boundary`: its id.

What a component can't do itself (it has no DOM), the page does for it, from props (`src/host/gestures.ts`):

- **Drags**: `drag: {label?, live?, threshold?}` with `onDragStart` / `onDragMove` / `onDragEnd`: events with the pointer (`px`, `py`, `dx`, `dy`), the measured elements under it (`over`), and the geometry (`rects`) at the start. `--drag-dx` / `--drag-dy` are set on the element (or the measured one named by `live`) while dragging, so CSS can follow the pointer with no round trip.
- **Geometry**: `data-measure="key"` (`data-measure-clip` on scrolling containers); `ctx.on(fn, {rects: true})` to get it with any event; `remeasure: token` to get it again during a drag.
- **Sizes**: `onResize` (throttled): `{width, height}`, e.g. for a PTY.
- **Keys**: `keys: {chords, hold?, all?}` with `onKey`: those chords whatever has the focus; `hold` chords capture every key until their modifier is released.
- **Measuring**: `measure: token` with `onMeasure`: when the token changes, the boundary's geometry, once drawn (to place something by what's there: carreau's pop).
- **Focus**: `focus: token`: when it changes, the element (or the first thing in it that takes the focus) gets it. `reveal: token`: when it changes, the element is scrolled into view (a cursor).
- **Scrolling**: `stick: "bottom" | "right"`: a scroller stays at its end as its content grows, while it's there (a terminal, a chat); `wheel: "horizontal"`: a plain wheel scrolls it sideways (a tab bar). What depends on a scroll position (shadows, fades) is CSS: scroll-driven animations.

Elements tagged `data-keep="tag"` keep their scroll position (or a `<details>`'s open state) in the overlay.

Built-in:

- `buche:json`.
- `buche:carreau`: a tiling workspace (panes, tabs, groups, splitters, floating windows, drag and drop, navigation mode: Alt+Q), confined like any component (it uses the gestures above). `{layout?, cells: {id: node}, tabs?: {id: TabInfo}, height?, cellLimit?, keys?}`. The layout is state; each tab shows the cell under its id, drawn on its own under a size limit (`cellLimit`, default 20,000 nodes; the tab's menu lifts it). What a tab shows is data, not HTML: `TabInfo` is `{label, long, icon, accent, status}`, with buche's structured text (`{"parts": [{"text": "git", "style": "green bold"}]}`) and icons, from the cell's own `$tab`, or from `tabs[id]` (a cell from another scope is unreadable). The navigation state, closing tabs and lifted limits are overlay. Closing a tab hides it at once (overlay) and tells the cell's producer, `{"carreau": "close", "cells": [id]}`: the producer removes the cell from the state (undone before that: `{"carreau": "reopen", ...}`). A new cell without a tab goes where its `$place` (or the workspace's `places[id]`) says, else into the focused pane: `{prompt: true}` makes it a prompt (a tab holding a prompt column: a stream of cells with the prompt, drawing the cell, pinned below it), `{zone, anchor?}` puts it into the anchor's stream (`inline`), beside it (`tab`), around it (`left`... `sleft`..., `float`), or into a named pane (see `docs/protocol.md`).

- `buche:pty`: a terminal's screen, as its producer computes it. The emulator runs next to the PTY (coquille's `screen.rs`, with `alacritty_terminal`; `tests/pty/screen.ts` is a Node one, with `@xterm/headless`, for the tests), not in the page: the state is `{cols, rows, lines: [{$id, runs: [{t, s?}]}], cursor, modes, alt, title?}` (recent scrollback, then the screen), and frames are patches (a line keeps its `$id` as it scrolls: a scroll costs the lines that came; each line is a boundary, `buche:pty-line`). Frames are paced: at once after a quiet while, then at most every 33 ms. The viewer sends `{pty: "key", key, code, ...modifiers}`, `{pty: "paste", text}` and `{pty: "resize", cols, rows}` (measured); the producer makes the bytes (coquille's; `tests/pty/keys.ts`: application cursor keys, bracketed paste). Params: `height` (lines, `"rows"`, or `"content"`: as tall as what it shows, up to `--pty-max-rows` lines, 24, and what fits in the size container around it: a command in a stream), `fit: false`. Lines are whole pixels tall, and a run's background fills its line (no seams where a program paints every cell). The node may say `focus` (a token), `ended`, `quiet` (show only what was printed).

- `buche:table`: a table of rows, keyboard first (aesthetic's Table, ported): a cursor on a cell or a row, shift to extend, marks (x, Space, Mod+A, Mod+click, checkboxes), sorting (headers, Enter on one), editing in place (Enter, double-click; Tab, Escape), inserting (+, the gutter's +), removing (Backspace: marks first, then removes; the row's ×), clearing cells (Shift+Backspace), moving rows (Alt+arrows), copying (c, Mod+C: tab-separated), activating (Enter on a row: `{table: "activate", index, row}`). `{rows, columns?: [key | {key, label?, type?: "string"|"number"|"color", align?, width?, editable?}], sortable?, editable?: true | {insert?, remove?, move?}, checkboxes?, rowDelete?, newRow?, autofocus?}`. Changes are patches on `rows`; the sort and the marks are overlay (marks follow rows by `$id`).

- `buche:prompt`, `buche:entry`: a shell's cells (see `docs/protocol.md`): the prompt (an editor: the shell highlights, completes and walks the history), drawn in a prompt column's prompt, and a command's cell, with its terminal and what it draws. `buche:nest`: a relayed process's cell, in the relaying one's scope.

(The page can also host **native** components, trusted, by kind: `buche-native` elements, see `src/host/dom.ts`; none is registered now.)

## Layout

`src/core` (model, engine protocol: no DOM) · `src/worker` (where components run) · `src/host` (the page's engine: state, workers, DOM, gestures) · `src/page` (the window: the session speaking to the shell) · `src/server` (the bridge spawning the shell; sessions and their front; the web server) · `electron/` (the app) · `src/components` (confined components bundled into the stdlib: shell, carreau, pty, table; `lib/`: structured text) · `tests/` (`tests/fixtures`: the demo, carreau and table states the e2e tests draw).

Tests: `npm test` (scopes, the worker's instance runtime, carreau's workspace, drop and action tests, ported by `tests/carreau/port.py`; the Node screen differ, keys); `npm run e2e` (headless Chromium, after `npm run build`: the engine's demo and a lab of edge cases, carreau, the PTY viewer, the table, and the shell: coquille through the web server, from `$BUCHE_TEST_SHELL` or `../coquille/target/debug/cq`).
