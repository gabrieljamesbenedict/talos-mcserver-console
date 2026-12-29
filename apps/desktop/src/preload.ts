import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('talosDesktop', {
  ipcRequest: (method: string, urlPath: string, body?: unknown) =>
    ipcRenderer.invoke('talos:ipcRequest', method, urlPath, body),
  pickDirectory: () => ipcRenderer.invoke('talos:pickDirectory'),
  openExternal: (url: string) => ipcRenderer.invoke('talos:openExternal', url),
  discoverCores: (timeoutMs?: number) => ipcRenderer.invoke('talos:discoverCores', timeoutMs),
});
