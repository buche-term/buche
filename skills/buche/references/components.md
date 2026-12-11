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

## The shell's own

`buche:prompt` (the prompt), `buche:entry` (a command's cell: its echo, its terminal, its
drawing), `buche:nest` (a relayed process's cell): what the shell draws itself. Not for
programs.
