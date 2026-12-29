import type { WsChannel, WsMessage } from './types.js';

export type WsListener = (msg: WsMessage) => void;

export interface TalosWsOptions {
  baseUrl: string;
  token?: string | null;
}

export class TalosWsClient {
  private ws: WebSocket | null = null;
  private listeners = new Set<WsListener>();
  private subscriptions = new Map<string, Set<WsChannel>>();
  private closedByUser = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private baseUrl: string;
  private token: string | null;

  constructor(opts: TalosWsOptions) {
    this.baseUrl = opts.baseUrl.replace(/\/$/, '');
    this.token = opts.token ?? null;
  }

  onMessage(listener: WsListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  connect(): void {
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }
    this.closedByUser = false;
    const wsUrl = this.baseUrl.replace(/^http/, 'ws') + '/ws';
    const ws = new WebSocket(wsUrl);
    this.ws = ws;

    ws.addEventListener('open', () => {
      if (this.token) {
        ws.send(JSON.stringify({ type: 'auth', token: this.token }));
      }
      for (const [serverId, channels] of this.subscriptions.entries()) {
        if (channels.size > 0) {
          ws.send(JSON.stringify({ type: 'subscribe', serverId, channels: [...channels] }));
        }
      }
    });

    ws.addEventListener('message', (event) => {
      try {
        const msg = JSON.parse(String(event.data)) as WsMessage;
        for (const listener of this.listeners) listener(msg);
      } catch {
        // Ignore non-JSON frames
      }
    });

    ws.addEventListener('close', () => {
      this.ws = null;
      if (!this.closedByUser) {
        this.reconnectTimer = setTimeout(() => this.connect(), 3000);
      }
    });
  }

  subscribe(serverId: string, channels: WsChannel[]): void {
    let set = this.subscriptions.get(serverId);
    if (!set) {
      set = new Set();
      this.subscriptions.set(serverId, set);
    }
    for (const ch of channels) set.add(ch);
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'subscribe', serverId, channels }));
    }
  }

  unsubscribe(serverId: string, channels: WsChannel[]): void {
    const set = this.subscriptions.get(serverId);
    if (set) {
      for (const ch of channels) set.delete(ch);
    }
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'unsubscribe', serverId, channels }));
    }
  }

  sendCommand(serverId: string, command: string): void {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'console.input', serverId, command }));
    }
  }

  disconnect(): void {
    this.closedByUser = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
  }
}
