import type { WsChannel, WsMessage } from './types.js';

export type WsListener = (msg: WsMessage) => void;

export interface TalosWsOptions {
  baseUrl: string;
  token?: string | null;
  onAuthError?: (code: string | number, message?: string) => void;
}

export interface TalosWsLike {
  onMessage(listener: WsListener): () => void;
  connect(): void;
  subscribe(serverId: string, channels: WsChannel[]): void;
  unsubscribe(serverId: string, channels: WsChannel[]): void;
  sendCommand(serverId: string, command: string): void;
  disconnect(): void;
}

export class TalosWsClient implements TalosWsLike {
  private ws: WebSocket | null = null;
  private listeners = new Set<WsListener>();
  // Ref-counted subscriptions so multiple components can share a serverId/channel.
  private subCounts = new Map<string, Map<WsChannel, number>>();
  private authenticated = false;
  private closedByUser = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private baseUrl: string;
  private token: string | null;
  private onAuthError?: (code: string | number, message?: string) => void;

  constructor(opts: TalosWsOptions) {
    this.baseUrl = opts.baseUrl.replace(/\/$/, '');
    this.token = opts.token ?? null;
    this.onAuthError = opts.onAuthError;
  }

  onMessage(listener: WsListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private flushSubscriptions(): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || !this.authenticated) return;
    for (const [serverId, channelMap] of this.subCounts.entries()) {
      const channels = [...channelMap.keys()];
      if (channels.length > 0) {
        this.ws.send(JSON.stringify({ op: 'subscribe', serverId, channels }));
      }
    }
  }

  connect(): void {
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }
    this.closedByUser = false;
    this.authenticated = false;
    const wsUrl = this.baseUrl.replace(/^http/, 'ws') + '/ws';
    const ws = new WebSocket(wsUrl);
    this.ws = ws;

    ws.addEventListener('open', () => {
      if (this.token) {
        ws.send(JSON.stringify({ op: 'auth', token: this.token }));
      } else {
        this.authenticated = true;
        this.flushSubscriptions();
      }
    });

    ws.addEventListener('message', (event) => {
      let msg: WsMessage;
      try {
        msg = JSON.parse(String(event.data)) as WsMessage;
      } catch {
        return;
      }
      if (msg.type === 'auth.ok') {
        this.authenticated = true;
        this.flushSubscriptions();
      } else if (msg.type === 'auth.error') {
        this.authenticated = false;
        this.closedByUser = true;
        const p = msg.payload as { code?: string; message?: string } | undefined;
        this.onAuthError?.(p?.code ?? 'AUTH_ERROR', p?.message);
      } else if (msg.type === 'device.revoked') {
        this.authenticated = false;
        this.closedByUser = true;
        const p = msg.payload as { reason?: string } | undefined;
        this.onAuthError?.('DEVICE_REVOKED', p?.reason ?? 'Device revoked');
      }
      for (const listener of this.listeners) listener(msg);
    });

    ws.addEventListener('close', (event) => {
      this.ws = null;
      this.authenticated = false;
      if (event.code === 4001 || event.code === 4003) {
        this.closedByUser = true;
        this.onAuthError?.(event.code, event.reason || 'Authentication failed');
        return;
      }
      if (!this.closedByUser) {
        this.reconnectTimer = setTimeout(() => this.connect(), 3000);
      }
    });
  }

  subscribe(serverId: string, channels: WsChannel[]): void {
    let channelMap = this.subCounts.get(serverId);
    if (!channelMap) {
      channelMap = new Map();
      this.subCounts.set(serverId, channelMap);
    }
    const newlyAdded: WsChannel[] = [];
    for (const ch of channels) {
      const prev = channelMap.get(ch) ?? 0;
      channelMap.set(ch, prev + 1);
      if (prev === 0) newlyAdded.push(ch);
    }
    if (newlyAdded.length > 0 && this.ws?.readyState === WebSocket.OPEN && this.authenticated) {
      this.ws.send(JSON.stringify({ op: 'subscribe', serverId, channels: newlyAdded }));
    }
  }

  unsubscribe(serverId: string, channels: WsChannel[]): void {
    const channelMap = this.subCounts.get(serverId);
    if (!channelMap) return;
    const toRemove: WsChannel[] = [];
    for (const ch of channels) {
      const prev = channelMap.get(ch) ?? 0;
      if (prev <= 1) {
        channelMap.delete(ch);
        if (prev === 1) toRemove.push(ch);
      } else {
        channelMap.set(ch, prev - 1);
      }
    }
    if (channelMap.size === 0) {
      this.subCounts.delete(serverId);
    }
    if (toRemove.length > 0 && this.ws?.readyState === WebSocket.OPEN && this.authenticated) {
      this.ws.send(JSON.stringify({ op: 'unsubscribe', serverId, channels: toRemove }));
    }
  }

  sendCommand(serverId: string, command: string): void {
    if (this.ws?.readyState === WebSocket.OPEN && this.authenticated) {
      this.ws.send(JSON.stringify({ op: 'console.input', serverId, command }));
    }
  }

  disconnect(): void {
    this.closedByUser = true;
    this.authenticated = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      const socket = this.ws;
      this.ws = null;
      if (socket.readyState === WebSocket.CONNECTING) {
        socket.onopen = () => socket.close();
        socket.onmessage = null;
        socket.onerror = null;
        socket.onclose = null;
      } else if (socket.readyState === WebSocket.OPEN) {
        socket.close();
      }
    }
  }
}
