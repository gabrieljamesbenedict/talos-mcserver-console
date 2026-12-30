import React, { useEffect, useRef, useState } from 'react';
import { Link, Navigate, Route, Routes, useLocation, useNavigate, useParams } from 'react-router-dom';
import type {
  BackupRecord,
  ConsoleHistoryPayload,
  CoreConfig,
  CoreInfo,
  DeviceRecord,
  InstalledModEntry,
  ModrinthSearchHit,
  PairingStartResult,
  Role,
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
import { ConfirmDialog } from './components/DialogModal';

const dateTimeFmt = new Intl.DateTimeFormat(undefined, {
  dateStyle: 'medium',
  timeStyle: 'short',
});

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return 'Never';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : dateTimeFmt.format(d);
}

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

function stateDotColor(state: string): string {
  if (state === 'running') return 'var(--status-online)';
  if (state === 'crashed') return 'var(--status-danger)';
  if (['downloading', 'starting', 'stopping', 'restarting'].includes(state)) return 'var(--status-warn)';
  return 'var(--text-muted)';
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
  const [busy, setBusy] = useState(false);

  const handleScan = async () => {
    if (!window.talosDesktop) return;
    setScanning(true);
    try {
      const results = await window.talosDesktop.discoverCores(1500);
      setDiscovered(results);
      if (results.length === 0) {
        toast('No Talos cores found on local network.', 'warn');
      } else {
        toast(`Found ${results.length} Talos core(s) on LAN`, 'success');
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setScanning(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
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
      toast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ display: 'grid', placeItems: 'center', minHeight: '100vh', padding: 24 }}>
      <form className="card" style={{ width: '100%', maxWidth: 420 }} onSubmit={handleSubmit}>
        <h1 style={{ fontFamily: 'var(--font-display)', fontSize: 20, margin: '0 0 6px', color: 'var(--accent)', letterSpacing: '0.06em' }}>
          TALOS CONSOLE
        </h1>
        <p style={{ color: 'var(--text-muted)', margin: '0 0 18px', fontSize: 12.5 }}>
          {isDesktop
            ? 'Scan your local network, connect via URL, or use the local core.'
            : <>Run <code className="mono" style={{ color: 'var(--text-secondary)' }}>talos pair</code> on your host to generate a 6-digit PIN.</>}
        </p>

        {isDesktop && (
          <div style={{ marginBottom: 16 }}>
            <div style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
              <button type="button" className="btn btn-primary" onClick={() => void handleScan()} disabled={scanning}>
                {scanning ? 'Scanning…' : 'Scan LAN'}
              </button>
              <button type="button" className="btn" onClick={() => { useLocal(); navigate('/'); }}>
                Use Local Core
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
                <span className="mono" style={{ color: 'var(--text-muted)' }}>{c.url}</span>
              </button>
            ))}
          </div>
        )}

        <label style={{ display: 'block', marginBottom: 12 }}>
          <span className="field-label">Host URL</span>
          <input className="input" value={url} onChange={(e) => setUrl(e.target.value)} required />
        </label>
        <label style={{ display: 'block', marginBottom: 12 }}>
          <span className="field-label">6-Digit Pairing PIN</span>
          <input
            className="input tabular"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            value={pin}
            onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
            placeholder="000000"
            required
          />
        </label>
        <label style={{ display: 'block', marginBottom: 18 }}>
          <span className="field-label">Device Name</span>
          <input className="input" value={deviceName} onChange={(e) => setDeviceName(e.target.value)} />
        </label>
        <button className="btn btn-primary" style={{ width: '100%', padding: '8px 12px' }} disabled={busy}>
          {busy ? 'Pairing…' : 'Pair & Connect'}
        </button>
      </form>
    </div>
  );
}

function DashboardPage() {
  const { client } = useTalos();
  const { servers, loading, error: loadError, refreshServers } = useServers();
  const { toast } = useToast();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<'rows' | 'cards'>(() => {
    try {
      return localStorage.getItem('talos.serversView') === 'cards' ? 'cards' : 'rows';
    } catch {
      return 'rows';
    }
  });

  const switchView = (mode: 'rows' | 'cards') => {
    setViewMode(mode);
    try {
      localStorage.setItem('talos.serversView', mode);
    } catch {
      // ignore storage errors
    }
  };

  const handlePower = async (id: string, name: string, action: 'start' | 'stop' | 'restart') => {
    setBusyId(id);
    try {
      await client.power(id, action);
      toast(`Sent ${action} to ${name}`, 'success');
      void refreshServers();
    } catch (err) {
      toast(`Failed to ${action} ${name}: ${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Servers</h1>
          <p className="page-subtitle">
            {servers.length === 0
              ? 'Manage local and imported Minecraft server instances.'
              : `${servers.length} server${servers.length === 1 ? '' : 's'} configured`}
          </p>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          {servers.length > 0 && (
            <div className="segmented" role="group" aria-label="View mode">
              <button
                type="button"
                className={viewMode === 'rows' ? 'active' : ''}
                aria-pressed={viewMode === 'rows'}
                onClick={() => switchView('rows')}
              >
                Rows
              </button>
              <button
                type="button"
                className={viewMode === 'cards' ? 'active' : ''}
                aria-pressed={viewMode === 'cards'}
                onClick={() => switchView('cards')}
              >
                Cards
              </button>
            </div>
          )}
          <Link className="btn btn-primary" to="/servers/new">+ New Server</Link>
        </div>
      </div>

      {loadError && (
        <div className="card" style={{ borderColor: 'var(--status-danger-border)', color: 'var(--status-danger-text)', marginBottom: 16 }}>
          {loadError}
        </div>
      )}

      {loading && servers.length === 0 ? (
        <div className="empty-state">Loading servers…</div>
      ) : servers.length === 0 ? (
        <div className="empty-state">
          <div style={{ marginBottom: 12 }}>No servers yet. Create or import one to get started.</div>
          <Link className="btn btn-primary" to="/servers/new">+ Create Server</Link>
        </div>
      ) : viewMode === 'cards' ? (
        <div className="grid-cards">
          {servers.map((s) => {
            const transitional = ['downloading', 'starting', 'stopping', 'restarting'].includes(s.state);
            const isBusy = busyId === s.id;
            return (
              <div key={s.id} className="card" style={{ display: 'grid', gap: 12 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  <Link
                    to={`/servers/${s.id}/dashboard`}
                    style={{ display: 'inline-flex', alignItems: 'center', gap: 8, minWidth: 0, fontFamily: 'var(--font-display)', fontSize: 15, fontWeight: 700, color: 'var(--text-primary)' }}
                  >
                    <span className="status-dot" style={{ background: stateDotColor(s.state) }} />
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.name}</span>
                  </Link>
                  <StatusBadge state={s.state} />
                </div>
                <div className="mono tabular" style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                  {s.loader.toUpperCase()} {s.mcVersion} &nbsp;|&nbsp; :{s.port}
                </div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  <Link className="btn btn-sm btn-ghost" to={`/servers/${s.id}/console`}>Console</Link>
                  {s.state === 'running' ? (
                    <>
                      <button type="button" className="btn btn-sm" disabled={isBusy} onClick={() => void handlePower(s.id, s.name, 'restart')}>
                        Restart
                      </button>
                      <button type="button" className="btn btn-sm btn-danger" disabled={isBusy} onClick={() => void handlePower(s.id, s.name, 'stop')}>
                        Stop
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-sm btn-success"
                      disabled={transitional || isBusy}
                      onClick={() => void handlePower(s.id, s.name, 'start')}
                    >
                      Start
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <table className="table">
          <thead>
            <tr>
              <th>Server</th>
              <th>Loader</th>
              <th>Port</th>
              <th>Status</th>
              <th style={{ textAlign: 'right' }}>Actions</th>
            </tr>
          </thead>
          <tbody>
            {servers.map((s) => {
              const transitional = ['downloading', 'starting', 'stopping', 'restarting'].includes(s.state);
              const isBusy = busyId === s.id;
              return (
                <tr key={s.id}>
                  <td>
                    <Link
                      to={`/servers/${s.id}/dashboard`}
                      style={{ display: 'inline-flex', alignItems: 'center', gap: 10, fontFamily: 'var(--font-display)', fontSize: 14, fontWeight: 700, color: 'var(--text-primary)' }}
                    >
                      <span className="status-dot" style={{ background: stateDotColor(s.state) }} />
                      <span>{s.name}</span>
                    </Link>
                  </td>
                  <td className="mono" style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                    {s.loader.toUpperCase()} {s.mcVersion}
                  </td>
                  <td className="mono tabular" style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                    {s.port}
                  </td>
                  <td>
                    <StatusBadge state={s.state} />
                  </td>
                  <td style={{ textAlign: 'right' }}>
                    <div style={{ display: 'inline-flex', gap: 6, justifyContent: 'flex-end' }}>
                      <Link className="btn btn-sm btn-ghost" to={`/servers/${s.id}/console`}>Console</Link>
                      {s.state === 'running' ? (
                        <>
                          <button type="button" className="btn btn-sm" disabled={isBusy} onClick={() => void handlePower(s.id, s.name, 'restart')}>
                            Restart
                          </button>
                          <button type="button" className="btn btn-sm btn-danger" disabled={isBusy} onClick={() => void handlePower(s.id, s.name, 'stop')}>
                            Stop
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          className="btn btn-sm btn-success"
                          disabled={transitional || isBusy}
                          onClick={() => void handlePower(s.id, s.name, 'start')}
                        >
                          Start
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}

const MC_VERSION_PRESETS = ['1.21.4', '1.21.1', '1.20.4'];

function CreateServerPage() {
  const { client, isDesktop } = useTalos();
  const { refreshServers } = useServers();
  const { toast } = useToast();
  const navigate = useNavigate();
  const [flow, setFlow] = useState<'create' | 'import'>('create');
  const [name, setName] = useState('');
  const [loader, setLoader] = useState<SupportedLoader>('paper');
  const [mcVersion, setMcVersion] = useState('1.21.4');
  const [port, setPort] = useState(25565);
  const [ramMaxMb, setRamMaxMb] = useState(2048);
  const [acceptEula, setAcceptEula] = useState(true);
  const [importDir, setImportDir] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    if (port < 1 || port > 65535) {
      toast('Port must be between 1 and 65535', 'error');
      return;
    }
    if (ramMaxMb < 512) {
      toast('Max RAM must be at least 512 MB', 'error');
      return;
    }
    setSubmitting(true);
    try {
      const created = await client.createServer({ name: name.trim(), loader, mcVersion: mcVersion.trim(), port, ramMaxMb, acceptEula });
      await refreshServers();
      toast(`Created "${created.name}" — downloading ${loader} ${mcVersion}…`, 'info');
      navigate(`/servers/${created.id}/dashboard`);
    } catch (err) {
      toast(`Failed to create server: ${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleImport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    try {
      const dir = isDesktop && window.talosDesktop ? await window.talosDesktop.pickDirectory() : importDir.trim();
      if (!dir) return;
      const imported = await client.importServer({ name: name.trim() || 'Imported Server', directory: dir });
      await refreshServers();
      toast(`Imported "${imported.name}"`, 'success');
      navigate(`/servers/${imported.id}/dashboard`);
    } catch (err) {
      toast(`Failed to import server: ${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div style={{ maxWidth: 600 }}>
      <div className="page-header">
        <div>
          <h1 className="page-title">Add Server</h1>
          <p className="page-subtitle">Download a managed server or attach an existing directory.</p>
        </div>
        <div className="segmented" role="tablist">
          <button type="button" role="tab" aria-selected={flow === 'create'} className={flow === 'create' ? 'active' : ''} onClick={() => setFlow('create')}>
            Create New
          </button>
          <button type="button" role="tab" aria-selected={flow === 'import'} className={flow === 'import' ? 'active' : ''} onClick={() => setFlow('import')}>
            Import Existing
          </button>
        </div>
      </div>

      {flow === 'create' ? (
        <form onSubmit={handleCreate} style={{ display: 'grid', gap: 14 }}>
          <label>
            <span className="field-label">Server Name</span>
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} required placeholder="smp-main" disabled={submitting} />
          </label>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <label>
              <span className="field-label">Loader</span>
              <select className="select" value={loader} onChange={(e) => setLoader(e.target.value as SupportedLoader)} disabled={submitting}>
                <option value="vanilla">Vanilla</option>
                <option value="paper">Paper</option>
                <option value="fabric">Fabric</option>
                <option value="forge">Forge</option>
                <option value="neoforge">NeoForge</option>
              </select>
            </label>
            <label>
              <span className="field-label">Minecraft Version</span>
              <input className="input" value={mcVersion} onChange={(e) => setMcVersion(e.target.value)} required disabled={submitting} />
              <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
                {MC_VERSION_PRESETS.map((v) => (
                  <button
                    key={v}
                    type="button"
                    className={`btn btn-sm ${mcVersion === v ? 'btn-primary' : 'btn-ghost'}`}
                    onClick={() => setMcVersion(v)}
                    disabled={submitting}
                  >
                    {v}
                  </button>
                ))}
              </div>
            </label>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <label>
              <span className="field-label">Port</span>
              <input className="input tabular" type="number" min={1} max={65535} value={port} onChange={(e) => setPort(Number(e.target.value))} disabled={submitting} />
            </label>
            <label>
              <span className="field-label">Max RAM (MB)</span>
              <input className="input tabular" type="number" min={512} max={65536} step={256} value={ramMaxMb} onChange={(e) => setRamMaxMb(Number(e.target.value))} disabled={submitting} />
            </label>
          </div>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 12.5, cursor: 'pointer' }}>
            <input type="checkbox" checked={acceptEula} onChange={(e) => setAcceptEula(e.target.checked)} disabled={submitting} />
            <span>Accept the Minecraft EULA automatically</span>
          </label>
          <div style={{ display: 'flex', gap: 8, paddingTop: 6 }}>
            <button className="btn btn-primary" type="submit" disabled={submitting}>
              {submitting ? 'Creating…' : 'Create & Download'}
            </button>
            <Link className="btn btn-ghost" to="/">Cancel</Link>
          </div>
        </form>
      ) : (
        <form onSubmit={handleImport} style={{ display: 'grid', gap: 14 }}>
          <label>
            <span className="field-label">Display Name</span>
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Imported Server" disabled={submitting} />
          </label>
          {!isDesktop && (
            <label>
              <span className="field-label">Server Directory Path</span>
              <input className="input" value={importDir} onChange={(e) => setImportDir(e.target.value)} placeholder="C:\path\to\server" required disabled={submitting} />
            </label>
          )}
          <div style={{ display: 'flex', gap: 8, paddingTop: 6 }}>
            <button className="btn btn-primary" type="submit" disabled={submitting}>
              {submitting ? 'Importing…' : isDesktop ? 'Choose Folder & Import' : 'Import Directory'}
            </button>
            <Link className="btn btn-ghost" to="/">Cancel</Link>
          </div>
        </form>
      )}
    </div>
  );
}

function ServerWorkspace() {
  const { id, tab: rawTab } = useParams<{ id: string; tab?: string }>();
  const navigate = useNavigate();
  const { client, wsClient, baseUrl } = useTalos();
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
  const cmdHistoryRef = useRef<string[]>([]);
  const cmdHistoryIdxRef = useRef(-1);
  const consoleRef = useRef<HTMLDivElement | null>(null);
  const [stickToBottom, setStickToBottom] = useState(true);
  const stickToBottomRef = useRef(true);

  const [backups, setBackups] = useState<BackupRecord[]>([]);
  const [creatingBackup, setCreatingBackup] = useState(false);
  const [restoreTarget, setRestoreTarget] = useState<BackupRecord | null>(null);
  const [deleteBackupTarget, setDeleteBackupTarget] = useState<BackupRecord | null>(null);
  const [backupBusy, setBackupBusy] = useState(false);

  const [mods, setMods] = useState<InstalledModEntry[]>([]);
  const [modQuery, setModQuery] = useState('');
  const [modResults, setModResults] = useState<ModrinthSearchHit[]>([]);
  const [searchingMods, setSearchingMods] = useState(false);
  const [installingModId, setInstallingModId] = useState<string | null>(null);

  const [schedules, setSchedules] = useState<ScheduleRecord[]>([]);
  const [cron, setCron] = useState('0 4 * * *');
  const [schedAction, setSchedAction] = useState<ScheduleAction>('backup');
  const [schedPayload, setSchedPayload] = useState('');

  const [deleteServerOpen, setDeleteServerOpen] = useState(false);
  const [deletingServer, setDeletingServer] = useState(false);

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
    setStickToBottom(true);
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

  if (!id || !server) return <div className="empty-state">Loading server…</div>;

  const canStart = server.state === 'stopped' || server.state === 'crashed';
  const canStop = server.state === 'running' || server.state === 'starting';
  const canRestart = server.state === 'running';
  const canKill = server.state === 'running' || server.state === 'starting' || server.state === 'stopping' || server.state === 'restarting';
  const canCommand = server.state === 'running' || server.state === 'starting';

  const copyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast(`Copied ${label}`, 'info');
    } catch {
      toast(`Could not copy ${label}`, 'error');
    }
  };

  const sendCommand = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = cmd.trim();
    if (!trimmed || !canCommand) return;
    try {
      await client.sendCommand(id, trimmed);
      cmdHistoryRef.current = [trimmed, ...cmdHistoryRef.current.slice(0, 49)];
      cmdHistoryIdxRef.current = -1;
      setCmd('');
    } catch (err) {
      toast(`Command failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  };

  const handleCmdKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    const history = cmdHistoryRef.current;
    if (history.length === 0) return;
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      const next = Math.min(cmdHistoryIdxRef.current + 1, history.length - 1);
      cmdHistoryIdxRef.current = next;
      setCmd(history[next]);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      const next = cmdHistoryIdxRef.current - 1;
      cmdHistoryIdxRef.current = next;
      setCmd(next < 0 ? '' : history[next]);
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

  const handleSearchModrinth = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!modQuery.trim() || searchingMods) return;
    setSearchingMods(true);
    try {
      const r = await client.searchModrinth(modQuery.trim(), { loader: server.loader, mcVersion: server.mcVersion });
      setModResults(r.hits);
      if (r.hits.length === 0) toast('No Modrinth results found', 'info');
    } catch (err) {
      toast(`Modrinth search failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setSearchingMods(false);
    }
  };

  const handleInstallMod = async (hit: ModrinthSearchHit) => {
    setInstallingModId(hit.project_id);
    try {
      const vRes = await client.getModrinthVersions(hit.project_id, { loader: server.loader, mcVersion: server.mcVersion });
      const latest = vRes.versions?.[0];
      if (!latest) {
        toast(`No compatible ${server.loader} ${server.mcVersion} build found for ${hit.title}`, 'warn');
        return;
      }
      const installed = await client.installMod(id, latest.id);
      const list = await client.listInstalledMods(id);
      setMods(list.mods ?? []);
      toast(`Installed ${installed.filename}`, 'success');
    } catch (err) {
      toast(`Install failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setInstallingModId(null);
    }
  };

  const ramMax = telemetry?.ramMaxMb ?? server.ramMaxMb ?? 0;
  const ramPct = telemetry?.ramUsedMb != null && ramMax > 0
    ? Math.min(100, Math.round((telemetry.ramUsedMb / ramMax) * 100))
    : 0;
  const hostDisplay = (() => {
    try {
      const u = new URL(baseUrl);
      return `${u.hostname}:${server.port}`;
    } catch {
      return `127.0.0.1:${server.port}`;
    }
  })();

  const isManaged = /[\\/](?:Talos-Console|\.talos-console)[\\/]servers[\\/]/i.test(server.directory);
  const deleteLabel = isManaged ? 'Delete Server' : 'Remove Server';

  return (
    <div>
      <div className="top-ribbon" style={{ margin: '-24px -28px 20px', width: 'calc(100% + 56px)' }}>
        <div className="ribbon-stats">
          <span className="ribbon-title" title={server.name}>{server.name}</span>
          <StatusBadge state={server.state} />
          <span className="ribbon-sep" />
          <span className="ribbon-meta">{server.loader.toUpperCase()} {server.mcVersion}</span>
          <span className="ribbon-sep" />
          <span className="ribbon-meta tabular">:{server.port}</span>
        </div>
        <div className="ribbon-actions">
          <button type="button" className="btn btn-sm btn-success" disabled={!canStart} onClick={() => void handlePower('start')}>Start</button>
          <button type="button" className="btn btn-sm" disabled={!canRestart} onClick={() => void handlePower('restart')}>Restart</button>
          <button type="button" className="btn btn-sm" disabled={!canStop} onClick={() => void handlePower('stop')}>Stop</button>
          <button type="button" className="btn btn-sm btn-danger" disabled={!canKill} onClick={() => void handlePower('kill')}>Kill</button>
        </div>
      </div>

      {tab === 'dashboard' && (
        <div className="workspace-grid">
          <div style={{ display: 'grid', gap: 20, minWidth: 0 }}>
            <div className="metric-strip">
              <div className="metric-cell">
                <div className="metric-label">CPU</div>
                <div className="metric-value">
                  {telemetry?.cpuPercent != null ? `${telemetry.cpuPercent.toFixed(1)}%` : '—'}
                </div>
              </div>
              <div className="metric-cell">
                <div className="metric-label">Memory</div>
                <div className="metric-value">
                  {telemetry?.ramUsedMb != null ? `${Math.round(telemetry.ramUsedMb)} MB` : '—'}
                </div>
                <div className="metric-sub">{ramMax ? `of ${ramMax} MB` : '—'}</div>
                {telemetry?.ramUsedMb != null && ramMax > 0 && (
                  <div className="bar-track">
                    <div className="bar-fill" style={{ width: `${ramPct}%` }} />
                  </div>
                )}
              </div>
              <div className="metric-cell">
                <div className="metric-label">Players</div>
                <div className="metric-value">
                  {telemetry ? `${telemetry.playersOnline} / ${telemetry.playersMax}` : '—'}
                </div>
              </div>
              <div className="metric-cell">
                <div className="metric-label">Uptime</div>
                <div className="metric-value">{formatUptime(telemetry?.uptimeSec)}</div>
              </div>
              <div className="metric-cell">
                <div className="metric-label">Disk</div>
                <div className="metric-value">
                  {telemetry?.diskMb != null ? `${telemetry.diskMb.toFixed(1)} MB` : '—'}
                </div>
              </div>
            </div>

            <div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                <h2 className="section-heading" style={{ margin: 0 }}>Recent Output</h2>
                <Link className="btn btn-sm btn-ghost" to={`/servers/${id}/console`}>Open Console</Link>
              </div>
              <div className="console-box console-box-compact">
                {logs.length === 0 ? (
                  <div style={{ color: 'var(--text-muted)' }}>No log output yet. Start the server to stream logs.</div>
                ) : (
                  logs.slice(-14).map((line, i) => {
                    const cls = line.includes('ERROR') ? 'console-line-error' : line.includes('WARN') ? 'console-line-warn' : 'console-line-info';
                    return <div key={i} className={cls}>{line}</div>;
                  })
                )}
              </div>
            </div>
          </div>

          <aside className="card">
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
                <span className="meta-val">{server.loader.toUpperCase()} {server.mcVersion}</span>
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
          </aside>
        </div>
      )}

      {tab === 'console' && (
        <div>
          <div className="toolbar-row">
            {(['ALL', 'INFO', 'WARN', 'ERROR'] as const).map((lvl) => (
              <button key={lvl} type="button" className={`btn btn-sm ${filter === lvl ? 'btn-primary' : ''}`} onClick={() => setFilter(lvl)}>
                {lvl}
              </button>
            ))}
            <input
              className="input"
              style={{ maxWidth: 240, marginLeft: 'auto' }}
              placeholder="Filter logs…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            {!stickToBottom && (
              <button
                type="button"
                className="btn btn-sm btn-primary"
                onClick={() => {
                  stickToBottomRef.current = true;
                  setStickToBottom(true);
                  if (consoleRef.current) consoleRef.current.scrollTop = consoleRef.current.scrollHeight;
                }}
              >
                Jump to bottom
              </button>
            )}
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => void copyText(filteredLogs.join('\n'), 'console logs')}
              disabled={filteredLogs.length === 0}
            >
              Copy
            </button>
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              onClick={() => setLogs([])}
              disabled={logs.length === 0}
            >
              Clear
            </button>
          </div>
          <div
            ref={consoleRef}
            className="console-box"
            onScroll={() => {
              const el = consoleRef.current;
              if (!el) return;
              const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
              stickToBottomRef.current = atBottom;
              setStickToBottom(atBottom);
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
          <form onSubmit={sendCommand} style={{ display: 'flex', gap: 8, marginTop: 10 }}>
            <input
              className="input"
              value={cmd}
              onChange={(e) => setCmd(e.target.value)}
              onKeyDown={handleCmdKeyDown}
              disabled={!canCommand}
              placeholder={canCommand ? 'Type server command… (↑/↓ for history)' : 'Start the server to send commands'}
            />
            <button className="btn btn-primary" type="submit" disabled={!canCommand || !cmd.trim()}>Send</button>
          </form>
        </div>
      )}

      {tab === 'players' && <PlayersPanel serverId={id} />}

      {tab === 'mods' && (
        <div>
          <form onSubmit={handleSearchModrinth} className="toolbar-row">
            <input
              className="input"
              style={{ flex: 1, maxWidth: 420 }}
              value={modQuery}
              onChange={(e) => setModQuery(e.target.value)}
              placeholder={`Search Modrinth for ${server.loader} ${server.mcVersion}…`}
            />
            <button className="btn btn-primary" type="submit" disabled={searchingMods || !modQuery.trim()}>
              {searchingMods ? 'Searching…' : 'Search Modrinth'}
            </button>
          </form>

          {modResults.length > 0 && (
            <div style={{ marginBottom: 24 }}>
              <h2 className="section-heading">Search Results</h2>
              <table className="table">
                <thead>
                  <tr>
                    <th>Project</th>
                    <th>Downloads</th>
                    <th style={{ textAlign: 'right' }}>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {modResults.map((hit) => (
                    <tr key={hit.project_id}>
                      <td>
                        <div style={{ fontWeight: 600 }}>{hit.title}</div>
                        <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>{hit.description}</div>
                      </td>
                      <td className="mono tabular" style={{ fontSize: 11.5, color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>
                        {hit.downloads.toLocaleString()}
                      </td>
                      <td style={{ textAlign: 'right' }}>
                        <button
                          type="button"
                          className="btn btn-sm btn-primary"
                          disabled={installingModId === hit.project_id}
                          onClick={() => void handleInstallMod(hit)}
                        >
                          {installingModId === hit.project_id ? 'Installing…' : 'Install'}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <div>
            <h2 className="section-heading">Installed ({mods.length})</h2>
            {mods.length === 0 ? (
              <div className="empty-state">No {server.loader === 'paper' ? 'plugins' : 'mods'} installed yet.</div>
            ) : (
              <table className="table">
                <thead><tr><th>File</th><th>Status</th><th style={{ textAlign: 'right' }}>Actions</th></tr></thead>
                <tbody>
                  {mods.map((m) => (
                    <tr key={m.filename}>
                      <td className="mono" style={{ fontSize: 12 }}>{m.filename}</td>
                      <td>
                        <span className={`badge ${m.enabled ? 'badge-running' : ''}`}>
                          {m.enabled ? 'enabled' : 'disabled'}
                        </span>
                      </td>
                      <td style={{ textAlign: 'right' }}>
                        <div style={{ display: 'inline-flex', gap: 6 }}>
                          <button
                            type="button"
                            className="btn btn-sm"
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
                            {m.enabled ? 'Disable' : 'Enable'}
                          </button>
                          <button
                            type="button"
                            className="btn btn-sm btn-danger"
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
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}

      {tab === 'files' && <FilesPanel serverId={id} serverState={server.state} />}

      {tab === 'backups' && (
        <div>
          <div className="toolbar-row">
            <h2 className="section-heading" style={{ margin: 0 }}>Backups ({backups.length})</h2>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              style={{ marginLeft: 'auto' }}
              disabled={creatingBackup}
              onClick={async () => {
                setCreatingBackup(true);
                try {
                  await client.createBackup(id, 'manual');
                  const r = await client.listBackups(id);
                  setBackups(r.backups);
                  toast('Backup created', 'success');
                } catch (err) {
                  toast(`Backup failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
                } finally {
                  setCreatingBackup(false);
                }
              }}
            >
              {creatingBackup ? 'Creating…' : '+ Create Backup'}
            </button>
          </div>
          {backups.length === 0 ? (
            <div className="empty-state">No backups created yet.</div>
          ) : (
            <table className="table">
              <thead><tr><th>Created</th><th>Label</th><th>Size</th><th style={{ textAlign: 'right' }}>Actions</th></tr></thead>
              <tbody>
                {backups.map((b) => (
                  <tr key={b.id}>
                    <td className="tabular">{formatDateTime(b.created_at)}</td>
                    <td className="mono" style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{b.label ?? 'manual'}</td>
                    <td className="mono tabular" style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                      {(b.size_bytes / (1024 * 1024)).toFixed(2)} MB
                    </td>
                    <td style={{ textAlign: 'right' }}>
                      <div style={{ display: 'inline-flex', gap: 6 }}>
                        <a className="btn btn-sm btn-ghost" href={client.getBackupDownloadUrl(id, b.id)} download>
                          Download
                        </a>
                        <button type="button" className="btn btn-sm" onClick={() => setRestoreTarget(b)}>
                          Restore
                        </button>
                        <button type="button" className="btn btn-sm btn-danger" onClick={() => setDeleteBackupTarget(b)}>
                          Delete
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {tab === 'schedules' && (
        <div>
          <form
            className="toolbar-row"
            onSubmit={async (e) => {
              e.preventDefault();
              try {
                await client.createSchedule(id, {
                  cron: cron.trim(),
                  action: schedAction,
                  payload: schedAction === 'command' && schedPayload.trim() ? schedPayload.trim() : undefined,
                });
                const r = await client.listSchedules(id);
                setSchedules(r.schedules);
                setSchedPayload('');
                toast(`Scheduled ${schedAction} (${cron})`, 'success');
              } catch (err) {
                toast(`Schedule failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
              }
            }}
          >
            <input
              className="input mono"
              style={{ maxWidth: 160 }}
              value={cron}
              onChange={(e) => setCron(e.target.value)}
              placeholder="0 4 * * *"
              title="5-field cron expression (min hour dom mon dow)"
              required
            />
            <select className="select" style={{ maxWidth: 140 }} value={schedAction} onChange={(e) => setSchedAction(e.target.value as ScheduleAction)}>
              <option value="backup">backup</option>
              <option value="restart">restart</option>
              <option value="start">start</option>
              <option value="stop">stop</option>
              <option value="command">command</option>
            </select>
            {schedAction === 'command' && (
              <input
                className="input"
                style={{ flex: 1, minWidth: 180 }}
                value={schedPayload}
                onChange={(e) => setSchedPayload(e.target.value)}
                placeholder="say Server restarting in 5 minutes"
                required
              />
            )}
            <button className="btn btn-primary" type="submit">Add Schedule</button>
          </form>

          {schedules.length === 0 ? (
            <div className="empty-state">No automated schedules configured. Use standard 5-field cron expressions (e.g. <code className="mono">0 4 * * *</code> for daily at 04:00).</div>
          ) : (
            <table className="table">
              <thead><tr><th>Cron</th><th>Action</th><th>Last Run</th><th style={{ textAlign: 'right' }}>Actions</th></tr></thead>
              <tbody>
                {schedules.map((s) => (
                  <tr key={s.id}>
                    <td className="mono">{s.cron}</td>
                    <td className="mono" style={{ fontSize: 12 }}>
                      {s.action}{s.payload ? ` (${s.payload})` : ''}
                    </td>
                    <td className="tabular" style={{ color: 'var(--text-muted)', fontSize: 12 }}>
                      {formatDateTime(s.last_run_at)}
                    </td>
                    <td style={{ textAlign: 'right' }}>
                      <button
                        type="button"
                        className="btn btn-sm btn-danger"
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
          )}
        </div>
      )}

      {tab === 'settings' && (
        <div style={{ maxWidth: 780 }}>
          <div className="meta-row" style={{ marginBottom: 20 }}>
            <span className="meta-key">Server Directory</span>
            <code className="meta-val">{server.directory}</code>
          </div>

          <PropertiesPanel serverId={id} serverState={server.state} />

          <div className="section-block" style={{ borderTopColor: 'var(--status-danger-border)' }}>
            <h3 className="section-heading" style={{ color: 'var(--status-danger-text)' }}>Danger Zone</h3>
            <p style={{ fontSize: 12.5, color: 'var(--text-secondary)', margin: '0 0 12px' }}>
              {isManaged
                ? 'Permanently delete this server and all of its files on disk.'
                : 'Remove this imported server from Talos without deleting its files on disk.'}
            </p>
            <button type="button" className="btn btn-danger" onClick={() => setDeleteServerOpen(true)}>
              {deleteLabel}
            </button>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={Boolean(restoreTarget)}
        title="Restore backup?"
        message={`Restoring "${restoreTarget?.label ?? 'manual'}" (${formatDateTime(restoreTarget?.created_at)}) will overwrite current server files. Make sure the server is stopped first.`}
        confirmLabel="Restore Backup"
        danger
        busy={backupBusy}
        onConfirm={async () => {
          if (!restoreTarget) return;
          setBackupBusy(true);
          try {
            await client.restoreBackup(id, restoreTarget.id);
            toast('Backup restored', 'success');
            setRestoreTarget(null);
          } catch (err) {
            toast(`Restore failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
          } finally {
            setBackupBusy(false);
          }
        }}
        onCancel={() => setRestoreTarget(null)}
      />

      <ConfirmDialog
        open={Boolean(deleteBackupTarget)}
        title="Delete backup?"
        message={`Permanently delete backup from ${formatDateTime(deleteBackupTarget?.created_at)}?`}
        confirmLabel="Delete Backup"
        danger
        busy={backupBusy}
        onConfirm={async () => {
          if (!deleteBackupTarget) return;
          setBackupBusy(true);
          try {
            await client.deleteBackup(id, deleteBackupTarget.id);
            const r = await client.listBackups(id);
            setBackups(r.backups);
            toast('Backup deleted', 'success');
            setDeleteBackupTarget(null);
          } catch (err) {
            toast(`Delete backup failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
          } finally {
            setBackupBusy(false);
          }
        }}
        onCancel={() => setDeleteBackupTarget(null)}
      />

      <ConfirmDialog
        open={deleteServerOpen}
        title={`${deleteLabel}?`}
        message={
          isManaged
            ? `Permanently delete "${server.name}" and all of its files on disk? This cannot be undone.`
            : `Remove "${server.name}" from Talos? Your files on disk will remain untouched.`
        }
        confirmLabel={deleteLabel}
        danger
        busy={deletingServer}
        onConfirm={async () => {
          setDeletingServer(true);
          try {
            await client.deleteServer(id, isManaged);
            await refreshServers();
            toast(`${isManaged ? 'Deleted' : 'Removed'} "${server.name}"`, 'success');
            navigate('/');
          } catch (err) {
            toast(`${deleteLabel} failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
          } finally {
            setDeletingServer(false);
            setDeleteServerOpen(false);
          }
        }}
        onCancel={() => setDeleteServerOpen(false)}
      />
    </div>
  );
}

function SettingsPage() {
  const { client, disconnect, isDesktop, deviceId } = useTalos();
  const { toast } = useToast();
  const [info, setInfo] = useState<CoreInfo & { coreVersion?: string; javaCount?: number; dataDir?: string } | null>(null);
  const [config, setConfig] = useState<CoreConfig | null>(null);
  const [devices, setDevices] = useState<DeviceRecord[]>([]);
  const [pairRole, setPairRole] = useState<Role>('admin');
  const [pairPin, setPairPin] = useState<PairingStartResult | null>(null);
  const [generatingPin, setGeneratingPin] = useState(false);
  const [revokeTarget, setRevokeTarget] = useState<DeviceRecord | null>(null);
  const [revoking, setRevoking] = useState(false);

  const load = async () => {
    try {
      const [inf, cfg, dev] = await Promise.all([
        client.getInfo().catch(() => null),
        client.getConfig(),
        client.listDevices(),
      ]);
      setInfo(inf as (CoreInfo & { coreVersion?: string; javaCount?: number; dataDir?: string }) | null);
      setConfig(cfg);
      setDevices(dev.devices ?? []);
    } catch (err) {
      toast(`Failed to load settings: ${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  };

  useEffect(() => {
    void load();
  }, [client]);

  const handleGeneratePin = async () => {
    setGeneratingPin(true);
    try {
      const res = await client.startPairing(pairRole);
      setPairPin(res);
      toast(`Generated pairing PIN (${pairRole})`, 'success');
    } catch (err) {
      toast(`Failed to generate PIN: ${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setGeneratingPin(false);
    }
  };

  return (
    <div style={{ maxWidth: 760 }}>
      <div className="page-header">
        <div>
          <h1 className="page-title">Talos Settings</h1>
          <p className="page-subtitle">Host networking, paired devices, and daemon status.</p>
        </div>
      </div>

      {info && (
        <div className="meta-list" style={{ marginBottom: 20 }}>
          <div className="meta-row">
            <span className="meta-key">Core Version</span>
            <span className="meta-val">{info.coreVersion ?? info.version ?? '—'}</span>
          </div>
          <div className="meta-row">
            <span className="meta-key">Detected Java Runtimes</span>
            <span className="meta-val tabular">{info.javaCount ?? info.javaRuntimes?.length ?? '—'}</span>
          </div>
          {info.dataDir && (
            <div className="meta-row">
              <span className="meta-key">Data Directory</span>
              <span className="meta-val">{info.dataDir}</span>
            </div>
          )}
        </div>
      )}

      {config && (
        <div className="section-block">
          <h2 className="section-heading">LAN & Network</h2>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
            <div>
              <div className="mono" style={{ fontSize: 12.5 }}>
                LAN listener: {config.lanEnabled ? `ON (port ${config.lanPort})` : 'OFF (loopback only)'}
              </div>
              {config.restartRequired && (
                <div style={{ fontSize: 11.5, color: 'var(--status-warn)', marginTop: 4 }}>
                  Restart the Talos daemon for network listener changes to take effect.
                </div>
              )}
            </div>
            <button
              type="button"
              className="btn btn-primary"
              onClick={async () => {
                try {
                  const next = !config.lanEnabled;
                  const updated = await client.updateConfig({ lanEnabled: next });
                  setConfig(updated);
                  toast(
                    updated.restartRequired
                      ? `LAN listener ${next ? 'enabled' : 'disabled'} — restart daemon to apply`
                      : `LAN listener ${next ? 'enabled' : 'disabled'}`,
                    'success',
                  );
                } catch (err) {
                  toast(`Failed to toggle LAN: ${err instanceof Error ? err.message : String(err)}`, 'error');
                }
              }}
            >
              {config.lanEnabled ? 'Disable LAN' : 'Enable LAN'}
            </button>
          </div>
        </div>
      )}

      <div className="section-block">
        <h2 className="section-heading">Pair New Device</h2>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <select className="select" style={{ maxWidth: 160 }} value={pairRole} onChange={(e) => setPairRole(e.target.value as Role)}>
            <option value="admin">admin</option>
            <option value="moderator">moderator</option>
            <option value="player">player</option>
          </select>
          <button type="button" className="btn btn-primary" onClick={() => void handleGeneratePin()} disabled={generatingPin}>
            {generatingPin ? 'Generating…' : 'Generate 6-Digit PIN'}
          </button>
          {pairPin && (
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 10, marginLeft: 8 }}>
              <span className="mono tabular" style={{ fontSize: 18, fontWeight: 700, letterSpacing: '0.14em', color: 'var(--accent-soft)' }}>
                {pairPin.pin}
              </span>
              <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                expires {formatDateTime(pairPin.expiresAt)}
              </span>
            </div>
          )}
        </div>
      </div>

      <div className="section-block">
        <h2 className="section-heading">Paired Devices ({devices.length})</h2>
        {devices.length === 0 ? (
          <div className="empty-state">No paired devices.</div>
        ) : (
          <table className="table">
            <thead><tr><th>Name</th><th>ID</th><th>Role</th><th style={{ textAlign: 'right' }}>Actions</th></tr></thead>
            <tbody>
              {devices.map((d) => {
                const isYou = deviceId !== null && d.id === deviceId;
                return (
                  <tr key={d.id}>
                    <td>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                        <span>{d.name || '—'}</span>
                        {isYou && <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>(you)</span>}
                      </span>
                    </td>
                    <td className="mono" style={{ color: 'var(--text-muted)', fontSize: 11 }}>{d.id}</td>
                    <td className="mono" style={{ fontSize: 11.5 }}>{d.role}</td>
                    <td style={{ textAlign: 'right' }}>
                      <button type="button" className="btn btn-sm btn-danger" onClick={() => setRevokeTarget(d)}>
                        Revoke
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {!isDesktop && (
        <div className="section-block">
          <button
            type="button"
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

      <ConfirmDialog
        open={Boolean(revokeTarget)}
        title="Revoke device?"
        message={
          revokeTarget && deviceId !== null && revokeTarget.id === deviceId
            ? `You are revoking your current session ("${revokeTarget.name || revokeTarget.id}"). You will be signed out immediately.`
            : `Revoke access for "${revokeTarget?.name || revokeTarget?.id || ''}"?`
        }
        confirmLabel="Revoke Device"
        danger
        busy={revoking}
        onConfirm={async () => {
          if (!revokeTarget) return;
          setRevoking(true);
          try {
            await client.revokeDevice(revokeTarget.id);
            await load();
            toast(`Revoked device "${revokeTarget.name || revokeTarget.id}"`, 'success');
            setRevokeTarget(null);
          } catch (err) {
            toast(`Revoke failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
          } finally {
            setRevoking(false);
          }
        }}
        onCancel={() => setRevokeTarget(null)}
      />
    </div>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  const { servers } = useServers();
  const location = useLocation();
  const [navOpen, setNavOpen] = useState(false);

  useEffect(() => {
    setNavOpen(false);
  }, [location.pathname]);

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
        <div className="sidebar-brand">
          <span>TALOS</span>
          <button
            type="button"
            className="btn btn-sm btn-ghost sidebar-toggle"
            aria-expanded={navOpen}
            onClick={() => setNavOpen((v) => !v)}
          >
            {navOpen ? 'Close' : 'Menu'}
          </button>
        </div>

        <div className={`sidebar-body ${navOpen ? '' : 'sidebar-nav-collapsed'}`}>
          <div style={{ padding: '6px 0' }}>
            <Link className={isActive('/servers/new')} to="/servers/new">+ Add Server</Link>
            <Link className={isActive('/')} to="/">Servers</Link>
            {servers.length > 0 && (
              <div>
                {servers.map((s) => {
                  const target = `/servers/${s.id}/dashboard`;
                  const selected = location.pathname.startsWith(`/servers/${s.id}`);
                  return (
                    <Link
                      key={s.id}
                      to={target}
                      className={`sidebar-link sidebar-server-link ${selected ? 'active' : ''}`}
                    >
                      <span className="status-dot" style={{ background: stateDotColor(s.state) }} />
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.name}</span>
                    </Link>
                  );
                })}
              </div>
            )}
          </div>

          <div style={{ borderTop: '1px solid var(--border-hairline)', margin: '6px 14px' }} />

          {currentServerId && (
            <div style={{ padding: '4px 0' }}>
              <Link
                className={location.pathname === `/servers/${currentServerId}/dashboard` || location.pathname === `/servers/${currentServerId}` ? 'sidebar-link active' : 'sidebar-link'}
                to={`/servers/${currentServerId}/dashboard`}
              >
                Dashboard
              </Link>
              <Link className={isActive(`/servers/${currentServerId}/console`)} to={`/servers/${currentServerId}/console`}>Console</Link>
              <Link className={isActive(`/servers/${currentServerId}/players`)} to={`/servers/${currentServerId}/players`}>Players</Link>
              {contentLabel && (
                <Link className={isActive(`/servers/${currentServerId}/mods`)} to={`/servers/${currentServerId}/mods`}>{contentLabel}</Link>
              )}
              <Link className={isActive(`/servers/${currentServerId}/files`)} to={`/servers/${currentServerId}/files`}>Files</Link>
              <Link className={isActive(`/servers/${currentServerId}/backups`)} to={`/servers/${currentServerId}/backups`}>Backups</Link>
              <Link className={isActive(`/servers/${currentServerId}/schedules`)} to={`/servers/${currentServerId}/schedules`}>Schedules</Link>
              <Link className={isActive(`/servers/${currentServerId}/settings`)} to={`/servers/${currentServerId}/settings`}>Settings</Link>
            </div>
          )}

          <div style={{ marginTop: 'auto', borderTop: '1px solid var(--border-hairline)', padding: '6px 0' }}>
            <Link className={isActive('/settings')} to="/settings">Talos Settings</Link>
          </div>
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
