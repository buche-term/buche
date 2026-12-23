// A "shell" for tests/e2e/links.e2e.mjs: one cell, an agent's markdown with a link to $LINK_URL.
// It speaks buche's protocol on the fd its greeting ($BUCHE_CHANNEL) names, and closes its cells when asked.
import { openSync, writeSync, createReadStream } from "node:fs";

const fd = JSON.parse(process.env.BUCHE_CHANNEL).fd;
const send = (m) => writeSync(fd, JSON.stringify(m) + "\n");
send({ protocol: 1, pid: process.pid });
send({ type: "state", state: { cells: { main: { $component: "buche:agent", type: "markdown", text: `See [the page](${process.env.LINK_URL}).`, $tab: { label: "agent" } } } } });
let buf = "";
createReadStream(null, { fd, autoClose: false }).on("data", (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
        const m = JSON.parse(buf.slice(0, i));
        buf = buf.slice(i + 1);
        if (m.type === "close") process.exit(0);
    }
});
setInterval(() => {}, 1 << 30);
void openSync;
