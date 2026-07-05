const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  isElectron: true,
  toggleFullscreen: () => ipcRenderer.invoke('fullscreen:toggle'),
  getFullscreen: () => ipcRenderer.invoke('fullscreen:get'),
  quit: () => ipcRenderer.invoke('app:quit')
});
