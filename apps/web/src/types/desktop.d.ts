export interface DiscoveredCore {
  name: string;
  version: string;
  host: string;
  port: number;
  url: string;
}

export interface DesktopUpdateAsset {
  name: string;
  url: string;
  size: number;
}

export interface DesktopUpdateInfo {
  status: 'up-to-date' | 'update-available' | 'no-releases' | 'error';
  currentVersion: string;
  latestVersion?: string;
  releaseName?: string;
  releaseUrl?: string;
  notes?: string;
  publishedAt?: string;
  matchedAsset?: DesktopUpdateAsset | null;
  checksumAsset?: DesktopUpdateAsset | null;
  isPackaged: boolean;
  checkedAt: string;
  error?: string;
}

export interface DesktopUpdateInstallResult {
  ok: boolean;
  status: 'launched-installer' | 'opened-release-page' | 'up-to-date' | 'refused' | 'no-releases';
  message: string;
  sha256Verified?: boolean;
  filePath?: string;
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
  checkDesktopUpdate?: () => Promise<DesktopUpdateInfo>;
  installDesktopUpdate?: () => Promise<DesktopUpdateInstallResult>;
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
