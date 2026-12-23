#!/usr/bin/env python3
"""The files of a directory, as a buche:table: Enter on a row prints the file's first lines,
renaming a cell renames the file. Standard library only: the raw protocol on fd 3.

    python3 files.py [DIR]

Outside buche (no channel on fd 3), it lists the files as text.
"""

import json
import os
import sys

DIR = sys.argv[1] if len(sys.argv) > 1 else "."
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


def in_buche() -> bool:
    return FD > 0


def rows() -> list[dict]:
    out = []
    for name in sorted(os.listdir(DIR)):
        path = os.path.join(DIR, name)
        if os.path.isfile(path):
            out.append({"$id": name, "name": name, "size": os.path.getsize(path)})
    return out


if not in_buche():
    for r in rows():
        print(f"{r['size']:>10}  {r['name']}")
    sys.exit(0)


def send(m: dict) -> None:
    os.write(FD, (json.dumps(m) + "\n").encode())


def publish() -> None:
    send({"type": "patch", "patch": [{"op": "replace", "path": "/rows", "value": rows()}]})


send({"protocol": 1, "pid": os.getpid()})
send({"type": "state", "state": {
    "$tab": {"label": os.path.basename(os.path.abspath(DIR)) or "/"},
    "$component": "buche:table",
    "columns": [{"key": "name", "editable": True}, {"key": "size", "type": "number", "align": "right"}],
    "sortable": True,
    "rows": rows(),
}})

buf = b""
while chunk := os.read(FD, 65536):
    buf += chunk
    while b"\n" in buf:
        line, buf = buf.split(b"\n", 1)
        m = json.loads(line)
        if m.get("type") == "close":
            sys.exit(0)
        d = m.get("data") if m.get("type") == "message" else None
        if not isinstance(d, dict):
            continue
        if d.get("table") == "activate":
            # (Printed: a program that draws and prints has its output in a tab beside, "output".)
            name = d["row"]["name"]
            with open(os.path.join(DIR, name), errors="replace") as f:
                print(f"--- {name}", *f.readlines()[:5], sep="", flush=True)
        elif d.get("table") == "edit" and d.get("key") == "name":
            old, new = d["old"], d["value"]
            if new and "/" not in new and not os.path.exists(os.path.join(DIR, new)):
                os.rename(os.path.join(DIR, old), os.path.join(DIR, new))
            publish()  # (The state as it is now: the rename, or the old name back if refused.)
