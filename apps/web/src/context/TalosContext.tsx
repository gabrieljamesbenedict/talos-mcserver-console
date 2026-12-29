import React, { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { TalosApiError, TalosClient, TalosWsClient } from '@talos/sdk';

interface TalosContextValue {
  client: TalosClient;
  wsClient: TalosWsClient | null;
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

const TalosContext = createContext<TalosContextValue | null>(null);

const STORAGE_URL = 'talos.baseUrl';
const STORAGE_TOKEN = 'talos.token';
const STORAGE_DEVICE_ID = 'talos.deviceId';
const STORAGE_MODE = 'talos.mode';

export function TalosProvider({ children }: { children: React.ReactNode }) {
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

  const client = useMemo(() => {
    if (isDesktop && mode === 'local' && window.talosDesktop) {
      return new TalosClient({
        transport: (method, path, body) => window.talosDesktop!.ipcRequest(method, path, body),
      });
    }
    return new TalosClient({ baseUrl, token });
  }, [isDesktop, mode, baseUrl, token]);

  const wsClient = useMemo(() => {
    if ((isDesktop && mode === 'local') || !baseUrl || !token) return null;
    return new TalosWsClient({ baseUrl, token });
  }, [isDesktop, mode, baseUrl, token]);

  const connect = (nextUrl: string, nextToken: string, nextDeviceId?: string) => {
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

  // Validate stored remote token against core; clear it and bounce to /pair on 401/403.
  useEffect(() => {
    if ((isDesktop && mode === 'local') || !token) return;
    let cancelled = false;
    client.listServers().catch((err) => {
      if (cancelled) return;
      if (err instanceof TalosApiError && (err.status === 401 || err.status === 403)) {
        localStorage.removeItem(STORAGE_TOKEN);
        localStorage.removeItem(STORAGE_DEVICE_ID);
        setToken(null);
        setDeviceId(null);
        wsClient?.disconnect();
      }
    });
    return () => {
      cancelled = true;
    };
  }, [isDesktop, mode, token, client, wsClient]);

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
