import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface CoreConfig {
  lanEnabled: boolean;
  lanPort: number;
  serveWebUi: boolean;
  upnpEnabled: boolean;
  autoCheckUpdates: boolean;
  updateRepo?: string;
}

export const DEFAULT_CONFIG: CoreConfig = {
  lanEnabled: false,
  lanPort: 25580,
  serveWebUi: true,
  upnpEnabled: false,
  autoCheckUpdates: true,
};

export function atomicWriteFileSync(targetPath: string, content: string): void {
  const tmpPath = `${targetPath}.tmp`;
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  fs.writeFileSync(tmpPath, content, 'utf8');
  fs.renameSync(tmpPath, targetPath);
}

export function resolveDataDir(argv: string[] = process.argv.slice(2)): string {
  const flagIdx = argv.indexOf('--data-dir');
  if (flagIdx !== -1 && argv[flagIdx + 1]) {
    return path.resolve(argv[flagIdx + 1]);
  }
  if (process.env.TALOS_DATA_DIR) {
    return path.resolve(process.env.TALOS_DATA_DIR);
  }
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA ?? path.join(os.homedir(), 'AppData', 'Roaming');
    return path.join(appData, 'Talos-Console');
  }
  return path.join(os.homedir(), '.talos-console');
}

export function ensureDataDirectories(dataDir: string): {
  dataDir: string;
  serversDir: string;
  backupsDir: string;
} {
  const serversDir = path.join(dataDir, 'servers');
  const backupsDir = path.join(dataDir, 'backups');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(serversDir, { recursive: true });
  fs.mkdirSync(backupsDir, { recursive: true });
  return { dataDir, serversDir, backupsDir };
}

export function loadConfig(dataDir: string): CoreConfig {
  const configPath = path.join(dataDir, 'config.json');
  if (!fs.existsSync(configPath)) {
    atomicWriteFileSync(configPath, JSON.stringify(DEFAULT_CONFIG, null, 2) + '\n');
    return { ...DEFAULT_CONFIG };
  }
  const raw = JSON.parse(fs.readFileSync(configPath, 'utf8')) as Partial<CoreConfig>;
  return {
    lanEnabled: typeof raw.lanEnabled === 'boolean' ? raw.lanEnabled : DEFAULT_CONFIG.lanEnabled,
    lanPort: typeof raw.lanPort === 'number' ? raw.lanPort : DEFAULT_CONFIG.lanPort,
    serveWebUi: typeof raw.serveWebUi === 'boolean' ? raw.serveWebUi : DEFAULT_CONFIG.serveWebUi,
    upnpEnabled: typeof raw.upnpEnabled === 'boolean' ? raw.upnpEnabled : DEFAULT_CONFIG.upnpEnabled,
    autoCheckUpdates: typeof raw.autoCheckUpdates === 'boolean' ? raw.autoCheckUpdates : DEFAULT_CONFIG.autoCheckUpdates,
    ...(typeof raw.updateRepo === 'string' && raw.updateRepo.trim() ? { updateRepo: raw.updateRepo.trim() } : {}),
  };
}

export function saveConfig(dataDir: string, config: CoreConfig): void {
  const configPath = path.join(dataDir, 'config.json');
  atomicWriteFileSync(configPath, JSON.stringify(config, null, 2) + '\n');
}

export function getDefaultSocketPath(dataDir: string): string {
  if (process.env.TALOS_SOCKET) {
    return process.env.TALOS_SOCKET;
  }
  if (process.platform === 'win32') {
    return '\\\\.\\pipe\\talos-core';
  }
  return path.join(dataDir, 'core.sock');
}
