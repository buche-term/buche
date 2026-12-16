// The page's bridge to the main process (see main.ts): what the shell says comes on the
// "bridge" channel, and what the page says goes back on it. And webpages' links to open
// (`buche:webpage`: src/natives/webpage.ts), on "webview-open"; their favicons, fetched; and
// wired webpages' requests ("wire-request") and their answers.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("bucheBridge", {
    send: (msg) => ipcRenderer.send("bridge", msg),
    onMessage: (fn) => ipcRenderer.on("bridge", (_e, msg) => fn(msg)),
    // (The shell's first state is drawn: the window, hidden until then, is shown.)
    drawn: () => ipcRenderer.send("drawn"),
    // (Cmd+Q held (electron/main.ts, "Hold to quit"): `{state: "start" | "cancel", duration}`.)
    onQuitHint: (fn) => ipcRenderer.on("quit-hint", (_e, m) => fn(m)),
    webview: {
        onOpen: (fn) => {
            const listener = (_e, m) => fn(m);
            ipcRenderer.on("webview-open", listener);
            return () => ipcRenderer.removeListener("webview-open", listener);
        },
        favicon: (url, partition) => ipcRenderer.invoke("webview-favicon", String(url), partition == null ? null : String(partition)),
        // (Wired webpages: a session whose requests come here, to be answered (electron/main.ts).)
        wire: () => ipcRenderer.invoke("wire-claim"),
        unwire: (partition) => ipcRenderer.send("wire-release", String(partition)),
        onRequest: (fn) => {
            const listener = (_e, m) => fn(m);
            ipcRenderer.on("wire-request", listener);
            return () => ipcRenderer.removeListener("wire-request", listener);
        },
        respond: (partition, id, r) =>
            ipcRenderer.send("wire-response", {
                partition: String(partition),
                id: String(id),
                status: r?.status,
                headers: r?.headers,
                body: r?.body,
                error: r?.error,
            }),
    },
});
