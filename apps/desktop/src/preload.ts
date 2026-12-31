import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('talosDesktop', {
  ipcRequest: (method: string, urlPath: string, body?: unknown) =>
    ipcRenderer.invoke('talos:ipcRequest', method, urlPath, body),
  pickDirectory: () => ipcRenderer.invoke('talos:pickDirectory'),
  openExternal: (url: string) => ipcRenderer.invoke('talos:openExternal', url),
  openPath: (dirPath: string) => ipcRenderer.invoke('talos:openPath', dirPath),
  discoverCores: (timeoutMs?: number) => ipcRenderer.invoke('talos:discoverCores', timeoutMs),
  checkDesktopUpdate: () => ipcRenderer.invoke('talos:check-desktop-update'),
  installDesktopUpdate: () => ipcRenderer.invoke('talos:install-desktop-update'),
  wsConnect: () => ipcRenderer.send('talos:wsConnect'),
  wsSend: (msg: Record<string, unknown>) => ipcRenderer.send('talos:wsSend', msg),
  wsDisconnect: () => ipcRenderer.send('talos:wsDisconnect'),
  onWsMessage: (cb: (raw: string) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, raw: string) => cb(raw);
    ipcRenderer.on('talos:wsMessage', handler);
    return () => ipcRenderer.removeListener('talos:wsMessage', handler);
  },
});
