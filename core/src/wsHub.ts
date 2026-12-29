import { WebSocketServer, WebSocket } from 'ws';
import type { IncomingMessage } from 'node:http';
import type { Server } from 'node:http';

export type Role = 'admin' | 'moderator' | 'friend';
export type SubscriptionChannel = 'console' | 'telemetry' | 'state' | 'players' | 'alerts';

export interface ConsoleLineItem {
  seq: number;
  level: 'INFO' | 'WARN' | 'ERROR' | 'FATAL' | 'RAW';
  text: string;
  ts: string;
}

interface ClientSession {
  ws: WebSocket;
  authenticated: boolean;
  isLocal: boolean;
  deviceId: string;
  role: Role;
  subscriptions: Map<string, Set<SubscriptionChannel>>;
  lastActivity: number;
  authTimer?: NodeJS.Timeout;
}

export interface WsHubCallbacks {
  authenticateToken?: (token: string) => { deviceId: string; role: Role } | null;
  getConsoleHistory: (serverId: string) => ConsoleLineItem[];
  onConsoleInput: (serverId: string, command: string) => { ok: boolean; error?: string };
}

const ROLE_RANK: Record<Role, number> = { friend: 1, moderator: 2, admin: 3 };

function canSubscribeChannel(role: Role, channel: SubscriptionChannel): boolean {
  if (channel === 'console' || channel === 'alerts') {
    return ROLE_RANK[role] >= ROLE_RANK.moderator;
  }
  return ROLE_RANK[role] >= ROLE_RANK.friend;
}

export class WsHub {
  private wss: WebSocketServer;
  private sessions = new Set<ClientSession>();
  private callbacks: WsHubCallbacks;
  private pingInterval: NodeJS.Timeout;

  constructor(callbacks: WsHubCallbacks) {
    this.callbacks = callbacks;
    this.wss = new WebSocketServer({ noServer: true });
    this.wss.on('connection', (ws, req) => this.handleConnection(ws, req));

    this.pingInterval = setInterval(() => {
      const now = Date.now();
      for (const session of this.sessions) {
        if (now - session.lastActivity > 90_000) {
          session.ws.terminate();
          this.sessions.delete(session);
          continue;
        }
        if (session.ws.readyState === WebSocket.OPEN) {
          session.ws.ping();
        }
      }
    }, 30_000);
    this.pingInterval.unref();
  }

  attachToServer(server: Server, isLocal: boolean): void {
    server.on('upgrade', (req, socket, head) => {
      const url = new URL(req.url ?? '/', 'http://localhost');
      if (url.pathname !== '/ws') {
        socket.destroy();
        return;
      }
      // Never accept tokens in URL query strings
      if (url.searchParams.has('token')) {
        socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
        socket.destroy();
        return;
      }
      (req as IncomingMessage & { _talosLocal?: boolean })._talosLocal = isLocal;
      this.wss.handleUpgrade(req, socket, head, (ws) => {
        this.wss.emit('connection', ws, req);
      });
    });
  }

  private handleConnection(ws: WebSocket, req: IncomingMessage): void {
    const isLocal = Boolean((req as IncomingMessage & { _talosLocal?: boolean })._talosLocal);
    const session: ClientSession = {
      ws,
      authenticated: isLocal,
      isLocal,
      deviceId: isLocal ? 'local' : '',
      role: isLocal ? 'admin' : 'friend',
      subscriptions: new Map(),
      lastActivity: Date.now(),
    };
    this.sessions.add(session);

    if (isLocal) {
      this.sendEnvelope(session, 'auth.ok', null, { deviceId: 'local', role: 'admin' });
    } else {
      session.authTimer = setTimeout(() => {
        if (!session.authenticated) {
          this.sendEnvelope(session, 'auth.error', null, {
            code: 'AUTH_TIMEOUT',
            message: 'Authentication frame not received within 5 seconds',
          });
          ws.close(4001, 'Auth timeout');
        }
      }, 5000);
    }

    ws.on('pong', () => {
      session.lastActivity = Date.now();
    });

    ws.on('message', (raw) => {
      session.lastActivity = Date.now();
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(raw.toString('utf8')) as Record<string, unknown>;
      } catch {
        return;
      }
      this.handleMessage(session, msg);
    });

    ws.on('close', () => {
      if (session.authTimer) clearTimeout(session.authTimer);
      this.sessions.delete(session);
    });
  }

  private handleMessage(session: ClientSession, msg: Record<string, unknown>): void {
    const op = msg.op;

    if (op === 'ping') {
      session.ws.send(JSON.stringify({ type: 'pong', ts: new Date().toISOString() }));
      return;
    }

    if (op === 'auth') {
      if (session.authenticated) return;
      const token = typeof msg.token === 'string' ? msg.token : '';
      const auth = this.callbacks.authenticateToken?.(token) ?? null;
      if (!auth) {
        this.sendEnvelope(session, 'auth.error', null, {
          code: 'TOKEN_INVALID',
          message: 'Invalid or revoked bearer token',
        });
        session.ws.close(4001, 'Invalid token');
        return;
      }
      if (session.authTimer) clearTimeout(session.authTimer);
      session.authenticated = true;
      session.deviceId = auth.deviceId;
      session.role = auth.role;
      this.sendEnvelope(session, 'auth.ok', null, { deviceId: auth.deviceId, role: auth.role });
      return;
    }

    if (!session.authenticated) {
      this.sendEnvelope(session, 'auth.error', null, {
        code: 'TOKEN_INVALID',
        message: 'Must authenticate before sending operations',
      });
      session.ws.close(4001, 'Unauthenticated');
      return;
    }

    if (op === 'subscribe' && typeof msg.serverId === 'string' && Array.isArray(msg.channels)) {
      const serverId = msg.serverId;
      let set = session.subscriptions.get(serverId);
      if (!set) {
        set = new Set();
        session.subscriptions.set(serverId, set);
      }
      for (const ch of msg.channels) {
        if (typeof ch !== 'string') continue;
        const channel = ch as SubscriptionChannel;
        if (!canSubscribeChannel(session.role, channel)) continue;
        set.add(channel);
        if (channel === 'console') {
          const lines = this.callbacks.getConsoleHistory(serverId);
          this.sendEnvelope(session, 'console.history', serverId, { lines });
        }
      }
      return;
    }

    if (op === 'unsubscribe' && typeof msg.serverId === 'string' && Array.isArray(msg.channels)) {
      const set = session.subscriptions.get(msg.serverId);
      if (!set) return;
      for (const ch of msg.channels) {
        if (typeof ch === 'string') set.delete(ch as SubscriptionChannel);
      }
      return;
    }

    if (op === 'console.input' && typeof msg.serverId === 'string' && typeof msg.command === 'string') {
      if (ROLE_RANK[session.role] < ROLE_RANK.moderator) return;
      this.callbacks.onConsoleInput(msg.serverId, msg.command);
    }
  }

  private sendEnvelope(
    session: ClientSession,
    type: string,
    serverId: string | null,
    payload: unknown,
  ): void {
    if (session.ws.readyState !== WebSocket.OPEN) return;
    session.ws.send(
      JSON.stringify({
        type,
        serverId,
        ts: new Date().toISOString(),
        payload,
      }),
    );
  }

  broadcast(
    serverId: string,
    channel: SubscriptionChannel,
    type: string,
    payload: unknown,
    transformForRole?: (role: Role, payload: unknown) => unknown,
  ): void {
    for (const session of this.sessions) {
      if (!session.authenticated) continue;
      const set = session.subscriptions.get(serverId);
      if (!set || !set.has(channel)) continue;
      if (!canSubscribeChannel(session.role, channel)) continue;
      const out = transformForRole ? transformForRole(session.role, payload) : payload;
      this.sendEnvelope(session, type, serverId, out);
    }
  }

  revokeDevice(deviceId: string): void {
    for (const session of this.sessions) {
      if (session.deviceId === deviceId) {
        this.sendEnvelope(session, 'device.revoked', null, {
          deviceId,
          reason: 'revoked_by_admin',
        });
        session.ws.close(4003, 'Device revoked');
      }
    }
  }

  closeAll(): void {
    clearInterval(this.pingInterval);
    for (const session of this.sessions) {
      session.ws.close(1001, 'Server shutting down');
    }
    this.sessions.clear();
    this.wss.close();
  }
}
