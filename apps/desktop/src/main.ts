import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';
import crypto from 'node:crypto';
import dgram from 'node:dgram';
import http from 'node:http';
import type net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { checkDesktopUpdate, installDesktopUpdate } from './updater.js';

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

function encodeWsFrame(opcode: number, payload: Buffer): Buffer {
  const len = payload.length;
  const mask = crypto.randomBytes(4);
  let header: Buffer;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | opcode;
    header[1] = 0x80 | len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 0x80 | 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 0x80 | 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  const masked = Buffer.alloc(len);
  for (let i = 0; i < len; i++) {
    masked[i] = payload[i] ^ mask[i & 3];
  }
  return Buffer.concat([header, mask, masked]);
}

let wsSocket: net.Socket | null = null;
let wsWanted = false;
let wsReconnectTimer: ReturnType<typeof setTimeout> | null = null;

function broadcastToWindows(channel: string, payload: string): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send(channel, payload);
    }
  }
}

function connectLocalWs(): void {
  if (!wsWanted || wsSocket) return;
  const key = crypto.randomBytes(16).toString('base64');
  const req = http.request({
    socketPath: getSocketPath(),
    path: '/ws',
    method: 'GET',
    headers: {
      Connection: 'Upgrade',
      Upgrade: 'websocket',
      'Sec-WebSocket-Version': '13',
      'Sec-WebSocket-Key': key,
    },
  });

  req.on('upgrade', (_res, socket, head) => {
    wsSocket = socket;
    let buf: Buffer = head.length > 0 ? Buffer.from(head) : Buffer.alloc(0);

    const parseFrames = () => {
      while (buf.length >= 2) {
        const opcode = buf[0] & 0x0f;
        const isMasked = (buf[1] & 0x80) !== 0;
        let payloadLen = buf[1] & 0x7f;
        let offset = 2;
        if (payloadLen === 126) {
          if (buf.length < 4) return;
          payloadLen = buf.readUInt16BE(2);
          offset = 4;
        } else if (payloadLen === 127) {
          if (buf.length < 10) return;
          const bigLen = buf.readBigUInt64BE(2);
          if (bigLen > BigInt(Number.MAX_SAFE_INTEGER)) {
            socket.destroy();
            return;
          }
          payloadLen = Number(bigLen);
          offset = 10;
        }
        const maskLen = isMasked ? 4 : 0;
        if (buf.length < offset + maskLen + payloadLen) return;
        const maskKey = isMasked ? buf.subarray(offset, offset + 4) : null;
        offset += maskLen;
        let payload = buf.subarray(offset, offset + payloadLen);
        buf = buf.subarray(offset + payloadLen);
        if (maskKey) {
          const unmasked = Buffer.alloc(payloadLen);
          for (let i = 0; i < payloadLen; i++) unmasked[i] = payload[i] ^ maskKey[i & 3];
          payload = unmasked;
        }
        if (opcode === 0x01) {
          broadcastToWindows('talos:wsMessage', payload.toString('utf8'));
        } else if (opcode === 0x09) {
          socket.write(encodeWsFrame(0x0a, payload));
        } else if (opcode === 0x08) {
          socket.end();
          return;
        }
      }
    };

    if (buf.length > 0) parseFrames();
    socket.on('data', (chunk: Buffer) => {
      buf = buf.length > 0 ? Buffer.concat([buf, chunk]) : chunk;
      parseFrames();
    });
    socket.on('close', () => {
      if (wsSocket === socket) wsSocket = null;
      if (wsWanted && !wsReconnectTimer) {
        wsReconnectTimer = setTimeout(() => {
          wsReconnectTimer = null;
          connectLocalWs();
        }, 3000);
      }
    });
    socket.on('error', () => {
      socket.destroy();
    });
  });

  req.on('error', () => {
    if (wsWanted && !wsReconnectTimer) {
      wsReconnectTimer = setTimeout(() => {
        wsReconnectTimer = null;
        connectLocalWs();
      }, 3000);
    }
  });
  req.end();
}

function disconnectLocalWs(): void {
  wsWanted = false;
  if (wsReconnectTimer) {
    clearTimeout(wsReconnectTimer);
    wsReconnectTimer = null;
  }
  if (wsSocket) {
    try {
      wsSocket.write(encodeWsFrame(0x08, Buffer.alloc(0)));
      wsSocket.end();
    } catch {
      wsSocket.destroy();
    }
    wsSocket = null;
  }
}

ipcMain.handle('talos:ipcRequest', async (_event, method: string, urlPath: string, body?: unknown) => {
  return ipcHttpRequest(method, urlPath, body);
});

ipcMain.on('talos:wsConnect', () => {
  wsWanted = true;
  connectLocalWs();
});

ipcMain.on('talos:wsSend', (_event, msg: Record<string, unknown>) => {
  if (wsSocket && !wsSocket.destroyed) {
    wsSocket.write(encodeWsFrame(0x01, Buffer.from(JSON.stringify(msg), 'utf8')));
  }
});

ipcMain.on('talos:wsDisconnect', () => {
  disconnectLocalWs();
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

ipcMain.handle('talos:openPath', async (_event, dirPath: string) => {
  if (typeof dirPath === 'string' && dirPath.trim()) {
    return shell.openPath(dirPath);
  }
  return 'Invalid path';
});

ipcMain.handle('talos:discoverCores', async (_event, timeoutMs?: number) => {
  return discoverCoresOnLan(typeof timeoutMs === 'number' ? timeoutMs : 1500);
});

ipcMain.handle('talos:check-desktop-update', async () => {
  return checkDesktopUpdate();
});

ipcMain.handle('talos:install-desktop-update', async () => {
  return installDesktopUpdate();
});

app.whenReady().then(() => {
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  disconnectLocalWs();
  if (process.platform !== 'darwin') app.quit();
});
