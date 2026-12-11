// The page's bridge to the main process (see main.ts): what the shell says comes on the
// "bridge" channel, and what the page says goes back on it.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("bucheBridge", {
    send: (msg) => ipcRenderer.send("bridge", msg),
    onMessage: (fn) => ipcRenderer.on("bridge", (_e, msg) => fn(msg)),
});
