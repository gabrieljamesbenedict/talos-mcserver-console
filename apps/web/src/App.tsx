import React, { useEffect, useRef, useState } from 'react';
import { Link, Navigate, Route, Routes, useLocation, useNavigate, useParams } from 'react-router-dom';
import type {
  BackupRecord,
  ConsoleHistoryPayload,
  CoreConfig,
  DeviceRecord,
  InstalledModEntry,
  ModrinthSearchHit,
  ScheduleAction,
  ScheduleRecord,
  ServerDetail,
  ServerInstallPayload,
  ServerStatePayload,
  SupportedLoader,
  TelemetryPayload,
} from '@talos/sdk';
import { useTalos } from './context/TalosContext';
import { useServers } from './context/ServersContext';
import { useToast } from './context/ToastContext';
import { PlayersPanel } from './components/PlayersPanel';
import { FilesPanel } from './components/FilesPanel';
import { PropertiesPanel } from './components/PropertiesPanel';

function formatUptime(sec: number | null | undefined): string {
  if (sec == null || sec < 0) return '—';
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  if (h > 0) return `${h}h ${m}m ${s}s`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

function toLineText(entry: unknown): string {
  if (typeof entry === 'string') return entry;
  if (entry && typeof entry === 'object') {
    const obj = entry as { text?: string; line?: string; message?: string };
    return String(obj.text ?? obj.line ?? obj.message ?? JSON.stringify(entry));
  }
  return String(entry ?? '');
}

function StatusBadge({ state }: { state: string }) {
  const cls =
    state === 'running'
      ? 'badge badge-running'
      : state === 'crashed'
        ? 'badge badge-crashed'
        : ['downloading', 'starting', 'stopping', 'restarting'].includes(state)
          ? 'badge badge-starting'
          : 'badge';
  return <span className={cls}>{state}</span>;
}

function PairPage() {
  const { connect, useLocal, isDesktop } = useTalos();
  const { toast } = useToast();
  const navigate = useNavigate();
  const defaultHostUrl =
    isDesktop || window.location.port === '5173'
      ? 'http://127.0.0.1:25580'
      : window.location.origin;
  const [url, setUrl] = useState(defaultHostUrl);
  const [pin, setPin] = useState('');
  const [deviceName, setDeviceName] = useState(isDesktop ? 'Talos Desktop' : 'Talos Web');
  const [discovered, setDiscovered] = useState<Array<{ name: string; version: string; url: string }>>([]);
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const handleScan = async () => {
    if (!window.talosDesktop) return;
    setScanning(true);
    setError(null);
    try {
      const results = await window.talosDesktop.discoverCores(1500);
      setDiscovered(results);
      if (results.length === 0) {
        setError('No Talos cores found on local network.');
        toast('No Talos cores found on local network.', 'warn');
      } else {
        toast(`Found ${results.length} Talos core(s) on LAN`, 'success');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      toast(msg, 'error');
    } finally {
      setScanning(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const res = await fetch(`${url.replace(/\/$/, '')}/api/v1/pair/claim`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin: pin.trim(), deviceName }),
      });
      const data = (await res.json()) as { token?: string; deviceId?: string; error?: { message?: string } };
      if (!res.ok || !data.token) {
        throw new Error(data.error?.message ?? `Pairing failed (HTTP ${res.status})`);
      }
      connect(url, data.token, data.deviceId);
      toast('Paired and connected to Talos core', 'success');
      navigate('/');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      toast(msg, 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ display: 'grid', placeItems: 'center', minHeight: '100vh', padding: 24 }}>
      <form className="card" style={{ width: '100%', maxWidth: 440 }} onSubmit={handleSubmit}>
        <h1 style={{ fontFamily: 'var(--font-display)', fontSize: 20, margin: '0 0 6px', color: 'var(--accent)' }}>
          TALOS CONSOLE
        </h1>
        <p style={{ color: 'var(--text-muted)', margin: '0 0 16px', fontSize: 12 }}>
          {isDesktop
            ? 'Scan your local network, enter a LAN/tunnel URL, or use the local core.'
            : 'Enter the 6-digit pairing PIN from your Talos daemon.'}
        </p>

        {isDesktop && (
          <div style={{ marginBottom: 14 }}>
            <div style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
              <button type="button" className="btn btn-primary" onClick={() => void handleScan()} disabled={scanning}>
                {scanning ? 'Scanning…' : 'Scan Local Network'}
              </button>
              <button type="button" className="btn" onClick={() => { useLocal(); navigate('/'); }}>
                Use Local Core (IPC)
              </button>
            </div>
            {discovered.map((c) => (
              <button
                key={c.url}
                type="button"
                className="btn"
                style={{ width: '100%', justifyContent: 'space-between', marginBottom: 4 }}
                onClick={() => setUrl(c.url)}
              >
                <span>{c.name} (v{c.version})</span>
                <span style={{ color: 'var(--text-muted)' }}>{c.url}</span>
              </button>
            ))}
          </div>
        )}

        <label style={{ display: 'block', marginBottom: 10 }}>
          <div style={{ fontFamily: 'var(--font-mono)', fontSize: 10, color: 'var(--text-muted)', marginBottom: 4 }}>HOST URL</div>
          <input className="input" value={url} onChange={(e) => setUrl(e.target.value)} required />
        </label>
        <label style={{ display: 'block', marginBottom: 10 }}>
          <div style={{ fontFamily: 'var(--font-mono)', fontSize: 10, color: 'var(--text-muted)', marginBottom: 4 }}>6-DIGIT PIN</div>
          <input className="input" value={pin} onChange={(e) => setPin(e.target.value)} placeholder="123456" required />
        </label>
        <label style={{ display: 'block', marginBottom: 14 }}>
          <div style={{ fontFamily: 'var(--font-mono)', fontSize: 10, color: 'var(--text-muted)', marginBottom: 4 }}>DEVICE NAME</div>
          <input className="input" value={deviceName} onChange={(e) => setDeviceName(e.target.value)} />
        </label>
        {error && <div style={{ color: 'var(--status-danger-text)', marginBottom: 12, fontSize: 12 }}>{error}</div>}
        <button className="btn btn-primary" style={{ width: '100%', padding: '8px 12px' }} disabled={busy}>
          {busy ? 'Pairing…' : 'Pair & Connect'}
        </button>
      </form>
    </div>
  );
}

function DashboardPage() {
  const { client } = useTalos();
  const { servers, error: loadError, refreshServers } = useServers();
  const { toast } = useToast();
  const [actionError, setActionError] = useState<string | null>(null);
  const error = actionError ?? loadError;

  const handlePower = async (id: string, name: string, action: 'start' | 'stop' | 'restart') => {
    setActionError(null);
    try {
      await client.power(id, action);
      toast(`Sent ${action} to ${name}`, 'success');
      void refreshServers();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setActionError(msg);
      toast(`Failed to ${action} ${name}: ${msg}`, 'error');
    }
  };

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
        <h2 style={{ fontFamily: 'var(--font-display)', fontSize: 16, margin: 0, letterSpacing: '0.04em' }}>SERVERS</h2>
        <Link className="btn btn-primary" to="/servers/new">+ New Server</Link>
      </div>
      {error && <div className="card" style={{ borderColor: 'var(--status-danger-border)', color: 'var(--status-danger-text)', marginBottom: 12 }}>{error}</div>}
      {servers.length === 0 ? (
        <div className="card" style={{ color: 'var(--text-muted)' }}>No servers yet. Create or import one to get started.</div>
      ) : (
        <div className="grid-cards">
          {servers.map((s) => {
            const busy = ['downloading', 'starting', 'stopping', 'restarting'].includes(s.state);
            return (
              <div key={s.id} className="card">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                  <Link to={`/servers/${s.id}`} style={{ fontFamily: 'var(--font-display)', fontSize: 14, color: 'var(--text-primary)' }}>
                    {s.name}
                  </Link>
                  <StatusBadge state={s.state} />
                </div>
                <div style={{ fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--text-muted)', marginBottom: 12 }}>
                  {s.loader.toUpperCase()} {s.mcVersion} · :{s.port}
                </div>
                <div style={{ display: 'flex', gap: 6 }}>
                  <Link className="btn" to={`/servers/${s.id}/console`}>Console</Link>
                  {s.state === 'running' ? (
                    <>
                      <button className="btn" onClick={() => void handlePower(s.id, s.name, 'restart')}>Restart</button>
                      <button className="btn btn-danger" onClick={() => void handlePower(s.id, s.name, 'stop')}>Stop</button>
                    </>
                  ) : (
                    <button className="btn btn-success" disabled={busy} onClick={() => void handlePower(s.id, s.name, 'start')}>Start</button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function CreateServerPage() {
  const { client, isDesktop } = useTalos();
  const { refreshServers } = useServers();
  const { toast } = useToast();
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [loader, setLoader] = useState<SupportedLoader>('paper');
  const [mcVersion, setMcVersion] = useState('1.21.4');
  const [port, setPort] = useState(25565);
  const [ramMaxMb, setRamMaxMb] = useState(2048);
  const [acceptEula, setAcceptEula] = useState(true);
  const [importDir, setImportDir] = useState('');
  const [error, setError] = useState<string | null>(null);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      const created = await client.createServer({ name, loader, mcVersion, port, ramMaxMb, acceptEula });
      await refreshServers();
      toast(`Created "${created.name}" — downloading ${loader} ${mcVersion}…`, 'info');
      navigate(`/servers/${created.id}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      toast(`Failed to create server: ${msg}`, 'error');
    }
  };

  const handleImport = async () => {
    setError(null);
    try {
      const dir = isDesktop && window.talosDesktop ? await window.talosDesktop.pickDirectory() : importDir;
      if (!dir) return;
      const imported = await client.importServer({ name: name || 'Imported Server', directory: dir });
      await refreshServers();
      toast(`Imported "${imported.name}"`, 'success');
      navigate(`/servers/${imported.id}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      toast(`Failed to import server: ${msg}`, 'error');
    }
  };

  return (
    <div style={{ maxWidth: 640 }}>
      <h2 style={{ fontFamily: 'var(--font-display)', fontSize: 16, margin: '0 0 16px' }}>CREATE OR IMPORT SERVER</h2>
      <form className="card" onSubmit={handleCreate} style={{ marginBottom: 16 }}>
        <div style={{ display: 'grid', gap: 12 }}>
          <label>
            <div style={{ fontFamily: 'var(--font-mono)', fontSize: 10, color: 'var(--text-muted)', marginBottom: 4 }}>NAME</div>
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} required placeholder="SMP-MAIN" />
          </label>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <label>
              <div style={{ fontFamily: 'var(--font-mono)', fontSize: 10, color: 'var(--text-muted)', marginBottom: 4 }}>LOADER</div>
              <select className="select" value={loader} onChange={(e) => setLoader(e.target.value as SupportedLoader)}>
                <option value="vanilla">Vanilla</option>
                <option value="paper">Paper</option>
                <option value="fabric">Fabric</option>
                <option value="forge">Forge</option>
                <option value="neoforge">NeoForge</option>
              </select>
            </label>
            <label>
              <div style={{ fontFamily: 'var(--font-mono)', fontSize: 10, color: 'var(--text-muted)', marginBottom: 4 }}>MINECRAFT VERSION</div>
              <input className="input" value={mcVersion} onChange={(e) => setMcVersion(e.target.value)} required />
            </label>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <label>
              <div style={{ fontFamily: 'var(--font-mono)', fontSize: 10, color: 'var(--text-muted)', marginBottom: 4 }}>PORT</div>
              <input className="input" type="number" value={port} onChange={(e) => setPort(Number(e.target.value))} />
            </label>
            <label>
              <div style={{ fontFamily: 'var(--font-mono)', fontSize: 10, color: 'var(--text-muted)', marginBottom: 4 }}>MAX RAM (MB)</div>
              <input className="input" type="number" value={ramMaxMb} onChange={(e) => setRamMaxMb(Number(e.target.value))} />
            </label>
          </div>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
            <input type="checkbox" checked={acceptEula} onChange={(e) => setAcceptEula(e.target.checked)} />
            Accept Minecraft EULA automatically
          </label>
          {error && <div style={{ color: 'var(--status-danger-text)', fontSize: 12 }}>{error}</div>}
          <div style={{ display: 'flex', gap: 8 }}>
            <button className="btn btn-primary" type="submit">Create & Download</button>
            <Link className="btn" to="/">Cancel</Link>
          </div>
        </div>
      </form>

      <div className="card">
        <div style={{ fontFamily: 'var(--font-mono)', fontSize: 10, color: 'var(--text-muted)', marginBottom: 8 }}>IMPORT EXISTING DIRECTORY</div>
        <div style={{ display: 'flex', gap: 8 }}>
          {!isDesktop && (
            <input className="input" value={importDir} onChange={(e) => setImportDir(e.target.value)} placeholder="C:\path\to\server" />
          )}
          <button className="btn" type="button" onClick={() => void handleImport()}>
            {isDesktop ? 'Choose Folder & Import' : 'Import'}
          </button>
        </div>
      </div>
    </div>
  );
}

function ServerWorkspace() {
  const { id, tab: rawTab } = useParams<{ id: string; tab?: string }>();
  const navigate = useNavigate();
  const { client, wsClient } = useTalos();
  const { refreshServers, updateServerState } = useServers();
  const { toast } = useToast();
  const [server, setServer] = useState<ServerDetail | null>(null);
  const [telemetry, setTelemetry] = useState<TelemetryPayload | null>(null);
  const validTabs = ['dashboard', 'console', 'players', 'mods', 'files', 'backups', 'schedules', 'settings'] as const;
  type TabName = (typeof validTabs)[number];
  const tab: TabName = validTabs.includes((rawTab ?? 'dashboard') as TabName)
    ? ((rawTab ?? 'dashboard') as TabName)
    : 'dashboard';
  const [logs, setLogs] = useState<string[]>([]);
  const [filter, setFilter] = useState<'ALL' | 'INFO' | 'WARN' | 'ERROR'>('ALL');
  const [search, setSearch] = useState('');
  const [cmd, setCmd] = useState('');
  const [backups, setBackups] = useState<BackupRecord[]>([]);
  const [mods, setMods] = useState<InstalledModEntry[]>([]);
  const [modQuery, setModQuery] = useState('');
  const [modResults, setModResults] = useState<ModrinthSearchHit[]>([]);
  const [schedules, setSchedules] = useState<ScheduleRecord[]>([]);
  const [cron, setCron] = useState('0 4 * * *');
  const [schedAction, setSchedAction] = useState<ScheduleAction>('backup');
  const consoleRef = useRef<HTMLDivElement | null>(null);
  const stickToBottomRef = useRef(true);

  const refresh = async () => {
    if (!id) return;
    const s = await client.getServer(id);
    setServer(s);
    updateServerState(s.id, s.state);
    const l = await client.getLogs(id, 200);
    setLogs((l.lines ?? []).map(toLineText));
  };

  useEffect(() => {
    setServer(null);
    setTelemetry(null);
    setLogs([]);
    setBackups([]);
    setMods([]);
    setModQuery('');
    setModResults([]);
    setSchedules([]);
    stickToBottomRef.current = true;
    void refresh();
    if (!id || !wsClient) return;
    wsClient.connect();
    wsClient.subscribe(id, ['console', 'telemetry', 'state']);
    const off = wsClient.onMessage((msg) => {
      if (msg.serverId !== id) return;
      if (msg.type === 'console.history') {
        const payload = msg.payload as ConsoleHistoryPayload | undefined;
        if (Array.isArray(payload?.lines)) {
          setLogs(payload.lines.map(toLineText));
        }
      } else if (msg.type === 'console.line') {
        const text = toLineText(msg.payload);
        if (text) {
          setLogs((prev) => [...prev.slice(-1499), text]);
        }
      } else if (msg.type === 'telemetry.tick') {
        const payload = msg.payload as TelemetryPayload | undefined;
        if (payload) setTelemetry(payload);
      } else if (msg.type === 'server.state') {
        const payload = msg.payload as ServerStatePayload | undefined;
        const nextState = payload?.state;
        if (nextState) {
          setServer((prev) => (prev ? { ...prev, state: nextState } : prev));
          updateServerState(id, nextState);
          if (nextState === 'stopped' || nextState === 'crashed' || nextState === 'downloading') {
            setTelemetry(null);
          }
          if (payload?.reason === 'install_complete') {
            toast('Server loader installed and ready', 'success');
          } else if (payload?.reason === 'install_failed') {
            toast('Server loader installation failed', 'error');
          }
        }
      } else if (msg.type === 'server.install') {
        const payload = msg.payload as ServerInstallPayload | undefined;
        if (payload?.phase === 'error' && payload.message) {
          toast(`Install error: ${payload.message}`, 'error');
        }
      }
    });
    return () => {
      off();
      wsClient.unsubscribe(id, ['console', 'telemetry', 'state']);
    };
  }, [id, client, wsClient]);

  useEffect(() => {
    if (!id || !server) return;
    if (!['downloading', 'starting', 'stopping', 'restarting'].includes(server.state)) return;
    const timer = setInterval(() => {
      void client.getServer(id).then((s) => {
        setServer(s);
        updateServerState(s.id, s.state);
      }).catch(() => {});
    }, 5000);
    return () => clearInterval(timer);
  }, [id, server?.state, client, updateServerState]);

  useEffect(() => {
    if (!id) return;
    if (tab === 'backups') void client.listBackups(id).then((r) => setBackups(r.backups ?? []));
    if (tab === 'mods') void client.listInstalledMods(id).then((r) => setMods(r.mods ?? []));
    if (tab === 'schedules') void client.listSchedules(id).then((r) => setSchedules(r.schedules ?? []));
  }, [id, tab, client]);

  const filteredLogs = logs.filter((line) => {
    if (filter !== 'ALL' && !line.toUpperCase().includes(filter)) return false;
    if (search && !line.toLowerCase().includes(search.toLowerCase())) return false;
    return true;
  });

  useEffect(() => {
    if (tab !== 'console') return;
    const el = consoleRef.current;
    if (!el || !stickToBottomRef.current) return;
    el.scrollTop = el.scrollHeight;
  }, [filteredLogs.length, tab]);

  if (!id || !server) return <div style={{ color: 'var(--text-muted)' }}>Loading server…</div>;

  const canStart = server.state === 'stopped' || server.state === 'crashed';
  const canStop = server.state === 'running' || server.state === 'starting';
  const canRestart = server.state === 'running';
  const canKill = server.state === 'running' || server.state === 'starting' || server.state === 'stopping' || server.state === 'restarting';

  const sendCommand = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cmd.trim()) return;
    try {
      await client.sendCommand(id, cmd.trim());
      setCmd('');
    } catch (err) {
      toast(`Command failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  };

  const handlePower = async (action: 'start' | 'stop' | 'restart' | 'kill') => {
    try {
      await client.power(id, action);
      toast(`Sent ${action} to ${server.name}`, 'success');
      await refresh();
    } catch (err) {
      toast(`Failed to ${action}: ${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  };

  return (
    <div>
      <div className="top-ribbon" style={{ margin: '-20px -20px 16px', width: 'calc(100% + 40px)' }}>
        <div className="ribbon-stats">
          <span style={{ fontFamily: 'var(--font-display)', fontSize: 13 }}>{server.name}</span>
          <span className="ribbon-sep" />
          <span style={{ color: 'var(--text-muted)' }}>{server.id}</span>
          <span className="ribbon-sep" />
          <StatusBadge state={server.state} />
          <span className="ribbon-sep" />
          <span style={{ color: 'var(--text-muted)' }}>{server.loader.toUpperCase()} {server.mcVersion}</span>
          <span className="ribbon-sep" />
          <span style={{ color: 'var(--text-muted)' }}>PORT {server.port}</span>
        </div>
        <div className="ribbon-actions">
          <button className="btn btn-success" disabled={!canStart} onClick={() => void handlePower('start')}>Start</button>
          <button className="btn" disabled={!canRestart} onClick={() => void handlePower('restart')}>Restart</button>
          <button className="btn" disabled={!canStop} onClick={() => void handlePower('stop')}>Stop</button>
          <button className="btn btn-danger" disabled={!canKill} onClick={() => void handlePower('kill')}>Kill</button>
        </div>
      </div>

      {tab === 'dashboard' && (
        <div className="grid-cards">
          <div className="card">
            <div style={{ fontFamily: 'var(--font-mono)', fontSize: 10, color: 'var(--text-muted)', marginBottom: 6 }}>STATUS</div>
            <StatusBadge state={server.state} />
          </div>
          <div className="card">
            <div style={{ fontFamily: 'var(--font-mono)', fontSize: 10, color: 'var(--text-muted)', marginBottom: 6 }}>LOADER</div>
            <div style={{ fontFamily: 'var(--font-mono)', fontSize: 13 }}>{server.loader.toUpperCase()} {server.mcVersion}</div>
          </div>
          <div className="card">
            <div style={{ fontFamily: 'var(--font-mono)', fontSize: 10, color: 'var(--text-muted)', marginBottom: 6 }}>PORT</div>
            <div style={{ fontFamily: 'var(--font-mono)', fontSize: 13 }}>{server.port}</div>
          </div>
          <div className="card">
            <div style={{ fontFamily: 'var(--font-mono)', fontSize: 10, color: 'var(--text-muted)', marginBottom: 6 }}>CPU</div>
            <div style={{ fontFamily: 'var(--font-mono)', fontSize: 13 }}>
              {telemetry?.cpuPercent != null ? `${telemetry.cpuPercent.toFixed(1)}%` : '—'}
            </div>
          </div>
          <div className="card">
            <div style={{ fontFamily: 'var(--font-mono)', fontSize: 10, color: 'var(--text-muted)', marginBottom: 6 }}>RAM</div>
            <div style={{ fontFamily: 'var(--font-mono)', fontSize: 13 }}>
              {telemetry?.ramUsedMb != null
                ? `${Math.round(telemetry.ramUsedMb)} / ${telemetry.ramMaxMb ?? server.ramMaxMb ?? '?'} MB`
                : '—'}
            </div>
          </div>
          <div className="card">
            <div style={{ fontFamily: 'var(--font-mono)', fontSize: 10, color: 'var(--text-muted)', marginBottom: 6 }}>PLAYERS</div>
            <div style={{ fontFamily: 'var(--font-mono)', fontSize: 13 }}>
              {telemetry ? `${telemetry.playersOnline} / ${telemetry.playersMax}` : '—'}
            </div>
          </div>
          <div className="card">
            <div style={{ fontFamily: 'var(--font-mono)', fontSize: 10, color: 'var(--text-muted)', marginBottom: 6 }}>UPTIME</div>
            <div style={{ fontFamily: 'var(--font-mono)', fontSize: 13 }}>
              {formatUptime(telemetry?.uptimeSec)}
            </div>
          </div>
          <div className="card">
            <div style={{ fontFamily: 'var(--font-mono)', fontSize: 10, color: 'var(--text-muted)', marginBottom: 6 }}>DISK</div>
            <div style={{ fontFamily: 'var(--font-mono)', fontSize: 13 }}>
              {telemetry?.diskMb != null ? `${telemetry.diskMb.toFixed(1)} MB` : '—'}
            </div>
          </div>
        </div>
      )}

      {tab === 'console' && (
        <div>
          <div style={{ display: 'flex', gap: 6, marginBottom: 8, alignItems: 'center' }}>
            {(['ALL', 'INFO', 'WARN', 'ERROR'] as const).map((lvl) => (
              <button key={lvl} className={`btn ${filter === lvl ? 'btn-primary' : ''}`} onClick={() => setFilter(lvl)}>
                {lvl}
              </button>
            ))}
            <input className="input" style={{ maxWidth: 260, marginLeft: 'auto' }} placeholder="Filter logs…" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
          <div
            ref={consoleRef}
            className="console-box"
            onScroll={() => {
              const el = consoleRef.current;
              if (!el) return;
              stickToBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
            }}
          >
            {filteredLogs.length === 0 ? (
              <div style={{ color: 'var(--text-muted)' }}>No log output yet.</div>
            ) : (
              filteredLogs.map((line, i) => {
                const cls = line.includes('ERROR') ? 'console-line-error' : line.includes('WARN') ? 'console-line-warn' : 'console-line-info';
                return <div key={i} className={cls}>{line}</div>;
              })
            )}
          </div>
          <form onSubmit={sendCommand} style={{ display: 'flex', gap: 8, marginTop: 8 }}>
            <input className="input" value={cmd} onChange={(e) => setCmd(e.target.value)} placeholder="Type server command…" />
            <button className="btn btn-primary" type="submit">Send</button>
          </form>
        </div>
      )}

      {tab === 'players' && <PlayersPanel serverId={id} />}

      {tab === 'mods' && (
        <div style={{ display: 'grid', gap: 12 }}>
          <div className="card">
            <div style={{ display: 'flex', gap: 8, marginBottom: 10 }}>
              <input className="input" value={modQuery} onChange={(e) => setModQuery(e.target.value)} placeholder="Search Modrinth…" />
              <button
                className="btn btn-primary"
                onClick={async () => {
                  try {
                    const r = await client.searchModrinth(modQuery, { loader: server.loader, mcVersion: server.mcVersion });
                    setModResults(r.hits);
                    if (r.hits.length === 0) toast('No Modrinth results found', 'info');
                  } catch (err) {
                    toast(`Modrinth search failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
                  }
                }}
              >
                Search
              </button>
            </div>
            {modResults.map((hit) => (
              <div key={hit.project_id} style={{ padding: '6px 0', borderBottom: '1px solid var(--border-hairline)', display: 'flex', justifyContent: 'space-between' }}>
                <div>
                  <div style={{ fontWeight: 600 }}>{hit.title}</div>
                  <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>{hit.description}</div>
                </div>
                <span className="badge">{hit.downloads.toLocaleString()} dl</span>
              </div>
            ))}
          </div>
          <div className="card">
            <div style={{ fontFamily: 'var(--font-mono)', fontSize: 10, color: 'var(--text-muted)', marginBottom: 8 }}>INSTALLED</div>
            <table className="table">
              <thead><tr><th>File</th><th>Status</th><th>Actions</th></tr></thead>
              <tbody>
                {mods.map((m) => (
                  <tr key={m.filename}>
                    <td>{m.filename}</td>
                    <td>{m.enabled ? 'enabled' : 'disabled'}</td>
                    <td style={{ display: 'flex', gap: 6 }}>
                      <button
                        className="btn"
                        onClick={async () => {
                          try {
                            await client.toggleMod(id, m.filename);
                            const r = await client.listInstalledMods(id);
                            setMods(r.mods);
                            toast(`${m.enabled ? 'Disabled' : 'Enabled'} ${m.filename}`, 'success');
                          } catch (err) {
                            toast(`Toggle failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
                          }
                        }}
                      >
                        Toggle
                      </button>
                      <button
                        className="btn btn-danger"
                        onClick={async () => {
                          try {
                            await client.deleteMod(id, m.filename);
                            const r = await client.listInstalledMods(id);
                            setMods(r.mods);
                            toast(`Deleted ${m.filename}`, 'success');
                          } catch (err) {
                            toast(`Delete failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
                          }
                        }}
                      >
                        Delete
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'files' && <FilesPanel serverId={id} serverState={server.state} />}

      {tab === 'backups' && (
        <div className="card">
          <div style={{ marginBottom: 10 }}>
            <button
              className="btn btn-primary"
              onClick={async () => {
                try {
                  await client.createBackup(id, 'manual');
                  const r = await client.listBackups(id);
                  setBackups(r.backups);
                  toast('Backup created', 'success');
                } catch (err) {
                  toast(`Backup failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
                }
              }}
            >
              + Create Backup
            </button>
          </div>
          <table className="table">
            <thead><tr><th>ID</th><th>Label</th><th>Size</th><th>Actions</th></tr></thead>
            <tbody>
              {backups.map((b) => (
                <tr key={b.id}>
                  <td>{b.id}</td>
                  <td>{b.label ?? '—'}</td>
                  <td>{(b.size_bytes / (1024 * 1024)).toFixed(2)} MB</td>
                  <td style={{ display: 'flex', gap: 6 }}>
                    <button
                      className="btn"
                      onClick={async () => {
                        try {
                          await client.restoreBackup(id, b.id);
                          toast(`Restored backup ${b.id}`, 'success');
                        } catch (err) {
                          toast(`Restore failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
                        }
                      }}
                    >
                      Restore
                    </button>
                    <button
                      className="btn btn-danger"
                      onClick={async () => {
                        try {
                          await client.deleteBackup(id, b.id);
                          const r = await client.listBackups(id);
                          setBackups(r.backups);
                          toast(`Deleted backup ${b.id}`, 'success');
                        } catch (err) {
                          toast(`Delete backup failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
                        }
                      }}
                    >
                      Delete
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'schedules' && (
        <div className="card">
          <div style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
            <input className="input" style={{ maxWidth: 180 }} value={cron} onChange={(e) => setCron(e.target.value)} />
            <select className="select" style={{ maxWidth: 160 }} value={schedAction} onChange={(e) => setSchedAction(e.target.value as ScheduleAction)}>
              <option value="backup">backup</option>
              <option value="restart">restart</option>
              <option value="start">start</option>
              <option value="stop">stop</option>
            </select>
            <button
              className="btn btn-primary"
              onClick={async () => {
                try {
                  await client.createSchedule(id, { cron, action: schedAction });
                  const r = await client.listSchedules(id);
                  setSchedules(r.schedules);
                  toast(`Scheduled ${schedAction} (${cron})`, 'success');
                } catch (err) {
                  toast(`Schedule failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
                }
              }}
            >
              Add Schedule
            </button>
          </div>
          <table className="table">
            <thead><tr><th>Cron</th><th>Action</th><th>Actions</th></tr></thead>
            <tbody>
              {schedules.map((s) => (
                <tr key={s.id}>
                  <td>{s.cron}</td>
                  <td>{s.action}</td>
                  <td>
                    <button
                      className="btn btn-danger"
                      onClick={async () => {
                        try {
                          await client.deleteSchedule(id, s.id);
                          const r = await client.listSchedules(id);
                          setSchedules(r.schedules);
                          toast('Schedule deleted', 'success');
                        } catch (err) {
                          toast(`Delete schedule failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
                        }
                      }}
                    >
                      Delete
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'settings' && (
        <div style={{ display: 'grid', gap: 16, maxWidth: 760 }}>
          <div className="card">
            <div style={{ fontFamily: 'var(--font-mono)', fontSize: 10, color: 'var(--text-muted)', marginBottom: 6 }}>DIRECTORY</div>
            <code style={{ fontFamily: 'var(--font-mono)', fontSize: 12 }}>{server.directory}</code>
          </div>
          <PropertiesPanel serverId={id} serverState={server.state} />
          <div className="card" style={{ borderColor: 'var(--status-danger-border)' }}>
            <div style={{ fontFamily: 'var(--font-display)', fontSize: 13, color: 'var(--status-danger-text)', marginBottom: 8 }}>
              DANGER ZONE
            </div>
            {(() => {
              const isManaged = /[\\/](?:Talos-Console|\.talos-console)[\\/]servers[\\/]/i.test(server.directory);
              const label = isManaged ? 'Delete Server' : 'Remove Server';
              const confirmMsg = isManaged
                ? `Delete "${server.name}" and all its files on disk?`
                : `Remove "${server.name}" from Talos? Your files on disk will not be deleted.`;
              return (
                <>
                  <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginBottom: 12 }}>
                    {isManaged
                      ? 'This will permanently delete this server and all of its files on disk.'
                      : 'This will remove this imported server from Talos without deleting its files on disk.'}
                  </div>
                  <button
                    className="btn btn-danger"
                    onClick={async () => {
                      if (!window.confirm(confirmMsg)) return;
                      try {
                        await client.deleteServer(id, isManaged);
                        await refreshServers();
                        toast(`${isManaged ? 'Deleted' : 'Removed'} "${server.name}"`, 'success');
                        navigate('/');
                      } catch (err) {
                        toast(`${label} failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
                      }
                    }}
                  >
                    {label}
                  </button>
                </>
              );
            })()}
          </div>
        </div>
      )}
    </div>
  );
}

function SettingsPage() {
  const { client, disconnect, isDesktop, deviceId } = useTalos();
  const { toast } = useToast();
  const [config, setConfig] = useState<CoreConfig | null>(null);
  const [devices, setDevices] = useState<DeviceRecord[]>([]);

  const load = async () => {
    try {
      const [cfg, dev] = await Promise.all([client.getConfig(), client.listDevices()]);
      setConfig(cfg);
      setDevices(dev.devices ?? []);
    } catch (err) {
      toast(`Failed to load settings: ${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  };

  useEffect(() => {
    void load();
  }, [client]);

  return (
    <div style={{ display: 'grid', gap: 16, maxWidth: 720 }}>
      <div className="card">
        <h3 style={{ fontFamily: 'var(--font-display)', fontSize: 13, margin: '0 0 10px' }}>LAN & NETWORK</h3>
        {config && (
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span style={{ fontFamily: 'var(--font-mono)', fontSize: 12 }}>
              LAN listener: {config.lanEnabled ? `ON (port ${config.lanPort})` : 'OFF'}
            </span>
            <button
              className="btn btn-primary"
              onClick={async () => {
                try {
                  const next = !config.lanEnabled;
                  await client.updateConfig({ lanEnabled: next });
                  await load();
                  toast(`LAN listener ${next ? 'enabled' : 'disabled'}`, 'success');
                } catch (err) {
                  toast(`Failed to toggle LAN: ${err instanceof Error ? err.message : String(err)}`, 'error');
                }
              }}
            >
              Toggle LAN
            </button>
          </div>
        )}
      </div>

      <div className="card">
        <h3 style={{ fontFamily: 'var(--font-display)', fontSize: 13, margin: '0 0 10px' }}>PAIRED DEVICES</h3>
        <table className="table">
          <thead><tr><th>Name</th><th>ID</th><th>Role</th><th>Actions</th></tr></thead>
          <tbody>
            {devices.map((d) => {
              const isYou = deviceId !== null && d.id === deviceId;
              return (
                <tr key={d.id}>
                  <td>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      <span>{d.name || '—'}</span>
                      {isYou && <span style={{ fontSize: 10, color: 'var(--text-muted)', fontWeight: 400 }}>(you)</span>}
                    </span>
                  </td>
                  <td style={{ color: 'var(--text-muted)' }}>{d.id}</td>
                  <td>{d.role}</td>
                  <td>
                    <button
                      className="btn btn-danger"
                      onClick={async () => {
                        try {
                          await client.revokeDevice(d.id);
                          await load();
                          toast(`Revoked device "${d.name || d.id}"`, 'success');
                        } catch (err) {
                          toast(`Revoke failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
                        }
                      }}
                    >
                      Revoke
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {!isDesktop && (
        <div>
          <button
            className="btn btn-danger"
            onClick={() => {
              disconnect();
              toast('Disconnected from Talos core', 'info');
            }}
          >
            Disconnect / Unpair
          </button>
        </div>
      )}
    </div>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  const { servers } = useServers();
  const location = useLocation();

  const matchServer = location.pathname.match(/^\/servers\/([^/]+)/);
  const currentServerId = matchServer && matchServer[1] !== 'new' ? matchServer[1] : servers[0]?.id;
  const currentServer = servers.find((s) => s.id === currentServerId);
  const contentLabel =
    currentServer?.loader === 'paper'
      ? 'Plugins'
      : ['fabric', 'forge', 'neoforge'].includes(currentServer?.loader ?? '')
        ? 'Mods'
        : null;
  const isActive = (p: string) => (location.pathname === p ? 'sidebar-link active' : 'sidebar-link');

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="sidebar-brand">TALOS</div>

        <div style={{ padding: '6px 0' }}>
          <Link className={isActive('/servers/new')} to="/servers/new">+ Add Server</Link>
          <Link className={isActive('/')} to="/">Servers</Link>
          {servers.length > 0 && (
            <div style={{ paddingLeft: 10 }}>
              {servers.map((s) => {
                const target = `/servers/${s.id}/dashboard`;
                const selected = location.pathname.startsWith(`/servers/${s.id}`);
                const dotColor =
                  s.state === 'running'
                    ? 'var(--status-online)'
                    : s.state === 'crashed'
                      ? 'var(--status-danger)'
                      : ['downloading', 'starting', 'stopping', 'restarting'].includes(s.state)
                        ? 'var(--status-warn)'
                        : 'var(--text-muted)';
                return (
                  <Link
                    key={s.id}
                    to={target}
                    className={`sidebar-link ${selected ? 'active' : ''}`}
                    style={{ fontSize: 11, padding: '5px 12px', gap: 8, justifyContent: 'flex-start' }}
                  >
                    <span style={{ width: 6, height: 6, borderRadius: '50%', background: dotColor, flexShrink: 0 }} />
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.name}</span>
                  </Link>
                );
              })}
            </div>
          )}
        </div>

        <div style={{ borderTop: '1px solid var(--border-hairline)', margin: '6px 12px' }} />

        {currentServerId && (
          <div style={{ padding: '4px 0' }}>
            <Link className={location.pathname === `/servers/${currentServerId}/dashboard` || location.pathname === `/servers/${currentServerId}` ? 'sidebar-link active' : 'sidebar-link'} to={`/servers/${currentServerId}/dashboard`}>Dashboard</Link>
            <Link className={isActive(`/servers/${currentServerId}/console`)} to={`/servers/${currentServerId}/console`}>Console</Link>
            <Link className={isActive(`/servers/${currentServerId}/players`)} to={`/servers/${currentServerId}/players`}>Players</Link>
            {contentLabel && (
              <Link className={isActive(`/servers/${currentServerId}/mods`)} to={`/servers/${currentServerId}/mods`}>{contentLabel}</Link>
            )}
            <Link className={isActive(`/servers/${currentServerId}/files`)} to={`/servers/${currentServerId}/files`}>Files</Link>
            <Link className={isActive(`/servers/${currentServerId}/settings`)} to={`/servers/${currentServerId}/settings`}>Settings</Link>
            <Link className={isActive(`/servers/${currentServerId}/backups`)} to={`/servers/${currentServerId}/backups`}>Backups</Link>
          </div>
        )}

        <div style={{ marginTop: 'auto', borderTop: '1px solid var(--border-hairline)', padding: '6px 0' }}>
          <Link className={isActive('/settings')} to="/settings">Talos Settings</Link>
        </div>
      </aside>
      <div className="main-area">
        <main className="content">{children}</main>
      </div>
    </div>
  );
}

export function App() {
  const { isAuthenticated } = useTalos();

  return (
    <Routes>
      <Route path="/pair" element={<PairPage />} />
      <Route
        path="/*"
        element={
          isAuthenticated ? (
            <Shell>
              <Routes>
                <Route path="/" element={<DashboardPage />} />
                <Route path="/servers/new" element={<CreateServerPage />} />
                <Route path="/servers/:id" element={<ServerWorkspace />} />
                <Route path="/servers/:id/:tab" element={<ServerWorkspace />} />
                <Route path="/settings" element={<SettingsPage />} />
                <Route path="*" element={<Navigate to="/" replace />} />
              </Routes>
            </Shell>
          ) : (
            <Navigate to="/pair" replace />
          )
        }
      />
    </Routes>
  );
}
