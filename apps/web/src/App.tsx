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
  StorageBreakdown,
  SupportedLoader,
  TelemetryHostInfo,
  TelemetryPayload,
} from '@talos/sdk';
import { useTalos } from './context/TalosContext';
import { useServers } from './context/ServersContext';
import { useToast } from './context/ToastContext';
import { PlayersPanel } from './components/PlayersPanel';
import { WorldPanel } from './components/WorldPanel';
import { FilesPanel } from './components/FilesPanel';
import { PropertiesPanel } from './components/PropertiesPanel';
import { ConfirmDialog } from './components/DialogModal';
import { CreateServerPanel } from './components/CreateServerPanel';
import { DashboardPanel } from './components/DashboardPanel';
import { SchedulesPanel } from './components/SchedulesPanel';
import { ResourcesPanel } from './components/ResourcesPanel';
import { UpdatesPanel } from './components/UpdatesPanel';

function isLocalCoreUrl(url: string): boolean {
  try {
    const h = new URL(url).hostname;
    return h === '127.0.0.1' || h === 'localhost' || h === '::1';
  } catch {
    return false;
  }
}

async function openLocalFolder(
  dirPath: string,
  isDesktop: boolean,
  baseUrl: string,
  client: { openFolder: (p: string) => Promise<{ ok: boolean; path: string }> },
  toast: (msg: string, type?: 'info' | 'success' | 'warn' | 'error') => void,
): Promise<void> {
  try {
    const desktopOpen = (window as { talosDesktop?: { openPath?: (p: string) => Promise<string> } }).talosDesktop?.openPath;
    if (isDesktop && desktopOpen) {
      const err = await desktopOpen(dirPath);
      if (err) toast(`Failed to open folder: ${err}`, 'error');
      return;
    }
    if (isLocalCoreUrl(baseUrl)) {
      await client.openFolder(dirPath);
      return;
    }
    toast('Open Folder is only available on the host machine.', 'warn');
  } catch (err) {
    toast(`Failed to open folder: ${err instanceof Error ? err.message : String(err)}`, 'error');
  }
}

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
  const [telemetryHistory, setTelemetryHistory] = useState<{
    cpu: number[];
    ram: number[];
    gpu: number[];
  }>({ cpu: [], ram: [], gpu: [] });
  const [hostInfo, setHostInfo] = useState<TelemetryHostInfo | null>(null);
  const [serverPid, setServerPid] = useState<number | null>(null);
  const [storageBreakdown, setStorageBreakdown] = useState<StorageBreakdown | null>(null);
  const modsUiEnabled = import.meta.env.DEV;
  const validTabs = modsUiEnabled
    ? (['dashboard', 'console', 'players', 'world', 'resources', 'mods', 'files', 'backups', 'schedules', 'settings'] as const)
    : (['dashboard', 'console', 'players', 'world', 'resources', 'files', 'backups', 'schedules', 'settings'] as const);
  type TabName = 'dashboard' | 'console' | 'players' | 'world' | 'resources' | 'mods' | 'files' | 'backups' | 'schedules' | 'settings';
  const tab: TabName = (validTabs as readonly string[]).includes(rawTab ?? 'dashboard')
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
    try {
      const snap = await client.getTelemetry(id);
      setHostInfo(snap.host ?? null);
      setServerPid(snap.pid ?? null);
      setStorageBreakdown(snap.storage ?? null);
      if (snap.latest) setTelemetry(snap.latest);
      if (Array.isArray(snap.history) && snap.history.length > 0) {
        setTelemetryHistory({
          cpu: snap.history
            .map((h) => h.cpuPercent)
            .filter((v): v is number => v != null && Number.isFinite(v))
            .slice(-120),
          ram: snap.history
            .map((h) => h.ramUsedMb)
            .filter((v): v is number => v != null && Number.isFinite(v))
            .slice(-120),
          gpu: snap.history
            .map((h) => h.gpuPercent)
            .filter((v): v is number => v != null && Number.isFinite(v))
            .slice(-120),
        });
      }
    } catch {
      // Telemetry snapshot is optional while booting
    }
  };

  useEffect(() => {
    setServer(null);
    setTelemetry(null);
    setTelemetryHistory({ cpu: [], ram: [], gpu: [] });
    setHostInfo(null);
    setServerPid(null);
    setStorageBreakdown(null);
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
        if (payload) {
          setTelemetry(payload);
          if (payload.host) setHostInfo(payload.host);
          if (payload.pid !== undefined) setServerPid(payload.pid ?? null);
          if (payload.storage) setStorageBreakdown(payload.storage);
          setTelemetryHistory((prev) => ({
            cpu:
              payload.cpuPercent != null && Number.isFinite(payload.cpuPercent)
                ? [...prev.cpu.slice(-119), payload.cpuPercent]
                : prev.cpu,
            ram:
              payload.ramUsedMb != null && Number.isFinite(payload.ramUsedMb)
                ? [...prev.ram.slice(-119), payload.ramUsedMb]
                : prev.ram,
            gpu:
              payload.gpuPercent != null && Number.isFinite(payload.gpuPercent)
                ? [...prev.gpu.slice(-119), payload.gpuPercent]
                : prev.gpu,
          }));
        }
      } else if (msg.type === 'server.state') {
        const payload = msg.payload as ServerStatePayload | undefined;
        const nextState = payload?.state;
        if (nextState) {
          setServer((prev) => (prev ? { ...prev, state: nextState } : prev));
          updateServerState(id, nextState);
          if (nextState === 'stopped' || nextState === 'crashed' || nextState === 'downloading') {
            setTelemetry(null);
            setTelemetryHistory({ cpu: [], ram: [], gpu: [] });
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
    if (modsUiEnabled && tab === 'mods') void client.listInstalledMods(id).then((r) => setMods(r.mods ?? []));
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
        <DashboardPanel
          server={server}
          telemetry={telemetry}
          recentLogs={logs}
          onOpenConsole={() => navigate(`/servers/${id}/console`)}
          onOpenResources={() => navigate(`/servers/${id}/resources`)}
        />
      )}

      {tab === 'resources' && (
        <ResourcesPanel
          server={server}
          telemetry={telemetry}
          history={telemetryHistory}
          host={hostInfo}
          pid={serverPid}
          storage={storageBreakdown}
          onOpenFiles={() => navigate(`/servers/${id}/files`)}
        />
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

      {tab === 'world' && (
        <WorldPanel serverId={id} serverState={server.state} serverDirectory={server.directory} />
      )}

      {modsUiEnabled && tab === 'mods' && (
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

      {tab === 'schedules' && <SchedulesPanel serverId={id} />}

      {tab === 'settings' && (() => {
        const canDelete = !['running', 'starting', 'stopping', 'downloading'].includes(server.state);
        const canOpenFolder = isLocalCoreUrl(baseUrl) || Boolean((window as { talosDesktop?: { openPath?: unknown } }).talosDesktop?.openPath);
        return (
          <div style={{ maxWidth: 820 }}>
            <div className="meta-row" style={{ marginBottom: 20, alignItems: 'center' }}>
              <span className="meta-key">Server Directory</span>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                <code className="meta-val" style={{ wordBreak: 'break-all' }}>{server.directory}</code>
                {canOpenFolder && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => void openLocalFolder(server.directory, false, baseUrl, client, toast)}
                  >
                    Open Folder
                  </button>
                )}
              </div>
            </div>

            <PropertiesPanel serverId={id} serverState={server.state} />

            <div className="section-block" style={{ borderTopColor: 'var(--status-danger-border)' }}>
              <h3 className="section-heading" style={{ color: 'var(--status-danger-text)' }}>Danger Zone</h3>
              <p style={{ fontSize: 12.5, color: 'var(--text-secondary)', margin: '0 0 12px' }}>
                {isManaged
                  ? 'Permanently delete this server and all of its files on disk.'
                  : 'Remove this imported server from Talos without deleting its files on disk.'}
              </p>
              <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn btn-danger"
                  disabled={!canDelete}
                  onClick={() => setDeleteServerOpen(true)}
                >
                  {deleteLabel}
                </button>
                {!canDelete && (
                  <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                    Stop the server before deleting it.
                  </span>
                )}
              </div>
            </div>
          </div>
        );
      })()}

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
  const { client, disconnect, isDesktop, deviceId, baseUrl } = useTalos();
  const { toast } = useToast();
  const [info, setInfo] = useState<CoreInfo | null>(null);
  const [config, setConfig] = useState<CoreConfig | null>(null);
  const [portDraft, setPortDraft] = useState('25580');
  const [devices, setDevices] = useState<DeviceRecord[]>([]);
  const [javaOpen, setJavaOpen] = useState(false);
  const [javaRuntimes, setJavaRuntimes] = useState<Array<{ path: string; version: string; major: number; vendor: string }> | null>(null);
  const [javaLoading, setJavaLoading] = useState(false);
  const [pairRole, setPairRole] = useState<Role>('admin');
  const [pairPin, setPairPin] = useState<PairingStartResult | null>(null);
  const [generatingPin, setGeneratingPin] = useState(false);
  const [revokeTarget, setRevokeTarget] = useState<DeviceRecord | null>(null);
  const [revoking, setRevoking] = useState(false);
  const [updatingRoleId, setUpdatingRoleId] = useState<string | null>(null);

  const canOpenFolder = isDesktop || isLocalCoreUrl(baseUrl);

  const load = async () => {
    try {
      const [inf, cfg, dev] = await Promise.all([
        client.getInfo().catch(() => null),
        client.getConfig(),
        client.listDevices(),
      ]);
      setInfo(inf);
      setConfig(cfg);
      setPortDraft(String(cfg.lanPort));
      setDevices(dev.devices ?? []);
    } catch (err) {
      toast(`Failed to load settings: ${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  };

  useEffect(() => {
    void load();
  }, [client]);

  const toggleJavaList = async () => {
    const next = !javaOpen;
    setJavaOpen(next);
    if (next && javaRuntimes === null) {
      setJavaLoading(true);
      try {
        const res = await client.listJavaRuntimes();
        setJavaRuntimes(res.runtimes ?? []);
      } catch (err) {
        toast(`Failed to load Java runtimes: ${err instanceof Error ? err.message : String(err)}`, 'error');
      } finally {
        setJavaLoading(false);
      }
    }
  };

  const patchConfig = async (patch: Partial<CoreConfig>, label: string) => {
    try {
      const updated = await client.updateConfig(patch);
      setConfig(updated);
      setPortDraft(String(updated.lanPort));
      toast(
        updated.restartRequired ? `${label} — restart daemon to apply` : label,
        'success',
      );
    } catch (err) {
      toast(`Failed to update config: ${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  };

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
    <div style={{ maxWidth: 820 }}>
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
          <div className="meta-row" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
              <span className="meta-key">Detected Java Runtimes</span>
              <button
                type="button"
                className="btn btn-sm btn-ghost mono tabular"
                style={{ padding: '2px 6px' }}
                onClick={() => void toggleJavaList()}
              >
                {info.javaCount ?? info.javaRuntimes?.length ?? javaRuntimes?.length ?? '—'} {javaOpen ? '▾' : '▸'}
              </button>
            </div>
            {javaOpen && (
              <div className="card" style={{ padding: '10px 12px' }}>
                {javaLoading ? (
                  <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>Scanning Java runtimes…</div>
                ) : !javaRuntimes || javaRuntimes.length === 0 ? (
                  <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>No Java runtimes detected.</div>
                ) : (
                  <div style={{ display: 'grid', gap: 8 }}>
                    {javaRuntimes.map((rt) => (
                      <div key={rt.path} style={{ display: 'grid', gap: 2, paddingBottom: 6, borderBottom: '1px solid var(--border-hairline)' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 12 }}>
                          <span className="mono" style={{ color: 'var(--text-primary)' }}>Java {rt.version}</span>
                          <span style={{ color: 'var(--text-muted)' }}>{rt.vendor}</span>
                        </div>
                        <div className="mono" style={{ fontSize: 11, color: 'var(--text-secondary)', wordBreak: 'break-all' }}>{rt.path}</div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
          {info.dataDir && (
            <div className="meta-row" style={{ alignItems: 'center' }}>
              <span className="meta-key">Data Directory</span>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                <span className="meta-val">{info.dataDir}</span>
                {canOpenFolder && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => void openLocalFolder(info.dataDir!, isDesktop, baseUrl, client, toast)}
                  >
                    Open Folder
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {config && (
        <div className="section-block">
          <h2 className="section-heading">LAN & Network</h2>
          {config.restartRequired && (
            <div style={{ fontSize: 11.5, color: 'var(--status-warn)', marginBottom: 12 }}>
              Restart the Talos daemon for network listener changes to take effect.
            </div>
          )}
          <div style={{ display: 'grid', gap: 14 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
              <div>
                <div style={{ fontWeight: 600, fontSize: 12.5 }}>LAN Listener</div>
                <div className="mono" style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                  {config.lanEnabled ? `ON (0.0.0.0:${config.lanPort})` : 'OFF (127.0.0.1 loopback only)'}
                </div>
              </div>
              <button
                type="button"
                className={`btn ${config.lanEnabled ? '' : 'btn-primary'}`}
                onClick={() => void patchConfig({ lanEnabled: !config.lanEnabled }, `LAN listener ${!config.lanEnabled ? 'enabled' : 'disabled'}`)}
              >
                {config.lanEnabled ? 'Disable LAN' : 'Enable LAN'}
              </button>
            </div>

            <form
              style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}
              onSubmit={(e) => {
                e.preventDefault();
                const parsed = Number(portDraft);
                if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
                  toast('LAN port must be between 1 and 65535', 'error');
                  return;
                }
                void patchConfig({ lanPort: parsed }, `Updated LAN port to ${parsed}`);
              }}
            >
              <label className="field-label" style={{ margin: 0 }}>LAN Port</label>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <input
                  className="input mono tabular"
                  style={{ width: 110 }}
                  type="number"
                  min={1}
                  max={65535}
                  value={portDraft}
                  onChange={(e) => setPortDraft(e.target.value)}
                />
                <button type="submit" className="btn btn-sm" disabled={Number(portDraft) === config.lanPort}>
                  Save Port
                </button>
              </div>
            </form>

            <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, cursor: 'pointer' }}>
              <span>
                <span style={{ fontWeight: 600, fontSize: 12.5, display: 'block' }}>Serve Web UI</span>
                <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>Host the Talos browser dashboard from this daemon.</span>
              </span>
              <input
                type="checkbox"
                checked={config.serveWebUi}
                onChange={(e) => void patchConfig({ serveWebUi: e.target.checked }, `Web UI serving ${e.target.checked ? 'enabled' : 'disabled'}`)}
              />
            </label>

            <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, cursor: 'pointer' }}>
              <span>
                <span style={{ fontWeight: 600, fontSize: 12.5, display: 'block' }}>UPnP Port Mapping</span>
                <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>Attempt automatic router port forwarding when enabled.</span>
              </span>
              <input
                type="checkbox"
                checked={config.upnpEnabled}
                onChange={(e) => void patchConfig({ upnpEnabled: e.target.checked }, `UPnP ${e.target.checked ? 'enabled' : 'disabled'}`)}
              />
            </label>
          </div>
        </div>
      )}

      <UpdatesPanel config={config} onPatchConfig={patchConfig} />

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
                    <td>
                      <select
                        className="select mono"
                        style={{ maxWidth: 130, padding: '4px 8px', fontSize: 11.5 }}
                        value={d.role}
                        disabled={updatingRoleId === d.id}
                        onChange={async (e) => {
                          const nextRole = e.target.value as Role;
                          setUpdatingRoleId(d.id);
                          try {
                            await client.updateDeviceRole(d.id, nextRole);
                            setDevices((prev) => prev.map((item) => (item.id === d.id ? { ...item, role: nextRole } : item)));
                            toast(`Updated "${d.name || d.id}" role to ${nextRole}`, 'success');
                          } catch (err) {
                            toast(`Failed to update role: ${err instanceof Error ? err.message : String(err)}`, 'error');
                          } finally {
                            setUpdatingRoleId(null);
                          }
                        }}
                      >
                        <option value="admin">admin</option>
                        <option value="moderator">moderator</option>
                        <option value="player">player</option>
                      </select>
                    </td>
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
          <h2 className="section-heading">Session</h2>
          <p style={{ fontSize: 12.5, color: 'var(--text-secondary)', margin: '0 0 12px' }}>
            Sign this browser out and remove its stored pairing token.
          </p>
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
  const contentLabel = !import.meta.env.DEV
    ? null
    : currentServer?.loader === 'paper'
      ? 'Plugins'
      : ['fabric', 'forge', 'neoforge'].includes(currentServer?.loader ?? '')
        ? 'Mods'
        : null;
  const isActive = (p: string) => (location.pathname === p ? 'sidebar-link active' : 'sidebar-link');

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="sidebar-brand">
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, lineHeight: 1 }}>
            <svg
              viewBox="0 0 32 32"
              width="18"
              height="18"
              aria-hidden="true"
              style={{ flexShrink: 0, display: 'block' }}
            >
              <polygon points="10.5,2 21.5,2 30,10.5 30,21.5 21.5,30 10.5,30 2,21.5 2,10.5" fill="var(--accent)" />
              <path d="M8.5 10h15v4H18v10.5h-4V14H8.5z" fill="var(--bg-base, #141210)" />
            </svg>
            <span style={{ display: 'block', lineHeight: 1, marginTop: 1, whiteSpace: 'nowrap' }}>Talos Console</span>
          </span>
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
              <Link className={isActive(`/servers/${currentServerId}/resources`)} to={`/servers/${currentServerId}/resources`}>Resources</Link>
              <Link className={isActive(`/servers/${currentServerId}/console`)} to={`/servers/${currentServerId}/console`}>Console</Link>
              <Link className={isActive(`/servers/${currentServerId}/players`)} to={`/servers/${currentServerId}/players`}>Players</Link>
              <Link className={isActive(`/servers/${currentServerId}/world`)} to={`/servers/${currentServerId}/world`}>World</Link>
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
                <Route path="/servers/new" element={<CreateServerPanel />} />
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
