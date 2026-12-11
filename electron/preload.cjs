// The page's bridge to the main process (see main.ts): what the shell says comes on the
// "bridge" channel, and what the page says goes back on it. And webpages' links to open
// (`buche:webpage`: src/natives/webpage.ts), on "webview-open"; and their favicons, fetched.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("bucheBridge", {
    send: (msg) => ipcRenderer.send("bridge", msg),
    onMessage: (fn) => ipcRenderer.on("bridge", (_e, msg) => fn(msg)),
    webview: {
        onOpen: (fn) => {
            const listener = (_e, m) => fn(m);
            ipcRenderer.on("webview-open", listener);
            return () => ipcRenderer.removeListener("webview-open", listener);
        },
        favicon: (url) => ipcRenderer.invoke("webview-favicon", String(url)),
    },
});
