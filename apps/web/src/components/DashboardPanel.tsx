import React, { useEffect, useState } from 'react';
import type {
  ActivityEvent,
  PlayerEventPayload,
  ServerDetail,
  TelemetryPayload,
} from '@talos/sdk';
import { useTalos } from '../context/TalosContext';
import { useToast } from '../context/ToastContext';
import { PlayerAvatar, formatSessionDuration } from './PlayerAvatar';

export interface DashboardPanelProps {
  server: ServerDetail;
  telemetry: TelemetryPayload | null;
  recentLogs: string[];
  onOpenConsole: () => void;
  onOpenResources?: () => void;
}

type SideTab = 'players' | 'activity';

const MAX_SAMPLES = 60;
const MAX_ACTIVITY = 200;

function formatUptime(sec: number | null | undefined): string {
  if (sec == null || sec < 0) return '—';
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  if (h > 0) return `${h}h ${m}m ${s}s`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

function Sparkline({
  samples,
  maxValue,
  stroke = 'var(--accent)',
  fill = 'rgba(200, 138, 75, 0.12)',
}: {
  samples: number[];
  maxValue: number;
  stroke?: string;
  fill?: string;
}) {
  const width = 120;
  const height = 22;
  const padY = 2;
  const baselineY = height - padY;

  if (samples.length < 2) {
    return (
      <svg
        className="sparkline"
        viewBox={`0 0 ${width} ${height}`}
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        <line
          x1={0}
          y1={baselineY}
          x2={width}
          y2={baselineY}
          stroke="var(--border-strong)"
          strokeWidth={1}
          vectorEffect="non-scaling-stroke"
        />
      </svg>
    );
  }

  const ceiling = Math.max(maxValue, ...samples, 1);
  const stepX = width / Math.max(samples.length - 1, 1);
  const usableHeight = height - padY * 2;
  const coords = samples.map((val, idx) => {
    const clamped = Math.max(0, val);
    const x = (idx * stepX).toFixed(2);
    const y = (baselineY - (clamped / ceiling) * usableHeight).toFixed(2);
    return { x, y };
  });
  const linePoints = coords.map((p) => `${p.x},${p.y}`).join(' ');
  const areaPoints = `0,${baselineY} ${linePoints} ${width},${baselineY}`;

  return (
    <svg
      className="sparkline"
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <line
        x1={0}
        y1={baselineY}
        x2={width}
        y2={baselineY}
        stroke="var(--border-hairline)"
        strokeWidth={1}
        vectorEffect="non-scaling-stroke"
      />
      <polygon fill={fill} points={areaPoints} />
      <polyline
        fill="none"
        stroke={stroke}
        strokeWidth={1.5}
        strokeLinejoin="round"
        strokeLinecap="round"
        vectorEffect="non-scaling-stroke"
        points={linePoints}
      />
    </svg>
  );
}

function activityGlyph(kind: ActivityEvent['kind']): { char: string; color: string } {
  switch (kind) {
    case 'join':
      return { char: '+', color: 'var(--status-online)' };
    case 'leave':
      return { char: '-', color: 'var(--text-muted)' };
    case 'death':
      return { char: '!', color: 'var(--status-danger)' };
    case 'advancement':
      return { char: '*', color: 'var(--accent-soft)' };
    default:
      return { char: '·', color: 'var(--text-muted)' };
  }
}

export function DashboardPanel({
  server,
  telemetry,
  recentLogs,
  onOpenConsole,
  onOpenResources,
}: DashboardPanelProps) {
  const { client, wsClient, baseUrl } = useTalos();
  const { toast } = useToast();

  const [cpuHistory, setCpuHistory] = useState<number[]>([]);
  const [ramHistory, setRamHistory] = useState<number[]>([]);
  const [quickCmd, setQuickCmd] = useState('');
  const [sendingCmd, setSendingCmd] = useState(false);

  const [sideTab, setSideTab] = useState<SideTab>('players');
  const [onlinePlayers, setOnlinePlayers] = useState<string[]>([]);
  const [activity, setActivity] = useState<ActivityEvent[]>([]);
  const [hoveredPlayer, setHoveredPlayer] = useState<string | null>(null);
  const [playerBusy, setPlayerBusy] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 15_000);
    return () => window.clearInterval(timer);
  }, []);

  // Reset rolling sparklines and side-card state when switching servers.
  useEffect(() => {
    setCpuHistory([]);
    setRamHistory([]);
    setQuickCmd('');
    setOnlinePlayers([]);
    setActivity([]);
    setHoveredPlayer(null);
  }, [server.id]);

  // Append telemetry samples (up to 60 rolling entries).
  useEffect(() => {
    if (!telemetry) return;
    if (telemetry.cpuPercent != null && Number.isFinite(telemetry.cpuPercent)) {
      const value = telemetry.cpuPercent;
      setCpuHistory((prev) => [...prev.slice(-(MAX_SAMPLES - 1)), value]);
    }
    if (telemetry.ramUsedMb != null && Number.isFinite(telemetry.ramUsedMb)) {
      const value = telemetry.ramUsedMb;
      setRamHistory((prev) => [...prev.slice(-(MAX_SAMPLES - 1)), value]);
    }
  }, [telemetry]);

  // Clear online players when server stops or crashes.
  useEffect(() => {
    if (server.state === 'stopped' || server.state === 'crashed') {
      setOnlinePlayers([]);
    }
  }, [server.state]);

  // Hydrate players and world activity, and subscribe to live WS updates.
  useEffect(() => {
    let cancelled = false;

    void client
      .getPlayers(server.id)
      .then((res) => {
        if (!cancelled) setOnlinePlayers(res?.online ?? []);
      })
      .catch(() => {
        // Non-fatal in dashboard side card.
      });

    void client
      .getActivity(server.id)
      .then((res) => {
        if (!cancelled) setActivity(res?.events ?? []);
      })
      .catch(() => {
        // Non-fatal in dashboard side card.
      });

    if (!wsClient) {
      return () => {
        cancelled = true;
      };
    }

    wsClient.connect();
    wsClient.subscribe(server.id, ['players']);
    const off = wsClient.onMessage((msg) => {
      if (msg.serverId !== server.id) return;
      if (msg.type === 'player.event') {
        const payload = msg.payload as PlayerEventPayload | undefined;
        if (!payload?.player) return;
        setOnlinePlayers((prev) => {
          const next = new Set(prev);
          if (payload.action === 'join') next.add(payload.player);
          else if (payload.action === 'leave') next.delete(payload.player);
          return [...next];
        });
      } else if (msg.type === 'activity.event') {
        const event = msg.payload as ActivityEvent | undefined;
        if (!event?.id) return;
        setActivity((prev) => {
          if (prev.some((e) => e.id === event.id)) return prev;
          return [...prev.slice(-(MAX_ACTIVITY - 1)), event];
        });
      }
    });

    return () => {
      cancelled = true;
      off();
      wsClient.unsubscribe(server.id, ['players']);
    };
  }, [server.id, client, wsClient]);

  const ramMax = telemetry?.ramMaxMb ?? server.ramMaxMb ?? 0;
  const playersMax = telemetry?.playersMax ?? server.playersMax ?? 20;
  const isRunning = server.state === 'running';
  const isManaged = /[\\/](?:Talos-Console|\.talos-console)[\\/]servers[\\/]/i.test(
    server.directory,
  );

  const hostDisplay = (() => {
    try {
      const u = new URL(baseUrl);
      return `${u.hostname}:${server.port}`;
    } catch {
      return `127.0.0.1:${server.port}`;
    }
  })();

  const copyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast(`Copied ${label}`, 'info');
    } catch {
      toast(`Could not copy ${label}`, 'error');
    }
  };

  const handleQuickCommand = async (e: React.FormEvent) => {
    e.preventDefault();
    const cmd = quickCmd.trim();
    if (!cmd || !isRunning || sendingCmd) return;
    setSendingCmd(true);
    try {
      await client.sendCommand(server.id, cmd);
      setQuickCmd('');
    } catch (err) {
      toast(`Command failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setSendingCmd(false);
    }
  };

  const handleKick = async (name: string) => {
    setPlayerBusy(`kick:${name}`);
    try {
      await client.kickPlayer(server.id, name);
      toast(`Kicked ${name}`, 'success');
      setOnlinePlayers((prev) => prev.filter((p) => p !== name));
    } catch (err) {
      toast(`Kick failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setPlayerBusy(null);
    }
  };

  const joinEventByPlayer = new Map<string, ActivityEvent>();
  for (const ev of activity) {
    if (ev.kind === 'join' && ev.player) {
      joinEventByPlayer.set(ev.player, ev);
    }
  }

  const visibleLogs = recentLogs.slice(-40);

  return (
    <div className="dashboard-grid">
      <div className="dashboard-col">
        <div style={{ flexShrink: 0 }}>
          {onOpenResources && (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                marginBottom: 6,
              }}
            >
              <span className="section-heading" style={{ margin: 0 }}>
                Resources
              </span>
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={onOpenResources}
              >
                Open Resources
              </button>
            </div>
          )}
          <div className="metric-strip metric-strip-4">
          <div className="metric-cell">
            <div className="metric-label">CPU</div>
            <div className="metric-value">
              {telemetry?.cpuPercent != null ? `${telemetry.cpuPercent.toFixed(1)}%` : '—'}
            </div>
            <Sparkline
              samples={cpuHistory}
              maxValue={100}
              stroke="var(--accent)"
              fill="rgba(200, 138, 75, 0.14)"
            />
          </div>
          <div className="metric-cell">
            <div className="metric-label">Memory</div>
            <div className="metric-value">
              {telemetry?.ramUsedMb != null ? `${Math.round(telemetry.ramUsedMb)} MB` : '—'}
              {ramMax > 0 && <span className="metric-value-denom"> / {ramMax} MB</span>}
            </div>
            <Sparkline
              samples={ramHistory}
              maxValue={ramMax > 0 && (telemetry?.ramUsedMb ?? 0) > ramMax * 0.1 ? ramMax : Math.max(...ramHistory, 1) * 1.25}
              stroke="var(--accent-soft)"
              fill="rgba(229, 194, 135, 0.12)"
            />
          </div>
          <div className="metric-cell">
            <div className="metric-label">Uptime</div>
            <div className="metric-value">{formatUptime(telemetry?.uptimeSec)}</div>
            <div className="metric-sub">{isRunning ? 'since start' : server.state}</div>
          </div>
          <div className="metric-cell">
            <div className="metric-label">Disk</div>
            <div className="metric-value">
              {telemetry?.diskMb != null ? `${telemetry.diskMb.toFixed(1)} MB` : '—'}
            </div>
            <div className="metric-sub">{isManaged ? 'managed dir' : 'imported dir'}</div>
          </div>
        </div>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0, minHeight: 0 }}>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              marginBottom: 8,
              flexShrink: 0,
            }}
          >
            <h2 className="section-heading" style={{ margin: 0 }}>
              Recent Output
            </h2>
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              onClick={onOpenConsole}
            >
              Open Console
            </button>
          </div>
          <div
            className="console-box"
            style={{
              flex: 1,
              height: 'auto',
              minHeight: 0,
              overflowY: 'auto',
              borderBottomLeftRadius: 0,
              borderBottomRightRadius: 0,
            }}
          >
            {visibleLogs.length === 0 ? (
              <div style={{ color: 'var(--text-muted)' }}>
                No log output yet. Start the server to stream logs.
              </div>
            ) : (
              visibleLogs.map((line, i) => {
                const cls = line.includes('ERROR')
                  ? 'console-line-error'
                  : line.includes('WARN')
                    ? 'console-line-warn'
                    : 'console-line-info';
                return (
                  <div key={i} className={cls}>
                    {line}
                  </div>
                );
              })
            )}
          </div>
          <form
            onSubmit={(e) => void handleQuickCommand(e)}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              background: 'var(--bg-surface)',
              border: '1px solid var(--border-hairline)',
              borderTop: 'none',
              borderRadius: '0 0 var(--radius-sm) var(--radius-sm)',
              padding: '6px 10px',
              flexShrink: 0,
            }}
          >
            <span
              className="mono"
              aria-hidden="true"
              style={{
                color: isRunning ? 'var(--accent)' : 'var(--text-muted)',
                fontSize: 12.5,
                lineHeight: 1,
                flexShrink: 0,
              }}
            >
              &gt;
            </span>
            <input
              className="input mono"
              style={{
                border: 'none',
                background: 'transparent',
                padding: '2px 0',
                fontSize: 12,
                outlineOffset: 0,
              }}
              value={quickCmd}
              onChange={(e) => setQuickCmd(e.target.value)}
              disabled={!isRunning || sendingCmd}
              placeholder={isRunning ? 'Run a command…' : 'Start server to run commands'}
              aria-label="Quick console command"
            />
          </form>
        </div>
      </div>

      <aside className="dashboard-col">
        <div className="card" style={{ flexShrink: 0 }}>
          <h2 className="section-heading">Instance Details</h2>
          <div className="meta-list">
            <div className="meta-row">
              <span className="meta-key">Address</span>
              <button
                type="button"
                className="btn btn-sm btn-ghost mono tabular"
                style={{ padding: '2px 6px' }}
                onClick={() => void copyText(hostDisplay, 'server address')}
                title="Copy address"
              >
                {hostDisplay}
              </button>
            </div>
            <div className="meta-row">
              <span className="meta-key">Server ID</span>
              <button
                type="button"
                className="btn btn-sm btn-ghost mono"
                style={{ padding: '2px 6px', fontSize: 11, color: 'var(--text-secondary)' }}
                onClick={() => void copyText(server.id, 'server ID')}
                title="Copy ID"
              >
                {server.id}
              </button>
            </div>
            <div className="meta-row">
              <span className="meta-key">Loader</span>
              <span className="meta-val">
                {server.loader.toUpperCase()} {server.mcVersion}
              </span>
            </div>
            <div className="meta-row">
              <span className="meta-key">RAM Limit</span>
              <span className="meta-val tabular">{server.ramMaxMb ?? '—'} MB</span>
            </div>
            <div className="meta-row">
              <span className="meta-key">Storage</span>
              <span className="meta-val" style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                {isManaged ? 'Managed' : 'Imported'}
              </span>
            </div>
          </div>
        </div>

        <div
          className="card"
          style={{
            display: 'flex',
            flexDirection: 'column',
            flex: 1,
            minHeight: 0,
            padding: 0,
            overflow: 'hidden',
          }}
        >
          <div
            role="tablist"
            aria-label="Players and activity"
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              padding: '10px 14px',
              borderBottom: '1px solid var(--border-hairline)',
              flexShrink: 0,
            }}
          >
            <button
              type="button"
              role="tab"
              aria-selected={sideTab === 'players'}
              className={`btn btn-sm tabular ${sideTab === 'players' ? 'btn-primary' : ''}`}
              onClick={() => setSideTab('players')}
            >
              PLAYERS {onlinePlayers.length}/{playersMax}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={sideTab === 'activity'}
              className={`btn btn-sm ${sideTab === 'activity' ? 'btn-primary' : ''}`}
              onClick={() => setSideTab('activity')}
            >
              ACTIVITY
            </button>
          </div>

          <div
            style={{
              flex: 1,
              minHeight: 0,
              overflowY: 'auto',
              padding: '10px 14px',
            }}
          >
            {sideTab === 'players' ? (
              onlinePlayers.length === 0 ? (
                <div style={{ color: 'var(--text-muted)', fontSize: 12 }}>
                  No players online.
                </div>
              ) : (
                <div style={{ display: 'grid' }}>
                  {onlinePlayers.map((name, idx) => {
                    const showActions = hoveredPlayer === name || playerBusy === `kick:${name}`;
                    const isLast = idx === onlinePlayers.length - 1;
                    const joinEv = joinEventByPlayer.get(name);
                    const dur = joinEv ? formatSessionDuration(joinEv.ts, nowMs) : '';
                    return (
                      <div
                        key={name}
                        onMouseEnter={() => setHoveredPlayer(name)}
                        onMouseLeave={() => setHoveredPlayer((cur) => (cur === name ? null : cur))}
                        onFocus={() => setHoveredPlayer(name)}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 10,
                          padding: '7px 0',
                          borderBottom: isLast ? 'none' : '1px solid var(--border-hairline)',
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: 9, minWidth: 0 }}>
                          <PlayerAvatar name={name} />
                          <div style={{ minWidth: 0 }}>
                            <div
                              className="mono"
                              style={{
                                fontSize: 12,
                                lineHeight: 1.25,
                                color: 'var(--text-primary)',
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                              }}
                            >
                              {name}
                            </div>
                            <div
                              className="mono tabular"
                              style={{
                                fontSize: 10.5,
                                lineHeight: 1.3,
                                color: 'var(--text-muted)',
                                marginTop: 1,
                              }}
                            >
                              {joinEv ? `joined ${joinEv.time.slice(0, 5)}${dur ? ` · ${dur}` : ''}` : 'online'}
                            </div>
                          </div>
                        </div>
                        <button
                          type="button"
                          className="btn btn-sm btn-danger"
                          style={{
                            padding: '2px 7px',
                            fontSize: 10.5,
                            flexShrink: 0,
                            opacity: showActions ? 1 : 0.4,
                            transition: 'opacity 0.12s ease-out',
                          }}
                          disabled={playerBusy !== null}
                          onClick={() => void handleKick(name)}
                        >
                          Kick
                        </button>
                      </div>
                    );
                  })}
                </div>
              )
            ) : activity.length === 0 ? (
              <div style={{ color: 'var(--text-muted)', fontSize: 12 }}>
                No recent world activity.
              </div>
            ) : (
              <div>
                {[...activity].reverse().map((event) => {
                  const glyph = activityGlyph(event.kind);
                  return (
                    <div key={event.id} className="activity-row">
                      <span className="tabular" style={{ color: 'var(--text-muted)' }}>
                        {event.time}
                      </span>
                      <span
                        aria-hidden="true"
                        style={{ color: glyph.color, fontWeight: 700, textAlign: 'center' }}
                      >
                        {glyph.char}
                      </span>
                      <span style={{ color: 'var(--text-secondary)', wordBreak: 'break-word' }}>
                        {event.message}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </aside>
    </div>
  );
}
