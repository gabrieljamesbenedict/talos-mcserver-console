import net from 'node:net';
import type { ProcessManager } from './processManager.js';

function readVarInt(buf: Buffer, offset: number): { value: number; next: number } | null {
  let numRead = 0;
  let result = 0;
  let pos = offset;
  while (pos < buf.length) {
    const byte = buf[pos++];
    result |= (byte & 0x7f) << (7 * numRead);
    numRead++;
    if (numRead > 5) return null;
    if ((byte & 0x80) === 0) return { value: result, next: pos };
  }
  return null;
}

/**
 * Minimal Minecraft handshake packet detector.
 * Returns `2` for Login intent, `1` for Status ping, or `null` if incomplete/unknown.
 */
function parseHandshakeIntent(buf: Buffer): number | null {
  const len = readVarInt(buf, 0);
  if (!len) return null;
  const pktId = readVarInt(buf, len.next);
  if (!pktId || pktId.value !== 0) return null;
  const proto = readVarInt(buf, pktId.next);
  if (!proto) return null;
  const addrLen = readVarInt(buf, proto.next);
  if (!addrLen) return null;
  const afterAddr = addrLen.next + addrLen.value;
  if (afterAddr + 2 >= buf.length) return null;
  const intent = readVarInt(buf, afterAddr + 2);
  return intent ? intent.value : null;
}

export class WakeOnJoinManager {
  private listeners = new Map<string, net.Server>();

  constructor(private pm: ProcessManager) {}

  isListening(serverId: string): boolean {
    return this.listeners.has(serverId);
  }

  enable(serverId: string, port: number): void {
    if (this.listeners.has(serverId)) return;
    const server = net.createServer((socket) => {
      let buf = Buffer.alloc(0);
      socket.on('data', (chunk) => {
        buf = Buffer.concat([buf, chunk]);
        const intent = parseHandshakeIntent(buf);
        if (intent === null) return;
        socket.end();
        if (intent === 2) {
          this.disable(serverId);
          void this.pm.power(serverId, 'start').catch((err: unknown) => {
            console.error(`[talos-core] wake-on-join failed for ${serverId}:`, err);
          });
        }
      });
      socket.on('error', () => { /* ignore client disconnects */ });
      socket.setTimeout(5000, () => socket.destroy());
    });

    server.on('error', (err) => {
      console.error(`[talos-core] wake proxy error on port ${port} for ${serverId}:`, err);
      this.listeners.delete(serverId);
    });

    server.listen(port, '0.0.0.0');
    this.listeners.set(serverId, server);
  }

  disable(serverId: string): void {
    const server = this.listeners.get(serverId);
    if (!server) return;
    this.listeners.delete(serverId);
    server.close();
  }

  closeAll(): void {
    for (const id of [...this.listeners.keys()]) {
      this.disable(id);
    }
  }
}
