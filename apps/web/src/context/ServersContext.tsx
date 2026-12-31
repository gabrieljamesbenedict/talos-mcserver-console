import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { CrashDetectedPayload, ServerStatePayload, ServerSummary } from '@talos/sdk';
import { useTalos } from './TalosContext';
import { useToast } from './ToastContext';

interface ServersContextValue {
  servers: ServerSummary[];
  loading: boolean;
  error: string | null;
  refreshServers: () => Promise<void>;
  updateServerState: (serverId: string, state: ServerSummary['state']) => void;
}

const ServersContext = createContext<ServersContextValue | null>(null);

export function ServersProvider({ children }: { children: React.ReactNode }) {
  const { client, wsClient, isAuthenticated } = useTalos();
  const { toast } = useToast();
  const [servers, setServers] = useState<ServerSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const serversRef = useRef<ServerSummary[]>([]);
  serversRef.current = servers;
  const subscribedIdsRef = useRef<Set<string>>(new Set());

  const refreshServers = useCallback(async () => {
    if (!isAuthenticated) {
      setServers([]);
      setError(null);
      return;
    }
    setLoading(true);
    try {
      const res = await client.listServers();
      setServers(res.servers ?? []);
      setError(null);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
    } finally {
      setLoading(false);
    }
  }, [client, isAuthenticated]);

  const updateServerState = useCallback((serverId: string, state: ServerSummary['state']) => {
    setServers((prev) => prev.map((s) => (s.id === serverId ? { ...s, state } : s)));
  }, []);

  // Load servers on auth/client change.
  useEffect(() => {
    if (!isAuthenticated) {
      setServers([]);
      setError(null);
      return;
    }
    void refreshServers();
  }, [isAuthenticated, refreshServers]);

  // Listen for live state transitions & crash alerts across all servers.
  useEffect(() => {
    if (!isAuthenticated || !wsClient) return;
    wsClient.connect();
    const off = wsClient.onMessage((msg) => {
      if (msg.type === 'server.state' && msg.serverId) {
        const payload = msg.payload as ServerStatePayload | undefined;
        if (payload?.state) {
          setServers((prev) =>
            prev.map((s) => (s.id === msg.serverId ? { ...s, state: payload.state } : s)),
          );
        }
      } else if (msg.type === 'crash.detected' && msg.serverId) {
        const payload = msg.payload as CrashDetectedPayload | undefined;
        const serverName = serversRef.current.find((s) => s.id === msg.serverId)?.name ?? msg.serverId;
        const detail = payload?.diagnosis?.title || payload?.diagnosis?.message || `exit code ${payload?.exitCode ?? 'unknown'}`;
        const suffix = payload?.autoRestarting ? ` (auto-restart attempt ${payload.attempt})` : '';
        toast(`${serverName} crashed: ${detail}${suffix}`, 'error');
      }
    });
    return () => {
      off();
      for (const id of subscribedIdsRef.current) {
        wsClient.unsubscribe(id, ['state', 'alerts']);
      }
      subscribedIdsRef.current.clear();
    };
  }, [isAuthenticated, wsClient, toast]);

  // Keep subscriptions in sync with the current set of server IDs.
  const serverIdsKey = servers.map((s) => s.id).sort().join(',');
  useEffect(() => {
    if (!isAuthenticated || !wsClient) return;
    const desired = new Set(serverIdsKey ? serverIdsKey.split(',') : []);
    const current = subscribedIdsRef.current;

    for (const id of desired) {
      if (!current.has(id)) {
        wsClient.subscribe(id, ['state', 'alerts']);
        current.add(id);
      }
    }
    for (const id of [...current]) {
      if (!desired.has(id)) {
        wsClient.unsubscribe(id, ['state', 'alerts']);
        current.delete(id);
      }
    }
  }, [isAuthenticated, wsClient, serverIdsKey]);

  return (
    <ServersContext.Provider value={{ servers, loading, error, refreshServers, updateServerState }}>
      {children}
    </ServersContext.Provider>
  );
}

export function useServers(): ServersContextValue {
  const ctx = useContext(ServersContext);
  if (!ctx) throw new Error('useServers must be used within ServersProvider');
  return ctx;
}
