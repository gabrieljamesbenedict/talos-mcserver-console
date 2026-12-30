export interface DiscoveredCore {
  name: string;
  version: string;
  host: string;
  port: number;
  url: string;
}

export interface TalosDesktopBridge {
  ipcRequest: (
    method: string,
    path: string,
    body?: unknown,
  ) => Promise<{ status: number; data: unknown }>;
  pickDirectory: () => Promise<string | null>;
  openExternal: (url: string) => Promise<void>;
  discoverCores: (timeoutMs?: number) => Promise<DiscoveredCore[]>;
  wsConnect: () => void;
  wsSend: (msg: Record<string, unknown>) => void;
  wsDisconnect: () => void;
  onWsMessage: (cb: (raw: string) => void) => () => void;
}

declare global {
  interface Window {
    talosDesktop?: TalosDesktopBridge;
  }
}

export {};
