import React, { useEffect, useState } from 'react';
import type { ActivityEvent, PlayerEventPayload, PlayerLists, ServerStatePayload } from '@talos/sdk';
import { useTalos } from '../context/TalosContext';
import { useToast } from '../context/ToastContext';
import { PromptDialog } from './DialogModal';
import { PlayerAvatar, formatSessionDuration } from './PlayerAvatar';

type ListTab = 'online' | 'whitelist' | 'ops' | 'banned-players' | 'banned-ips';

export function PlayersPanel({ serverId }: { serverId: string }) {
  const { client, wsClient } = useTalos();
  const { toast } = useToast();
  const [lists, setLists] = useState<PlayerLists>({});
  const [activeTab, setActiveTab] = useState<ListTab>('online');
  const [inputValue, setInputValue] = useState('');
  const [reason, setReason] = useState('');
  const [opLevel, setOpLevel] = useState(4);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [kickTarget, setKickTarget] = useState<string | null>(null);
  const [activity, setActivity] = useState<ActivityEvent[]>([]);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 15_000);
    return () => window.clearInterval(timer);
  }, []);

  const load = async () => {
    try {
      const [data, act] = await Promise.all([
        client.getPlayers(serverId),
        client.getActivity(serverId).catch(() => ({ events: [] as ActivityEvent[] })),
      ]);
      setLists(data ?? {});
      setActivity(act?.events ?? []);
    } catch (err) {
      toast(`Failed to load players: ${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setLoading(true);
    setLists({});
    setActivity([]);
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
      } else if (msg.type === 'activity.event') {
        const event = msg.payload as ActivityEvent | undefined;
        if (!event?.id) return;
        setActivity((prev) => (prev.some((e) => e.id === event.id) ? prev : [...prev.slice(-199), event]));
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
    if (!trimmed || submitting) return;
    setSubmitting(true);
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
    } finally {
      setSubmitting(false);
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

  const confirmKick = async (kickReason: string) => {
    if (!kickTarget) return;
    const name = kickTarget;
    try {
      await client.kickPlayer(serverId, name, kickReason || undefined);
      setKickTarget(null);
      toast(`Kicked ${name}`, 'success');
      await load();
    } catch (err) {
      toast(`Kick failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  };

  const joinEventByPlayer = new Map<string, ActivityEvent>();
  for (const ev of activity) {
    if (ev.kind === 'join' && ev.player) {
      joinEventByPlayer.set(ev.player, ev);
    }
  }

  const tabs: Array<{ id: ListTab; label: string; count: number }> = [
    { id: 'online', label: 'Online', count: lists.online?.length ?? 0 },
    { id: 'whitelist', label: 'Whitelist', count: lists.whitelist?.length ?? 0 },
    { id: 'ops', label: 'Operators', count: lists.ops?.length ?? 0 },
    { id: 'banned-players', label: 'Banned Players', count: lists.bannedPlayers?.length ?? 0 },
    { id: 'banned-ips', label: 'Banned IPs', count: lists.bannedIps?.length ?? 0 },
  ];

  return (
    <div>
      <div className="toolbar-row">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            className={`btn btn-sm ${activeTab === t.id ? 'btn-primary' : ''}`}
            onClick={() => setActiveTab(t.id)}
          >
            <span>{t.label}</span>
            <span className="mono tabular" style={{ opacity: 0.75 }}>{t.count}</span>
          </button>
        ))}
        <button type="button" className="btn btn-sm" style={{ marginLeft: 'auto' }} onClick={() => void load()}>
          Refresh
        </button>
      </div>

      {activeTab !== 'online' && (
        <form onSubmit={handleAdd} style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginBottom: 16 }}>
          <input
            className="input"
            style={{ flex: 1, minWidth: 180 }}
            value={inputValue}
            onChange={(e) => setInputValue(e.target.value)}
            placeholder={activeTab === 'banned-ips' ? 'IP address (e.g. 192.168.1.50)' : 'Player username'}
            required
            disabled={submitting}
          />
          {activeTab === 'ops' && (
            <input
              className="input tabular"
              type="number"
              min={1}
              max={4}
              style={{ width: 84 }}
              value={opLevel}
              onChange={(e) => setOpLevel(Number(e.target.value))}
              title="Operator permission level (1-4)"
              disabled={submitting}
            />
          )}
          {(activeTab === 'banned-players' || activeTab === 'banned-ips') && (
            <input
              className="input"
              style={{ flex: 1, minWidth: 160 }}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Reason (optional)"
              disabled={submitting}
            />
          )}
          <button className="btn btn-primary" type="submit" disabled={submitting}>
            {submitting ? 'Saving…' : activeTab === 'banned-players' || activeTab === 'banned-ips' ? 'Ban' : '+ Add'}
          </button>
        </form>
      )}

      {loading ? (
        <div className="empty-state">Loading player lists…</div>
      ) : activeTab === 'online' ? (
        (lists.online?.length ?? 0) === 0 ? (
          <div className="empty-state">No players currently online.</div>
        ) : (
          <table className="table">
            <thead><tr><th>Player</th><th>Session</th><th style={{ textAlign: 'right' }}>Actions</th></tr></thead>
            <tbody>
              {lists.online!.map((name) => {
                const joinEv = joinEventByPlayer.get(name);
                const dur = joinEv ? formatSessionDuration(joinEv.ts, nowMs) : '';
                return (
                  <tr key={name}>
                    <td>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                        <PlayerAvatar name={name} size={24} />
                        <span className="mono">{name}</span>
                      </div>
                    </td>
                    <td className="mono tabular" style={{ color: 'var(--text-muted)', fontSize: 12 }}>
                      {joinEv ? `joined ${joinEv.time.slice(0, 5)}${dur ? ` · ${dur}` : ''}` : 'online'}
                    </td>
                    <td style={{ textAlign: 'right' }}>
                      <button type="button" className="btn btn-danger btn-sm" onClick={() => setKickTarget(name)}>Kick</button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )
      ) : activeTab === 'whitelist' ? (
        (lists.whitelist?.length ?? 0) === 0 ? (
          <div className="empty-state">Whitelist is empty.</div>
        ) : (
          <table className="table">
            <thead><tr><th>Player</th><th>UUID</th><th style={{ textAlign: 'right' }}>Actions</th></tr></thead>
            <tbody>
              {lists.whitelist!.map((p) => (
                <tr key={p.name}>
                  <td>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                      <PlayerAvatar name={p.name} size={24} />
                      <span className="mono">{p.name}</span>
                    </div>
                  </td>
                  <td className="mono" style={{ color: 'var(--text-muted)', fontSize: 11 }}>{p.uuid ?? '—'}</td>
                  <td style={{ textAlign: 'right' }}>
                    <button type="button" className="btn btn-danger btn-sm" onClick={() => void handleRemove('whitelist', p.name)}>Remove</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )
      ) : activeTab === 'ops' ? (
        (lists.ops?.length ?? 0) === 0 ? (
          <div className="empty-state">No operators configured.</div>
        ) : (
          <table className="table">
            <thead><tr><th>Player</th><th>Level</th><th style={{ textAlign: 'right' }}>Actions</th></tr></thead>
            <tbody>
              {lists.ops!.map((p) => (
                <tr key={p.name}>
                  <td>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                      <PlayerAvatar name={p.name} size={24} />
                      <span className="mono">{p.name}</span>
                    </div>
                  </td>
                  <td className="mono tabular">{p.level ?? 4}</td>
                  <td style={{ textAlign: 'right' }}>
                    <button type="button" className="btn btn-danger btn-sm" onClick={() => void handleRemove('ops', p.name)}>Deop</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )
      ) : activeTab === 'banned-players' ? (
        (lists.bannedPlayers?.length ?? 0) === 0 ? (
          <div className="empty-state">No banned players.</div>
        ) : (
          <table className="table">
            <thead><tr><th>Player</th><th>Reason</th><th style={{ textAlign: 'right' }}>Actions</th></tr></thead>
            <tbody>
              {lists.bannedPlayers!.map((p) => (
                <tr key={p.name}>
                  <td>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                      <PlayerAvatar name={p.name} size={24} />
                      <span className="mono">{p.name}</span>
                    </div>
                  </td>
                  <td style={{ color: 'var(--text-muted)' }}>{p.reason ?? '—'}</td>
                  <td style={{ textAlign: 'right' }}>
                    <button type="button" className="btn btn-sm" onClick={() => void handleRemove('banned-players', p.name)}>Unban</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )
      ) : (lists.bannedIps?.length ?? 0) === 0 ? (
        <div className="empty-state">No banned IPs.</div>
      ) : (
        <table className="table">
          <thead><tr><th>IP Address</th><th>Reason</th><th style={{ textAlign: 'right' }}>Actions</th></tr></thead>
          <tbody>
            {lists.bannedIps!.map((p) => (
              <tr key={p.ip}>
                <td className="mono tabular">{p.ip}</td>
                <td style={{ color: 'var(--text-muted)' }}>{p.reason ?? '—'}</td>
                <td style={{ textAlign: 'right' }}>
                  <button type="button" className="btn btn-sm" onClick={() => void handleRemove('banned-ips', p.ip)}>Unban</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <PromptDialog
        open={Boolean(kickTarget)}
        title={`Kick ${kickTarget ?? ''}?`}
        message="Optional kick reason shown to the player:"
        placeholder="Reason (optional)"
        confirmLabel="Kick Player"
        danger
        onConfirm={confirmKick}
        onCancel={() => setKickTarget(null)}
      />
    </div>
  );
}
