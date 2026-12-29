export interface TalosDesktopBridge {
  ipcRequest: (
    method: string,
    path: string,
    body?: unknown,
  ) => Promise<{ status: number; data: unknown }>;
  pickDirectory: () => Promise<string | null>;
  openExternal: (url: string) => Promise<void>;
}

declare global {
  interface Window {
    talosDesktop?: TalosDesktopBridge;
  }
}

export {};
