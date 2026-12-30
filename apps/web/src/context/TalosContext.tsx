import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { TalosApiError, TalosClient, TalosWsClient, type TalosWsLike, type WsChannel, type WsListener, type WsMessage } from '@talos/sdk';
import { useToast } from './ToastContext';

interface TalosContextValue {
  client: TalosClient;
  wsClient: TalosWsLike | null;
  baseUrl: string;
  token: string | null;
  deviceId: string | null;
  isDesktop: boolean;
  mode: 'local' | 'remote';
  isAuthenticated: boolean;
  connect: (baseUrl: string, token: string, deviceId?: string) => void;
  useLocal: () => void;
  disconnect: () => void;
}

function createLocalWsAdapter(): TalosWsLike | null {
  const bridge = typeof window !== 'undefined' ? window.talosDesktop : undefined;
  if (!bridge?.wsConnect || !bridge.wsSend || !bridge.onWsMessage) return null;

  const listeners = new Set<WsListener>();
  const subCounts = new Map<string, Map<WsChannel, number>>();
  let connected = false;
  let offBridge: (() => void) | null = null;

  const flush = () => {
    for (const [serverId, chMap] of subCounts.entries()) {
      const channels = [...chMap.keys()];
      if (channels.length > 0) {
        bridge.wsSend({ op: 'subscribe', serverId, channels });
      }
    }
  };

  return {
    onMessage(listener: WsListener): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    connect(): void {
      if (connected) return;
      connected = true;
      offBridge = bridge.onWsMessage((raw: string) => {
        let msg: WsMessage;
        try {
          msg = JSON.parse(raw) as WsMessage;
        } catch {
          return;
        }
        if (msg.type === 'auth.ok') {
          flush();
        }
        for (const listener of listeners) listener(msg);
      });
      bridge.wsConnect();
    },
    subscribe(serverId: string, channels: WsChannel[]): void {
      let chMap = subCounts.get(serverId);
      if (!chMap) {
        chMap = new Map();
        subCounts.set(serverId, chMap);
      }
      const newlyAdded: WsChannel[] = [];
      for (const ch of channels) {
        const prev = chMap.get(ch) ?? 0;
        chMap.set(ch, prev + 1);
        if (prev === 0) newlyAdded.push(ch);
      }
      if (newlyAdded.length > 0 && connected) {
        bridge.wsSend({ op: 'subscribe', serverId, channels: newlyAdded });
      }
    },
    unsubscribe(serverId: string, channels: WsChannel[]): void {
      const chMap = subCounts.get(serverId);
      if (!chMap) return;
      const toRemove: WsChannel[] = [];
      for (const ch of channels) {
        const prev = chMap.get(ch) ?? 0;
        if (prev <= 1) {
          chMap.delete(ch);
          if (prev === 1) toRemove.push(ch);
        } else {
          chMap.set(ch, prev - 1);
        }
      }
      if (chMap.size === 0) subCounts.delete(serverId);
      if (toRemove.length > 0 && connected) {
        bridge.wsSend({ op: 'unsubscribe', serverId, channels: toRemove });
      }
    },
    sendCommand(serverId: string, command: string): void {
      if (connected) {
        bridge.wsSend({ op: 'console.input', serverId, command });
      }
    },
    disconnect(): void {
      if (!connected) return;
      connected = false;
      offBridge?.();
      offBridge = null;
      bridge.wsDisconnect();
    },
  };
}

const TalosContext = createContext<TalosContextValue | null>(null);

const STORAGE_URL = 'talos.baseUrl';
const STORAGE_TOKEN = 'talos.token';
const STORAGE_DEVICE_ID = 'talos.deviceId';
const STORAGE_MODE = 'talos.mode';

export function TalosProvider({ children }: { children: React.ReactNode }) {
  const { toast } = useToast();
  const toastRef = useRef(toast);
  toastRef.current = toast;

  const isDesktop = typeof window !== 'undefined' && Boolean(window.talosDesktop);
  const [mode, setMode] = useState<'local' | 'remote'>(() => {
    if (!isDesktop) return 'remote';
    return localStorage.getItem(STORAGE_MODE) === 'remote' ? 'remote' : 'local';
  });
  const [baseUrl, setBaseUrl] = useState<string>(
    () =>
      localStorage.getItem(STORAGE_URL) ??
      (typeof window !== 'undefined' && window.location.port !== '5173'
        ? window.location.origin
        : 'http://127.0.0.1:25580'),
  );
  const [token, setToken] = useState<string | null>(() => localStorage.getItem(STORAGE_TOKEN));
  const [deviceId, setDeviceId] = useState<string | null>(() => localStorage.getItem(STORAGE_DEVICE_ID));

  const authClearedRef = useRef(false);

  const handleAuthRevoked = useCallback((message?: string) => {
    if (authClearedRef.current) return;
    authClearedRef.current = true;
    localStorage.removeItem(STORAGE_TOKEN);
    localStorage.removeItem(STORAGE_DEVICE_ID);
    setToken(null);
    setDeviceId(null);
    toastRef.current(message ?? 'Session expired or device revoked — please pair again', 'warn');
  }, []);

  const client = useMemo(() => {
    if (isDesktop && mode === 'local' && window.talosDesktop) {
      return new TalosClient({
        transport: (method, path, body) => window.talosDesktop!.ipcRequest(method, path, body),
      });
    }
    return new TalosClient({
      baseUrl,
      token,
      onUnauthorized: () => handleAuthRevoked('Authentication expired or revoked — please pair again'),
    });
  }, [isDesktop, mode, baseUrl, token, handleAuthRevoked]);

  const wsClient = useMemo<TalosWsLike | null>(() => {
    if (isDesktop && mode === 'local') {
      return createLocalWsAdapter();
    }
    if (!baseUrl || !token) return null;
    return new TalosWsClient({
      baseUrl,
      token,
      onAuthError: (code, msg) => {
        const text =
          code === 'DEVICE_REVOKED' || code === 4003
            ? 'This device was revoked — please pair again'
            : msg || 'WebSocket authentication failed — please pair again';
        handleAuthRevoked(text);
      },
    });
  }, [isDesktop, mode, baseUrl, token, handleAuthRevoked]);

  const connect = (nextUrl: string, nextToken: string, nextDeviceId?: string) => {
    authClearedRef.current = false;
    const clean = nextUrl.replace(/\/$/, '');
    localStorage.setItem(STORAGE_MODE, 'remote');
    localStorage.setItem(STORAGE_URL, clean);
    localStorage.setItem(STORAGE_TOKEN, nextToken);
    if (nextDeviceId) {
      localStorage.setItem(STORAGE_DEVICE_ID, nextDeviceId);
      setDeviceId(nextDeviceId);
    }
    setMode('remote');
    setBaseUrl(clean);
    setToken(nextToken);
  };

  const useLocal = () => {
    authClearedRef.current = false;
    localStorage.setItem(STORAGE_MODE, 'local');
    setMode('local');
  };

  const disconnect = () => {
    localStorage.removeItem(STORAGE_TOKEN);
    localStorage.removeItem(STORAGE_DEVICE_ID);
    setToken(null);
    setDeviceId(null);
    wsClient?.disconnect();
  };

  const isAuthenticated = (isDesktop && mode === 'local') || Boolean(token);

  // Disconnect WS when unmounted or replaced.
  useEffect(() => {
    return () => {
      wsClient?.disconnect();
    };
  }, [wsClient]);

  // Validate stored remote token against core; clear it and bounce to /pair on 401.
  useEffect(() => {
    if ((isDesktop && mode === 'local') || !token) return;
    authClearedRef.current = false;
    let cancelled = false;
    client.listServers().catch((err) => {
      if (cancelled) return;
      if (err instanceof TalosApiError && err.status === 401) {
        handleAuthRevoked('Session expired or device revoked — please pair again');
      }
    });
    return () => {
      cancelled = true;
    };
  }, [isDesktop, mode, token, client, handleAuthRevoked]);

  return (
    <TalosContext.Provider value={{ client, wsClient, baseUrl, token, deviceId, isDesktop, mode, isAuthenticated, connect, useLocal, disconnect }}>
      {children}
    </TalosContext.Provider>
  );
}

export function useTalos(): TalosContextValue {
  const ctx = useContext(TalosContext);
  if (!ctx) throw new Error('useTalos must be used within TalosProvider');
  return ctx;
}
