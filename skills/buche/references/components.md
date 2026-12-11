# The default components

Every scope has these, under `buche:`; a program never sends them. Their input only changes
compatibly. Parameters can be fields of the node, or of `$component` itself:
`{"$component": {"name": "buche:table", "sortable": true}, "rows": [...]}`.

## `buche:table`

A table of rows, keyboard first.

```json
{"$component": "buche:table",
 "rows": [{"$id": "1", "name": "a.txt", "size": 12}, {"$id": "2", "name": "b.txt", "size": 3}],
 "columns": ["name", {"key": "size", "type": "number", "align": "right"}],
 "sortable": true}
```

Node:

- `rows`: an array of objects. `$`-fields aren't shown; give rows an `$id` so marks follow the
  row rather than its index.
- `columns` (default: the keys of the rows): a key, or `{key, label?, type?: "string" |
  "number" | "color", align?: "left" | "right" | "center", width?, editable?, show?}`. `show`:
  another field of the row to display instead of the value (a string or styled text
  `{"parts": [...]}`: a file name in its kind's color), while the value is still what sorts,
  copies and edits.
- `sortable`: headers sort (click, or Enter on one).
- `editable`: `true`, or `{insert?, remove?, move?}`: cells edit in place (Enter, double-click),
  rows can be inserted (+), removed (Backspace), moved (Alt+arrows).
- `checkboxes`, `rowDelete` (a × per row), `newRow` (the template of an inserted row),
  `autofocus`.
- `actions`: your own keys, `{"key": action}`, the key as `KeyboardEvent.key` names it (`"t"`,
  `"F2"`, `"Ctrl+d"`, `"Alt+Enter"`). A name sends `{table: "action", action, indices, rows}`
  (the marked rows if the focus is on them, else the focused ones); `{"edit": "column"}` edits
  that column of the row under the cursor.

The user also has: a cursor on a cell or a row, Shift to extend, marks (x, Space, Mod+A,
Mod+click), copying (c, Mod+C: tab-separated). The sort and the marks are kept with the view,
not in your state.

Messages (`{"type": "message", "data": ...}`):

- `{table: "activate", index, row}`: Enter on a row (or a double-click where nothing is
  editable): "open this".
- `{table: "edit", index, key, value, old, row}`, `{table: "insert", index, row}`,
  `{table: "remove", indices, rows}`, `{table: "reorder", order}` (state indices in their new
  order; `null` for a new row): what the user changed. The table has already changed its rows
  in buche; act on it (write the file, rename...) and send your state back as you see it.
- `{table: "action", action, indices, rows}`: one of your `actions`.

## `buche:editor`

A code editor (CodeMirror 6), drawn by the page itself (it's trusted, not confined).

```json
{"$component": "buche:editor", "value": "print(1)\n", "language": "python", "focus": 1}
```

Node: `value` (the text), `language` (`javascript`, `typescript`, `jsx`, `tsx`, `python`,
`json`, `markdown`, `css`, `html`, `rust`, or their usual file extensions), `readOnly`,
`placeholder`, `lineNumbers` (default true), `wrap` (false), `tabSize` (4), `maxRows` (24: the
most lines it grows to inline before it scrolls; in a pane it fills it), `focus` (a token: when
it changes, the editor takes the focus).

Messages: `{editor: "change", value}` (a moment after the typing stops), `{editor: "save",
value}` (Mod+S), `{editor: "submit", value}` (Mod+Enter). The editor commits the text to
`/value` in buche's copy as the user types; a `value` you send replaces the text (send it only
to change it: a reload, a format).

An editor needing plugins or behavior of its own (a language buche doesn't bundle, vim keys)
is a frame component with its own CodeMirror (see `frames-and-libraries.md`).

## `buche:agent`

An AI agent's output: a transcript of blocks (markdown, code, thinking, tool calls and their
results, the user's messages, notices). One component draws all of them, by the node's `type`;
a transcript draws each block as a boundary of its own, so streaming into the last block redraws
that block alone. Give blocks an `$id`.

```json
{"$component": "buche:agent", "status": "working", "stats": "12s · 3.1k tokens", "blocks": [
  {"$id": "1", "type": "user", "text": "Fix the build"},
  {"$id": "2", "type": "thinking", "text": "Let me look at the error first."},
  {"$id": "3", "type": "tool", "id": "3", "name": "Bash", "input": "npm run build", "status": "running"},
  {"$id": "4", "type": "markdown", "text": "The build **passes** now."}
]}
```

- **transcript** (`type` absent, with `blocks`): `blocks`, `status` (`working`: a pulsing bar
  and a stop button; `done`; `stopped`; `errored`), `stats` (a short text, top right).
- **markdown** `{text}`: GFM (tables, strikethrough, task lists, bare URLs). Raw HTML shows as
  text; images as their alt text. Links open as any link does in buche (see below).
- **code** `{code, language?, title?, lineNumbers?}`, with a copy button. Highlighted: `js`,
  `ts`, `jsx`, `tsx`, `python`, `json`, `css`, `html`, `rust`, `shell`, `diff` (and their usual
  names and extensions); others plain. Fenced code in markdown is highlighted the same way.
- **thinking** `{text, done?}`: collapsed, the end of the latest thought in its summary
  ("Thinking…" until `done`). `text` may be a list of thoughts.
- **tool** `{id?, name, title?, icon?, meta?, input?, language?, diff?, output?,
  outputLanguage?, status?, ask?, open?, collapsed?}`: a card. `input` is a command (a string:
  code, shell for Bash-like names, or `language`) or arguments (an object: a table). `diff`:
  `{before, after}` (changed lines with one line of context) or a unified diff (a string).
  `output`: one short line under the input, or a collapsed "Output · N lines" (open if the
  status is `error`). `status`: `running` (the default without `output`), `ok`, `error`,
  `denied`, `pending`. With `ask: true` and `pending`: Allow / Deny buttons, which send `{agent:
  "permission", id, allow}` (`ask: {allow, deny}` relabels them). Without `input`, `diff` or
  `output`, just the head (a file read: `{"name": "Read", "icon": "👁", "title": "a.py"}`).
- **user** `{text}`: the user's message. **notice** `{text, detail?, level?}`: `error` (the
  default), `warn` (a quota), `info` ("interrupted").

Messages: `{agent: "stop"}`, `{agent: "permission", id, allow}`.

## `buche:html`

HTML, given as is, with a style sheet of its own: for a one-off view where writing a
component would be overkill.

```json
{"$component": "buche:html",
 "style": ".card { padding: 4px 8px; border: 1px solid var(--bu-border); } .on { color: var(--bu-ok); }",
 "content": [
   {"tag": "div", "attributes": {"class": "card"}, "children": [
     {"html": "<b>build</b> <span class='on'>passing</span>"},
     {"tag": "button", "attributes": {"onclick": "message:rebuild#main"}, "children": "Rebuild"}]},
   {"component": {"$component": "buche:table", "rows": [{"name": "a.txt"}]}}]}
```

Node:

- `style`: a style sheet, for this node's drawing only (nested components are out of its
  reach). It may change; each distinct sheet is kept by the page, so don't animate with it.
- `content`: HTML, which is any of
  - a string: text;
  - `{"html": "<p>markup</p>"}`: markup, parsed leniently;
  - `{"tag", "attributes"?, "children"?}`: an element; `children` is HTML, or a list of them;
  - `{"component": node}`: a node drawn by its own `$component` (`buche:json` if none), as a
    boundary of its own: a nested `buche:html`, a table...;
  - a list of them.

Event attributes (`onclick`, `oninput`, `onchange`, `onkeydown`...) take one kind of value:
`"message:<name>"` or `"message:<name>#<id>"`. The event then sends you
`{html: name, id?, event}`, `event` being the event as data (`type`, `key`, modifiers,
`value`, `checked`, `x`/`y`...). Any other value is dropped, as is whatever the page refuses of
any component (scripts, iframes, `javascript:` URLs, forms).

## `buche:json`

The default for a node without `$component` (or with an unknown one): the value laid out
plainly, keys and values, recursively. A nested object naming a `$component` is drawn by that
component, so `buche:json` doubles as a minimal layout:

```json
{"title": "build", "log": {"$component": "buche:editor", "value": "...", "readOnly": true}}
```

## `buche:carreau`

A tiling workspace: panes, tabs, groups, splits, floating windows, drag and drop, keyboard
navigation (Alt+Q). buche's window is one. A program can draw its own: `{layout?, cells: {id:
node}, tabs?: {id: {label, long?, icon?, accent?, status?}}, height?, cellLimit?}`; each tab
shows `cells[id]`, labelled by the cell's `$tab` or `tabs[id]`. Closing a tab sends
`{carreau: "close", cells: [id]}`: remove the cell from your state (`{carreau: "reopen", ...}`
if the user undid it first). The layout is UI state, kept with the view.

Usually you don't need this: to put several views in buche's own workspace, use extra views
(SKILL.md, section 6).

## `buche:pty`

A terminal screen, as its producer computes it (the emulator runs next to the PTY, not in the
page): `{cols, rows, lines: [{$id, runs: [{t, s?}]}], cursor, modes, alt, title?}`. The shell
draws every command's terminal output with it. It reports `{pty: "key", key, code,
...modifiers}`, `{pty: "paste", text}`, `{pty: "resize", cols, rows}`; the producer makes the
bytes. A program would use it only to show a terminal it runs itself.

## `buche:webpage`

A web page, embedded: `{"$component": "buche:webpage", "url": "https://example.com"}` (http or
https). It's the web's: the page can't talk to your program or the interface (no messages, no
commits); only buche's own key bindings typed in it go to buche. buche tells your program what
the page is as it changes: `{webpage: "page", url, title, icon}` (`icon`: its favicon, as a
tab's icon, or null), for its `$tab` say. A link clicked in it loads in
it; a middle click or a Mod+click (Cmd on macOS) opens a tab beside it, not shown. Mod+L shows
an address bar (back, forward, the address: Enter goes, Escape leaves); Mod+Left/Right go back
and forward (out of the page's text fields; elsewhere they still switch tabs). In buche's
window (Electron) it's a `<webview>` in a session of its own, granted no permissions; in a
browser, a sandboxed iframe (many sites refuse to be framed there).

**Wired** (`"wire": true`, buche's window only): the page reaches the network through your
program alone. Every http(s) request it makes (the page, scripts, images, XHRs, links followed)
comes to you as `{webpage: "fetch", id, url, method, headers, body?}` (`headers`: `[name, value]`
pairs, `Cookie` included; `body`: base64). Fetch it wherever you run (a remote machine's
`localhost`), and answer in your state: `responses: {<id>: {status, headers, body?}}` (base64
body; a redirect's `Location` is followed by the page, through you again), or `{<id>: {error}}`.
Once handed over, buche says `{webpage: "got", ids}`: remove them (only those you put there). A
link to a new window comes as `{webpage: "open", url, disposition}`, to go to by setting `url`.
Cookies are the page's session's (sent as `Cookie`, kept from `Set-Cookie`); WebSockets are
refused. In a pipeline, a filter sees the answers go down in the state and can rewrite them
(`browse URL | censor cat=dog`); the requests reach the last stage first, so a filter can also
answer some itself (in its state) and pass the rest upstream as its own messages (or let them
go around it: `passthrough`).

## Links

A link (`<a href>`) clicked in any component never navigates buche's window: an http(s) one
opens in a new tab (a `buche:webpage`, named after the page's title), beside the tab of the
cell it's in (out of the stream, if the cell is in one), and shown; a middle click or a
Mod+click opens it without showing it. Other links (mailto:, relative) do nothing. Your program
is not told: to act on a click yourself, use a button or an `onClick` without `href`.

## The shell's own

`buche:prompt` (the prompt), `buche:entry` (a command's cell: its echo, its terminal, its
drawing), `buche:nest` (a relayed process's cell): what the shell draws itself. Not for
programs.
