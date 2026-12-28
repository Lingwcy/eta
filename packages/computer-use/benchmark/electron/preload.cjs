const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("record", (patch) => ipcRenderer.send("record", patch));
