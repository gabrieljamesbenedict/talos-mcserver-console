import dgram from 'node:dgram';
import os from 'node:os';

export const DISCOVERY_PORT = 45890;
export const DISCOVERY_PROBE = 'TALOS_DISCOVER';

export interface DiscoveryResponderOptions {
  lanPort: number;
  version: string;
  hostName?: string;
}

export interface DiscoveryResponder {
  close: () => void;
}

/**
 * Lightweight zero-dependency UDP responder so Talos Desktop apps on the
 * same LAN can discover this @talos/core instance without manual IP entry.
 */
export function startDiscoveryResponder(opts: DiscoveryResponderOptions): DiscoveryResponder {
  const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  const hostName = opts.hostName ?? os.hostname();

  socket.on('message', (msg, rinfo) => {
    if (msg.toString('utf8').trim() !== DISCOVERY_PROBE) return;
    const reply = Buffer.from(
      JSON.stringify({
        type: 'TALOS_CORE',
        name: hostName,
        version: opts.version,
        port: opts.lanPort,
      }),
      'utf8',
    );
    socket.send(reply, rinfo.port, rinfo.address);
  });

  socket.on('error', (err) => {
    console.warn('[talos-core] discovery responder error:', err.message);
  });

  socket.bind(DISCOVERY_PORT, '0.0.0.0');

  return {
    close: () => {
      try {
        socket.close();
      } catch {
        // Ignore if already closed
      }
    },
  };
}
