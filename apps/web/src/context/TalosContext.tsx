import React, { createContext, useContext, useMemo, useState } from 'react';
import { TalosClient, TalosWsClient } from '@talos/sdk';

interface TalosContextValue {
  client: TalosClient;
  wsClient: TalosWsClient | null;
  baseUrl: string;
  token: string | null;
  isDesktop: boolean;
  isAuthenticated: boolean;
  connect: (baseUrl: string, token: string) => void;
  disconnect: () => void;
}

const TalosContext = createContext<TalosContextValue | null>(null);

const STORAGE_URL = 'talos.baseUrl';
const STORAGE_TOKEN = 'talos.token';

export function TalosProvider({ children }: { children: React.ReactNode }) {
  const isDesktop = typeof window !== 'undefined' && Boolean(window.talosDesktop);
  const [baseUrl, setBaseUrl] = useState<string>(
    () => localStorage.getItem(STORAGE_URL) ?? (typeof window !== 'undefined' ? window.location.origin : ''),
  );
  const [token, setToken] = useState<string | null>(() => localStorage.getItem(STORAGE_TOKEN));

  const client = useMemo(() => {
    if (isDesktop && window.talosDesktop) {
      return new TalosClient({
        transport: (method, path, body) => window.talosDesktop!.ipcRequest(method, path, body),
      });
    }
    return new TalosClient({ baseUrl, token });
  }, [isDesktop, baseUrl, token]);

  const wsClient = useMemo(() => {
    if (isDesktop || !baseUrl || !token) return null;
    return new TalosWsClient({ baseUrl, token });
  }, [isDesktop, baseUrl, token]);

  const connect = (nextUrl: string, nextToken: string) => {
    const clean = nextUrl.replace(/\/$/, '');
    localStorage.setItem(STORAGE_URL, clean);
    localStorage.setItem(STORAGE_TOKEN, nextToken);
    setBaseUrl(clean);
    setToken(nextToken);
  };

  const disconnect = () => {
    localStorage.removeItem(STORAGE_TOKEN);
    setToken(null);
    wsClient?.disconnect();
  };

  const isAuthenticated = isDesktop || Boolean(token);

  return (
    <TalosContext.Provider value={{ client, wsClient, baseUrl, token, isDesktop, isAuthenticated, connect, disconnect }}>
      {children}
    </TalosContext.Provider>
  );
}

export function useTalos(): TalosContextValue {
  const ctx = useContext(TalosContext);
  if (!ctx) throw new Error('useTalos must be used within TalosProvider');
  return ctx;
}
