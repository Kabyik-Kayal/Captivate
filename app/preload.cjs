const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('captivate', {
  settings: () => ipcRenderer.invoke('settings:get'),
  pickShow: () => ipcRenderer.invoke('show:pick'),
  samplePath: () => ipcRenderer.invoke('show:sample'),
  checkShow: (file) => ipcRenderer.invoke('show:check', file),
  start: (file, opts) => ipcRenderer.invoke('session:start', file, opts),
  stop: () => ipcRenderer.invoke('session:stop'),
  openOperator: () => ipcRenderer.invoke('window:operator'),
  openProjector: () => ipcRenderer.invoke('window:projector'),
  openExternal: (url) => ipcRenderer.invoke('open:external', url),
});
