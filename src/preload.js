// جسر آمن بين الواجهة والعملية الرئيسية
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('kj', {
  call: (name, ...args) => ipcRenderer.invoke(name, ...args),
  onChanged: (fn) => ipcRenderer.on('changed', (_e, data) => fn(data)),
  onUpdate: (fn) => ipcRenderer.on('update', (_e, data) => fn(data)),
});
