import React, { useEffect, useState } from 'react';
import type { PlayerEventPayload, PlayerLists, ServerStatePayload } from '@talos/sdk';
import { useTalos } from '../context/TalosContext';
import { useToast } from '../context/ToastContext';

type ListTab = 'online' | 'whitelist' | 'ops' | 'banned-players' | 'banned-ips';

export function PlayersPanel({ serverId }: { serverId: string }) {
  const { client, wsClient } = useTalos();
  const { toast } = useToast();
  const [lists, setLists] = useState<PlayerLists>({});
  const [activeTab, setActiveTab] = useState<ListTab>('whitelist');
  const [inputValue, setInputValue] = useState('');
  const [reason, setReason] = useState('');
  const [opLevel, setOpLevel] = useState(4);
  const [loading, setLoading] = useState(true);

  const load = async () => {
    try {
      const data = await client.getPlayers(serverId);
      setLists(data ?? {});
    } catch (err) {
      toast(`Failed to load players: ${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setLoading(true);
    setLists({});
    void load();
  }, [serverId, client]);

  useEffect(() => {
    if (!serverId || !wsClient) return;
    wsClient.connect();
    wsClient.subscribe(serverId, ['players', 'state']);
    const off = wsClient.onMessage((msg) => {
      if (msg.serverId !== serverId) return;
      if (msg.type === 'player.event') {
        const payload = msg.payload as PlayerEventPayload | undefined;
        if (!payload?.player) return;
        setLists((prev) => {
          const online = new Set(prev.online ?? []);
          if (payload.action === 'join') online.add(payload.player);
          else if (payload.action === 'leave') online.delete(payload.player);
          return { ...prev, online: [...online] };
        });
      } else if (msg.type === 'server.state') {
        const payload = msg.payload as ServerStatePayload | undefined;
        if (payload?.state === 'stopped' || payload?.state === 'crashed') {
          setLists((prev) => ({ ...prev, online: [] }));
        }
      }
    });
    return () => {
      off();
      wsClient.unsubscribe(serverId, ['players', 'state']);
    };
  }, [serverId, wsClient]);

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = inputValue.trim();
    if (!trimmed) return;
    try {
      if (activeTab === 'whitelist') {
        await client.addPlayer(serverId, 'whitelist', { name: trimmed });
        toast(`Added ${trimmed} to whitelist`, 'success');
      } else if (activeTab === 'ops') {
        await client.addPlayer(serverId, 'ops', { name: trimmed, level: opLevel });
        toast(`Added ${trimmed} as operator (level ${opLevel})`, 'success');
      } else if (activeTab === 'banned-players') {
        await client.addPlayer(serverId, 'banned-players', { name: trimmed, reason: reason.trim() || undefined });
        toast(`Banned player ${trimmed}`, 'success');
      } else if (activeTab === 'banned-ips') {
        await client.addPlayer(serverId, 'banned-ips', { ip: trimmed, reason: reason.trim() || undefined });
        toast(`Banned IP ${trimmed}`, 'success');
      }
      setInputValue('');
      setReason('');
      await load();
    } catch (err) {
      toast(`Action failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  };

  const handleRemove = async (list: 'whitelist' | 'ops' | 'banned-players' | 'banned-ips', name: string) => {
    try {
      await client.removePlayer(serverId, list, name);
      toast(`Removed ${name} from ${list}`, 'success');
      await load();
    } catch (err) {
      toast(`Remove failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  };

  const handleKick = async (name: string) => {
    const kickReason = window.prompt(`Kick "${name}"? Optional reason:`, '') ?? undefined;
    if (kickReason === null) return;
    try {
      await client.kickPlayer(serverId, name, kickReason || undefined);
      toast(`Kicked ${name}`, 'success');
      await load();
    } catch (err) {
      toast(`Kick failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  };

  const tabs: Array<{ id: ListTab; label: string; count: number }> = [
    { id: 'online', label: 'Online', count: lists.online?.length ?? 0 },
    { id: 'whitelist', label: 'Whitelist', count: lists.whitelist?.length ?? 0 },
    { id: 'ops', label: 'Operators', count: lists.ops?.length ?? 0 },
    { id: 'banned-players', label: 'Banned Players', count: lists.bannedPlayers?.length ?? 0 },
    { id: 'banned-ips', label: 'Banned IPs', count: lists.bannedIps?.length ?? 0 },
  ];

  return (
    <div style={{ display: 'grid', gap: 12 }}>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
        {tabs.map((t) => (
          <button
            key={t.id}
            className={`btn ${activeTab === t.id ? 'btn-primary' : ''}`}
            onClick={() => setActiveTab(t.id)}
          >
            {t.label} ({t.count})
          </button>
        ))}
        <button className="btn" style={{ marginLeft: 'auto' }} onClick={() => void load()}>
          Refresh
        </button>
      </div>

      {activeTab !== 'online' && (
        <form className="card" onSubmit={handleAdd} style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <input
            className="input"
            style={{ flex: 1, minWidth: 180 }}
            value={inputValue}
            onChange={(e) => setInputValue(e.target.value)}
            placeholder={activeTab === 'banned-ips' ? 'IP address (e.g. 192.168.1.50)' : 'Player username'}
            required
          />
          {activeTab === 'ops' && (
            <input
              className="input"
              type="number"
              min={1}
              max={4}
              style={{ width: 90 }}
              value={opLevel}
              onChange={(e) => setOpLevel(Number(e.target.value))}
              title="Operator permission level (1-4)"
            />
          )}
          {(activeTab === 'banned-players' || activeTab === 'banned-ips') && (
            <input
              className="input"
              style={{ flex: 1, minWidth: 160 }}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Reason (optional)"
            />
          )}
          <button className="btn btn-primary" type="submit">
            {activeTab === 'banned-players' || activeTab === 'banned-ips' ? 'Ban' : '+ Add'}
          </button>
        </form>
      )}

      <div className="card">
        {loading ? (
          <div style={{ color: 'var(--text-muted)' }}>Loading player lists…</div>
        ) : activeTab === 'online' ? (
          (lists.online?.length ?? 0) === 0 ? (
            <div style={{ color: 'var(--text-muted)' }}>No players currently online.</div>
          ) : (
            <table className="table">
              <thead><tr><th>Player</th><th>Actions</th></tr></thead>
              <tbody>
                {lists.online!.map((name) => (
                  <tr key={name}>
                    <td>{name}</td>
                    <td>
                      <button className="btn btn-danger" onClick={() => void handleKick(name)}>Kick</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )
        ) : activeTab === 'whitelist' ? (
          (lists.whitelist?.length ?? 0) === 0 ? (
            <div style={{ color: 'var(--text-muted)' }}>Whitelist is empty.</div>
          ) : (
            <table className="table">
              <thead><tr><th>Player</th><th>UUID</th><th>Actions</th></tr></thead>
              <tbody>
                {lists.whitelist!.map((p) => (
                  <tr key={p.name}>
                    <td>{p.name}</td>
                    <td style={{ color: 'var(--text-muted)' }}>{p.uuid ?? '—'}</td>
                    <td>
                      <button className="btn btn-danger" onClick={() => void handleRemove('whitelist', p.name)}>Remove</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )
        ) : activeTab === 'ops' ? (
          (lists.ops?.length ?? 0) === 0 ? (
            <div style={{ color: 'var(--text-muted)' }}>No operators configured.</div>
          ) : (
            <table className="table">
              <thead><tr><th>Player</th><th>Level</th><th>Actions</th></tr></thead>
              <tbody>
                {lists.ops!.map((p) => (
                  <tr key={p.name}>
                    <td>{p.name}</td>
                    <td>{p.level ?? 4}</td>
                    <td>
                      <button className="btn btn-danger" onClick={() => void handleRemove('ops', p.name)}>Deop</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )
        ) : activeTab === 'banned-players' ? (
          (lists.bannedPlayers?.length ?? 0) === 0 ? (
            <div style={{ color: 'var(--text-muted)' }}>No banned players.</div>
          ) : (
            <table className="table">
              <thead><tr><th>Player</th><th>Reason</th><th>Actions</th></tr></thead>
              <tbody>
                {lists.bannedPlayers!.map((p) => (
                  <tr key={p.name}>
                    <td>{p.name}</td>
                    <td style={{ color: 'var(--text-muted)' }}>{p.reason ?? '—'}</td>
                    <td>
                      <button className="btn" onClick={() => void handleRemove('banned-players', p.name)}>Unban</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )
        ) : (lists.bannedIps?.length ?? 0) === 0 ? (
          <div style={{ color: 'var(--text-muted)' }}>No banned IPs.</div>
        ) : (
          <table className="table">
            <thead><tr><th>IP</th><th>Reason</th><th>Actions</th></tr></thead>
            <tbody>
              {lists.bannedIps!.map((p) => (
                <tr key={p.ip}>
                  <td>{p.ip}</td>
                  <td style={{ color: 'var(--text-muted)' }}>{p.reason ?? '—'}</td>
                  <td>
                    <button className="btn" onClick={() => void handleRemove('banned-ips', p.ip)}>Unban</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
