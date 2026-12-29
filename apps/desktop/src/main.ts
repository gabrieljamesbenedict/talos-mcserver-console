import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';
import dgram from 'node:dgram';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const DISCOVERY_PORT = 45890;
const DISCOVERY_PROBE = 'TALOS_DISCOVER';

export interface DiscoveredCore {
  name: string;
  version: string;
  host: string;
  port: number;
  url: string;
}

function discoverCoresOnLan(timeoutMs = 1500): Promise<DiscoveredCore[]> {
  return new Promise((resolve) => {
    const found = new Map<string, DiscoveredCore>();
    const socket = dgram.createSocket('udp4');

    const finish = () => {
      try { socket.close(); } catch { /* ignore */ }
      resolve([...found.values()]);
    };

    socket.on('message', (msg, rinfo) => {
      try {
        const data = JSON.parse(msg.toString('utf8')) as {
          type?: string;
          name?: string;
          version?: string;
          port?: number;
        };
        if (data.type !== 'TALOS_CORE' || typeof data.port !== 'number') return;
        const url = `http://${rinfo.address}:${data.port}`;
        found.set(url, {
          name: data.name ?? rinfo.address,
          version: data.version ?? 'unknown',
          host: rinfo.address,
          port: data.port,
          url,
        });
      } catch {
        // Ignore malformed packets
      }
    });

    socket.on('error', () => finish());
    socket.bind(0, () => {
      socket.setBroadcast(true);
      const probe = Buffer.from(DISCOVERY_PROBE, 'utf8');
      socket.send(probe, DISCOVERY_PORT, '255.255.255.255');
      setTimeout(finish, timeoutMs);
    });
  });
}

function getSocketPath(): string {
  if (process.env.TALOS_SOCKET) return process.env.TALOS_SOCKET;
  if (process.platform === 'win32') return '\\\\.\\pipe\\talos-core';
  const base = process.env.TALOS_DATA_DIR ?? path.join(os.homedir(), '.talos-console');
  return path.join(base, 'core.sock');
}

function ipcHttpRequest(
  method: string,
  urlPath: string,
  body?: unknown,
): Promise<{ status: number; data: unknown }> {
  return new Promise((resolve, reject) => {
    const payload = body !== undefined ? JSON.stringify(body) : undefined;
    const headers: Record<string, string> = {};
    if (payload) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = String(Buffer.byteLength(payload));
    }

    const req = http.request(
      { socketPath: getSocketPath(), path: urlPath, method, headers },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          try {
            resolve({ status: res.statusCode ?? 500, data: raw ? JSON.parse(raw) : null });
          } catch {
            resolve({ status: res.statusCode ?? 500, data: raw });
          }
        });
      },
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function createWindow(): void {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    backgroundColor: '#0e0d0c',
    webPreferences: {
      preload: path.join(import.meta.dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  const devUrl = process.env.TALOS_WEB_DEV_URL;
  if (devUrl) {
    void win.loadURL(devUrl);
  } else {
    const indexPath = path.resolve(import.meta.dirname, '..', '..', 'web', 'dist', 'index.html');
    void win.loadFile(indexPath);
  }
}

ipcMain.handle('talos:ipcRequest', async (_event, method: string, urlPath: string, body?: unknown) => {
  return ipcHttpRequest(method, urlPath, body);
});

ipcMain.handle('talos:pickDirectory', async () => {
  const result = await dialog.showOpenDialog({ properties: ['openDirectory'] });
  return result.canceled ? null : result.filePaths[0] ?? null;
});

ipcMain.handle('talos:openExternal', async (_event, url: string) => {
  if (/^https?:\/\//i.test(url)) {
    await shell.openExternal(url);
  }
});

ipcMain.handle('talos:discoverCores', async (_event, timeoutMs?: number) => {
  return discoverCoresOnLan(typeof timeoutMs === 'number' ? timeoutMs : 1500);
});

app.whenReady().then(() => {
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
