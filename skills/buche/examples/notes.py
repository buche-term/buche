#!/usr/bin/env python3
"""A notes list drawn by its own components: adding, checking and removing notes are messages,
the program owns the state and answers with patches. The draft being typed is UI state
(ctx.set): the program only sees it when "add" sends it. Closing the tab with notes left asks
first (SIGTERM is trapped; cancelling sets $closing back to false). Standard library only.

    python3 notes.py
"""

import json
import os
import select
import signal
import stat
import sys

def channel_fd() -> int:
    """The channel's fd, as the greeting ($BUCHE_CHANNEL) names it; 0 outside of buche."""
    try:
        greeting = json.loads(os.environ.get("BUCHE_CHANNEL") or "null")
        fd = greeting.get("fd", 3)
        st = os.fstat(fd)
    except (ValueError, AttributeError, OSError):
        return 0
    socket = greeting.get("socket")
    return fd if not socket or [st.st_dev, st.st_ino] == socket else 0


FD = channel_fd()
if not FD:
    sys.exit("notes.py: run me in buche (no channel on fd 3)")

LIST = r"""{
  render(node, ctx) {
    const add = () => {
      const text = (node.draft ?? "").trim();
      if (text) ctx.commit({patch: [{op: "add", path: "/draft", value: ""}], message: {action: "add", text}});
    };
    const asking = node.$closing === true;
    return ctx.html`<div class="notes">
      <ul>${node.items.map((item, i) => ctx.render("items", i))}</ul>
      <div class="new">
        <input placeholder="A note" value=${node.draft ?? ""} focus=${node.items.length}
               onInput=${(e) => ctx.set("draft", e.value)}
               onKeyDown=${ctx.on((e) => e.key === "Enter" && add(), {prevent: ["Enter"]})}/>
        <button onClick=${add}>add</button>
        <button onClick=${() => ctx.send({action: "quit"})}>quit</button>
      </div>
      ${asking ? ctx.html`<div class="ask">${node.items.length} notes left. Close anyway?
          <button onClick=${() => ctx.send({action: "quit"})}>close</button>
          <button onClick=${() => ctx.send({action: "stay"})}>cancel</button></div>` : null}
    </div>`;
  },
  style: `
    .notes { font: var(--bu-size) var(--bu-font-sans); color: var(--bu-fg); padding: 4px 8px; }
    ul { list-style: none; margin: 0; padding: 0; }
    .new { display: flex; gap: 6px; margin-top: 4px; }
    input { flex: 1; background: var(--bu-bg-alt); color: inherit; border: 1px solid var(--bu-border); padding: 2px 6px; }
    .ask { margin-top: 6px; padding: 4px 8px; border: 1px solid var(--bu-warn); }
  `
}"""

# (A child component draws in a boundary of its own: inherited properties (font, color) don't come
# through from its parent, only the --bu-* theme variables. It styles itself.)
ITEM = r"""{
  render: (item, ctx) => ctx.html`<li class=${item.done ? "done" : ""}>
    <input type="checkbox" checked=${item.done} onChange=${() => ctx.send({action: "toggle", id: item.$id})}/>
    <span>${item.text}</span>
    <button onClick=${() => ctx.send({action: "remove", id: item.$id})}>×</button>
  </li>`,
  style: `
    li { display: flex; gap: 6px; align-items: center; font: var(--bu-size) var(--bu-font-sans); color: var(--bu-fg); }
    li.done span { text-decoration: line-through; opacity: .6; }
  `
}"""


def send(m: dict) -> None:
    os.write(FD, (json.dumps(m) + "\n").encode())


def patch(*ops: dict) -> None:
    send({"type": "patch", "patch": list(ops)})


items: list[dict] = []
next_id = 1


def tab() -> dict:
    left = sum(1 for i in items if not i["done"])
    return {"label": {"parts": [{"text": f"notes ({left})", "style": "sans"}]}}


def changed() -> None:
    patch({"op": "replace", "path": "/items", "value": items}, {"op": "replace", "path": "/$tab", "value": tab()})


send({"protocol": 1, "pid": os.getpid()})
send({"type": "components", "components": {"notes:list": LIST, "notes:item": ITEM}})
send({"type": "state", "state": {"$component": "notes:list", "$tab": tab(), "items": [], "draft": ""}})

# (Closing the tab: SIGTERM. With notes left, ask: the shell has set `$closing: true` in what we
# draw, which shows the question. A self-pipe wakes the loop below.)
wake_r, wake_w = os.pipe()
signal.signal(signal.SIGTERM, lambda *_: os.write(wake_w, b"t"))

buf = b""
while True:
    ready, _, _ = select.select([FD, wake_r], [], [])
    if wake_r in ready:
        os.read(wake_r, 64)
        if not items:
            sys.exit(0)
        patch({"op": "add", "path": "/$closing", "value": True})  # (In case the signal came from elsewhere.)
    if FD not in ready:
        continue
    chunk = os.read(FD, 65536)
    if not chunk:
        sys.exit(0)
    buf += chunk
    while b"\n" in buf:
        line, buf = buf.split(b"\n", 1)
        m = json.loads(line)
        if m.get("type") == "close":
            sys.exit(0)
        d = m.get("data") if m.get("type") == "message" else None
        if not isinstance(d, dict):
            continue
        match d.get("action"):
            case "add":
                items.append({"$id": str(next_id), "$component": "notes:item", "text": d["text"], "done": False})
                next_id += 1
                changed()
            case "toggle":
                for i in items:
                    if i["$id"] == d["id"]:
                        i["done"] = not i["done"]
                changed()
            case "remove":
                items = [i for i in items if i["$id"] != d["id"]]
                changed()
            case "stay":
                patch({"op": "add", "path": "/$closing", "value": False})  # (The close is off.)
            case "quit":
                sys.exit(0)
