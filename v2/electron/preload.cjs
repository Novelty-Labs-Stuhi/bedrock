const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("v2", {
  load: () => ipcRenderer.invoke("v2-load"),
  saveText: (text) => ipcRenderer.invoke("v2-save-text", text),
  saveLayout: (text) => ipcRenderer.invoke("v2-save-layout", text),
  fit: (w, h) => ipcRenderer.invoke("v2-fit", w, h),
  plan: (w, h) => ipcRenderer.invoke("v2-plan", w, h),
  grow: () => ipcRenderer.invoke("v2-grow"),
  shrink: (w, h) => ipcRenderer.invoke("v2-shrink", w, h),
  open: (how) => ipcRenderer.invoke("v2-open", how),
  menu: (opts) => ipcRenderer.invoke("v2-menu", opts),
  contexts: (ids) => ipcRenderer.invoke("v2-contexts", ids),
  onContext: (fn) => ipcRenderer.on("v2-context", (_e, id, tokens) => fn(id, tokens)),
  onMode: (fn) => ipcRenderer.on("v2-mode", (_e, mode) => fn(mode)),
});
