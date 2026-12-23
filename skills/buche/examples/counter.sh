#!/usr/bin/env bash
# A counter drawn in a ui cell, over the fd 3 channel, with no library: the
# button sends a message, the script answers with a patch.
[ -n "$BUCHE_CHANNEL" ] && [ -S /dev/fd/3 ] || { echo "counter.sh: no buche channel on fd 3" >&2; exit 1; }

send() { printf '%s\n' "$1" >&3; }

send '{"protocol":1}'
send '{"type":"components","components":{"counter":"(node, ctx) => ctx.html`<button onClick=${() => ctx.send({action: \"inc\"})}>clicked ${node.n} times</button> <button onClick=${() => ctx.send({action: \"quit\"})}>quit</button>`"}}'
send '{"type":"state","state":{"$component":"counter","n":0}}'

n=0
while IFS= read -r line <&3; do
  case "$(jq -r '.type + ":" + (.data.action // "")' <<<"$line")" in
    message:inc)
      n=$((n + 1))
      send "{\"type\":\"patch\",\"patch\":[{\"op\":\"replace\",\"path\":\"/n\",\"value\":$n}]}" ;;
    message:quit) exit 0 ;;
  esac
done
