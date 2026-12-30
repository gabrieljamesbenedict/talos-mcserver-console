import React, { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import type { CreateServerInput, ImportServerInput, JavaRuntimeInfo, SupportedLoader } from '@talos/sdk';
import { useTalos } from '../context/TalosContext';
import { useServers } from '../context/ServersContext';
import { useToast } from '../context/ToastContext';
import { HostFolderModal } from './HostFolderModal';

const LOADER_META: Record<
  SupportedLoader,
  { label: string; badge: string; summary: string; bullets: string[] }
> = {
  vanilla: {
    label: 'Vanilla',
    badge: 'Official',
    summary: 'Official Mojang server jar with zero modifications.',
    bullets: [
      'Pure vanilla gameplay and redstone mechanics',
      'Fastest updates on new Minecraft releases',
      'No built-in plugin or mod loader support',
    ],
  },
  paper: {
    label: 'Paper',
    badge: 'Plugins',
    summary: 'High-performance server via PaperMC Fill v3 API.',
    bullets: [
      'Drop-in support for Bukkit, Spigot, and Paper plugins',
      'Optimized chunk loading and entity ticking',
      'Recommended default for SMP and community servers',
    ],
  },
  fabric: {
    label: 'Fabric',
    badge: 'Mods',
    summary: 'Lightweight, modern modding toolchain for Minecraft.',
    bullets: [
      'Fast startup and low memory overhead',
      'Wide selection of performance and QoL mods on Modrinth',
      'Uses the official Fabric Server Launcher',
    ],
  },
  forge: {
    label: 'Forge',
    badge: 'Mods',
    summary: 'Classic modded ecosystem with automated installer.',
    bullets: [
      'Runs the Forge installer automatically during setup',
      'Generates run.bat and user_jvm_args.txt for modern versions',
      'Best for established Forge modpacks and legacy mods',
    ],
  },
  neoforge: {
    label: 'NeoForge',
    badge: 'Mods',
    summary: 'Modern community-maintained fork of Minecraft Forge.',
    bullets: [
      'Runs the NeoForge installer automatically during setup',
      'Generates run.bat and user_jvm_args.txt automatically',
      'Primary target for modern Forge-style modpacks (1.20.2+)',
    ],
  },
};

function folderBasename(dirPath: string): string {
  const cleaned = dirPath.replace(/[\\/]+$/, '');
  if (!cleaned) return '';
  const parts = cleaned.split(/[\\/]/);
  return parts[parts.length - 1] || '';
}

export function CreateServerPanel() {
  const { client, isDesktop } = useTalos();
  const { servers, refreshServers } = useServers();
  const { toast } = useToast();
  const navigate = useNavigate();

  const [flow, setFlow] = useState<'create' | 'import'>('create');
  const [name, setName] = useState('');
  const [loader, setLoader] = useState<SupportedLoader>('paper');
  const [mcVersion, setMcVersion] = useState('1.21.4');
  const [versionSearch, setVersionSearch] = useState('');
  const [includeSnapshots, setIncludeSnapshots] = useState(false);
  const [versions, setVersions] = useState<string[]>([]);
  const [latestVersion, setLatestVersion] = useState<string | null>(null);
  const [versionsLoading, setVersionsLoading] = useState(false);
  const [versionsError, setVersionsError] = useState<string | null>(null);

  const [port, setPort] = useState(25565);
  const [ramMinMb, setRamMinMb] = useState(1024);
  const [ramMaxMb, setRamMaxMb] = useState(2048);
  const [javaPath, setJavaPath] = useState('');
  const [jvmPreset, setJvmPreset] = useState<'default' | 'aikars'>('default');
  const [autoStart, setAutoStart] = useState(false);
  const [autoRestart, setAutoRestart] = useState(true);
  const [acceptEula, setAcceptEula] = useState(true);

  const [importDir, setImportDir] = useState('');
  const [importLoader, setImportLoader] = useState('');
  const [importMcVersion, setImportMcVersion] = useState('');
  const [importPort, setImportPort] = useState('');
  const [hostModalOpen, setHostModalOpen] = useState(false);

  const [javaRuntimes, setJavaRuntimes] = useState<JavaRuntimeInfo[]>([]);
  const [javaLoading, setJavaLoading] = useState(false);
  const [javaError, setJavaError] = useState<string | null>(null);

  const [submitting, setSubmitting] = useState(false);

  // Load detected Java runtimes on host
  useEffect(() => {
    let cancelled = false;
    setJavaLoading(true);
    setJavaError(null);
    client
      .listJavaRuntimes()
      .then((res) => {
        if (cancelled) return;
        setJavaRuntimes(res.runtimes ?? []);
      })
      .catch((err) => {
        if (cancelled) return;
        setJavaError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setJavaLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [client]);

  // Load live versions for the selected loader
  useEffect(() => {
    let cancelled = false;
    setVersionsLoading(true);
    setVersionsError(null);
    client
      .getLoaderVersions(loader, includeSnapshots)
      .then((res) => {
        if (cancelled) return;
        const list = res.versions ?? [];
        setVersions(list);
        setLatestVersion(res.latest ?? list[0] ?? null);
        setMcVersion((prev) => {
          if (list.length === 0) return prev;
          if (prev && list.includes(prev)) return prev;
          return res.latest ?? list[0];
        });
      })
      .catch((err) => {
        if (cancelled) return;
        setVersions([]);
        setLatestVersion(null);
        setVersionsError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setVersionsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [client, loader, includeSnapshots]);

  const filteredVersions = useMemo(() => {
    const q = versionSearch.trim().toLowerCase();
    const list = q ? versions.filter((v) => v.toLowerCase().includes(q)) : versions;
    return list.slice(0, 120);
  }, [versions, versionSearch]);

  const effectivePort = flow === 'create' ? port : importPort.trim() ? Number(importPort) : null;
  const conflictingServer = useMemo(() => {
    if (effectivePort == null || Number.isNaN(effectivePort)) return null;
    return servers.find((s) => s.port === effectivePort) ?? null;
  }, [servers, effectivePort]);

  const loaderInfo = LOADER_META[loader];
  const hasDesktopPicker =
    isDesktop &&
    typeof window !== 'undefined' &&
    typeof (window as { talosDesktop?: { pickDirectory?: () => Promise<string | null> } }).talosDesktop?.pickDirectory ===
      'function';

  const applySelectedDir = (dir: string) => {
    setImportDir(dir);
    setName((prev) => (prev.trim() ? prev : folderBasename(dir)));
  };

  const handleDesktopBrowse = async () => {
    const picker = (window as { talosDesktop?: { pickDirectory?: () => Promise<string | null> } }).talosDesktop
      ?.pickDirectory;
    if (!picker) return;
    try {
      const picked = await picker();
      if (picked) applySelectedDir(picked);
    } catch (err) {
      toast(`Failed to pick directory: ${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    if (!name.trim()) {
      toast('Server name is required', 'error');
      return;
    }
    if (!mcVersion.trim()) {
      toast('Minecraft version is required', 'error');
      return;
    }
    if (port < 1 || port > 65535) {
      toast('Port must be between 1 and 65535', 'error');
      return;
    }
    if (ramMaxMb < 512) {
      toast('Max RAM must be at least 512 MB', 'error');
      return;
    }
    if (ramMinMb < 256 || ramMinMb > ramMaxMb) {
      toast('Min RAM must be between 256 MB and Max RAM', 'error');
      return;
    }

    setSubmitting(true);
    try {
      const payload: CreateServerInput & {
        javaPath?: string;
        jvmPreset?: 'default' | 'aikars';
        autoStart?: boolean;
        autoRestart?: boolean;
      } = {
        name: name.trim(),
        loader,
        mcVersion: mcVersion.trim(),
        port,
        ramMinMb,
        ramMaxMb,
        acceptEula,
      };
      if (javaPath) payload.javaPath = javaPath;
      if (jvmPreset !== 'default') payload.jvmPreset = jvmPreset;
      if (autoStart) payload.autoStart = true;
      payload.autoRestart = autoRestart;

      const created = await client.createServer(payload);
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
    const dir = importDir.trim();
    if (!dir) {
      toast('Please select or enter a server directory', 'error');
      return;
    }
    const parsedPort = importPort.trim() ? Number(importPort) : undefined;
    if (parsedPort !== undefined && (Number.isNaN(parsedPort) || parsedPort < 1 || parsedPort > 65535)) {
      toast('Port must be between 1 and 65535', 'error');
      return;
    }

    setSubmitting(true);
    try {
      const payload: ImportServerInput = {
        name: name.trim() || folderBasename(dir) || 'Imported Server',
        directory: dir,
      };
      if (importLoader.trim()) payload.loader = importLoader.trim();
      if (importMcVersion.trim()) payload.mcVersion = importMcVersion.trim();
      if (parsedPort !== undefined) payload.port = parsedPort;

      const imported = await client.importServer(payload);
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
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Add Server</h1>
          <p className="page-subtitle">Download a managed server or attach an existing directory.</p>
        </div>
        <div className="segmented" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={flow === 'create'}
            className={flow === 'create' ? 'active' : ''}
            onClick={() => setFlow('create')}
          >
            Create New
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={flow === 'import'}
            className={flow === 'import' ? 'active' : ''}
            onClick={() => setFlow('import')}
          >
            Import Existing
          </button>
        </div>
      </div>

      <div className="add-server-grid">
        {/* Left column: Form */}
        <div>
          {flow === 'create' ? (
            <form onSubmit={handleCreate} style={{ display: 'grid', gap: 16 }}>
              <label>
                <span className="field-label">Server Name</span>
                <input
                  className="input"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  required
                  placeholder="smp-main"
                  disabled={submitting}
                />
              </label>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                <label>
                  <span className="field-label">Loader</span>
                  <select
                    className="select"
                    value={loader}
                    onChange={(e) => {
                      setLoader(e.target.value as SupportedLoader);
                      setVersionSearch('');
                    }}
                    disabled={submitting}
                  >
                    <option value="vanilla">Vanilla</option>
                    <option value="paper">Paper</option>
                    <option value="fabric">Fabric</option>
                    <option value="forge">Forge</option>
                    <option value="neoforge">NeoForge</option>
                  </select>
                </label>

                <label>
                  <span className="field-label">Selected Version</span>
                  <input
                    className="input"
                    value={mcVersion}
                    onChange={(e) => setMcVersion(e.target.value)}
                    required
                    placeholder="1.21.4"
                    disabled={submitting}
                  />
                </label>
              </div>

              {/* Live searchable Minecraft version picker */}
              <div className="card" style={{ padding: 12, display: 'grid', gap: 10 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
                  <span className="field-label" style={{ margin: 0 }}>
                    {loaderInfo.label} Versions
                    {versionsLoading ? ' — loading…' : versions.length > 0 ? ` (${versions.length})` : ''}
                  </span>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 11.5, color: 'var(--text-secondary)', cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={includeSnapshots}
                      onChange={(e) => setIncludeSnapshots(e.target.checked)}
                      disabled={submitting}
                    />
                    <span>Include snapshots</span>
                  </label>
                </div>

                <input
                  className="input"
                  value={versionSearch}
                  onChange={(e) => setVersionSearch(e.target.value)}
                  placeholder="Filter versions (e.g. 1.21, 1.20.4)…"
                  disabled={submitting || versionsLoading}
                />

                {versionsError ? (
                  <div style={{ fontSize: 12, color: 'var(--status-warn)' }}>
                    Could not load live versions ({versionsError}). Enter a version manually above.
                  </div>
                ) : versionsLoading ? (
                  <div style={{ fontSize: 12, color: 'var(--text-muted)', padding: '6px 0' }}>
                    Fetching available {loaderInfo.label} versions…
                  </div>
                ) : filteredVersions.length === 0 ? (
                  <div style={{ fontSize: 12, color: 'var(--text-muted)', padding: '6px 0' }}>
                    No matching versions found. You can still enter one manually above.
                  </div>
                ) : (
                  <div
                    style={{
                      display: 'flex',
                      flexWrap: 'wrap',
                      gap: 6,
                      maxHeight: 132,
                      overflowY: 'auto',
                      paddingRight: 2,
                    }}
                  >
                    {filteredVersions.map((v) => {
                      const active = mcVersion === v;
                      const isLatest = latestVersion === v;
                      return (
                        <button
                          key={v}
                          type="button"
                          className={`btn btn-sm mono ${active ? 'btn-primary' : 'btn-ghost'}`}
                          style={{
                            borderColor: active ? 'var(--accent)' : 'var(--border-hairline)',
                          }}
                          onClick={() => setMcVersion(v)}
                          disabled={submitting}
                        >
                          <span>{v}</span>
                          {isLatest && (
                            <span style={{ fontSize: 9.5, color: active ? 'var(--accent-soft)' : 'var(--text-muted)' }}>
                              latest
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                <label>
                  <span className="field-label">Port</span>
                  <input
                    className="input tabular"
                    type="number"
                    min={1}
                    max={65535}
                    value={port}
                    onChange={(e) => setPort(Number(e.target.value))}
                    disabled={submitting}
                  />
                  {conflictingServer && (
                    <span style={{ display: 'block', marginTop: 5, fontSize: 11.5, color: 'var(--status-warn)' }}>
                      Port {port} is already used by “{conflictingServer.name}”.
                    </span>
                  )}
                </label>

                <label>
                  <span className="field-label">Max RAM (MB)</span>
                  <input
                    className="input tabular"
                    type="number"
                    min={512}
                    max={65536}
                    step={256}
                    value={ramMaxMb}
                    onChange={(e) => setRamMaxMb(Number(e.target.value))}
                    disabled={submitting}
                  />
                </label>
              </div>

              <details className="card" style={{ padding: '10px 14px' }}>
                <summary
                  style={{
                    cursor: 'pointer',
                    fontSize: 12,
                    fontWeight: 600,
                    color: 'var(--text-secondary)',
                    userSelect: 'none',
                  }}
                >
                  Advanced Options
                </summary>
                <div style={{ display: 'grid', gap: 12, marginTop: 14 }}>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                    <label>
                      <span className="field-label">Min RAM (MB)</span>
                      <input
                        className="input tabular"
                        type="number"
                        min={256}
                        max={ramMaxMb}
                        step={256}
                        value={ramMinMb}
                        onChange={(e) => setRamMinMb(Number(e.target.value))}
                        disabled={submitting}
                      />
                    </label>
                    <label>
                      <span className="field-label">JVM Preset</span>
                      <select
                        className="select"
                        value={jvmPreset}
                        onChange={(e) => setJvmPreset(e.target.value as 'default' | 'aikars')}
                        disabled={submitting}
                      >
                        <option value="default">Default</option>
                        <option value="aikars">Aikar&apos;s Flags (G1GC)</option>
                      </select>
                    </label>
                  </div>

                  <label>
                    <span className="field-label">Java Runtime</span>
                    <select
                      className="select"
                      value={javaPath}
                      onChange={(e) => setJavaPath(e.target.value)}
                      disabled={submitting || javaLoading}
                    >
                      <option value="">Auto-select compatible Java</option>
                      {javaRuntimes.map((rt) => (
                        <option key={rt.path} value={rt.path}>
                          Java {rt.major} ({rt.version}) — {rt.vendor}
                        </option>
                      ))}
                    </select>
                  </label>

                  <div style={{ display: 'flex', gap: 18, flexWrap: 'wrap' }}>
                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 12.5, cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={autoStart}
                        onChange={(e) => setAutoStart(e.target.checked)}
                        disabled={submitting}
                      />
                      <span>Auto-start after install</span>
                    </label>
                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 12.5, cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={autoRestart}
                        onChange={(e) => setAutoRestart(e.target.checked)}
                        disabled={submitting}
                      />
                      <span>Auto-restart on crash</span>
                    </label>
                  </div>
                </div>
              </details>

              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 12.5, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={acceptEula}
                  onChange={(e) => setAcceptEula(e.target.checked)}
                  disabled={submitting}
                />
                <span>Accept the Minecraft EULA automatically</span>
              </label>

              <div style={{ display: 'flex', gap: 8, paddingTop: 4 }}>
                <button className="btn btn-primary" type="submit" disabled={submitting}>
                  {submitting ? 'Creating…' : 'Create & Download'}
                </button>
                <Link className="btn btn-ghost" to="/">
                  Cancel
                </Link>
              </div>
            </form>
          ) : (
            <form onSubmit={handleImport} style={{ display: 'grid', gap: 16 }}>
              <div>
                <span className="field-label">Server Directory</span>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <input
                    className="input"
                    value={importDir}
                    onChange={(e) => setImportDir(e.target.value)}
                    placeholder="C:\path\to\server"
                    required
                    disabled={submitting}
                  />
                  {hasDesktopPicker && (
                    <button
                      type="button"
                      className="btn"
                      onClick={() => void handleDesktopBrowse()}
                      disabled={submitting}
                    >
                      Browse…
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn"
                    onClick={() => setHostModalOpen(true)}
                    disabled={submitting}
                  >
                    Browse Host…
                  </button>
                </div>
              </div>

              <label>
                <span className="field-label">Display Name</span>
                <input
                  className="input"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Imported Server"
                  disabled={submitting}
                />
              </label>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 12 }}>
                <label>
                  <span className="field-label">Loader (optional)</span>
                  <select
                    className="select"
                    value={importLoader}
                    onChange={(e) => setImportLoader(e.target.value)}
                    disabled={submitting}
                  >
                    <option value="">Auto-detect</option>
                    <option value="vanilla">Vanilla</option>
                    <option value="paper">Paper</option>
                    <option value="fabric">Fabric</option>
                    <option value="forge">Forge</option>
                    <option value="neoforge">NeoForge</option>
                  </select>
                </label>

                <label>
                  <span className="field-label">MC Version (optional)</span>
                  <input
                    className="input"
                    value={importMcVersion}
                    onChange={(e) => setImportMcVersion(e.target.value)}
                    placeholder="Auto"
                    disabled={submitting}
                  />
                </label>

                <label>
                  <span className="field-label">Port (optional)</span>
                  <input
                    className="input tabular"
                    type="number"
                    min={1}
                    max={65535}
                    value={importPort}
                    onChange={(e) => setImportPort(e.target.value)}
                    placeholder="Auto"
                    disabled={submitting}
                  />
                </label>
              </div>

              {conflictingServer && effectivePort != null && (
                <div style={{ fontSize: 12, color: 'var(--status-warn)' }}>
                  Port {effectivePort} is already used by “{conflictingServer.name}”.
                </div>
              )}

              <div style={{ display: 'flex', gap: 8, paddingTop: 4 }}>
                <button className="btn btn-primary" type="submit" disabled={submitting}>
                  {submitting ? 'Importing…' : 'Import Server'}
                </button>
                <Link className="btn btn-ghost" to="/">
                  Cancel
                </Link>
              </div>
            </form>
          )}
        </div>

        {/* Right column: Summary & Host Info rail */}
        <aside style={{ display: 'grid', gap: 14 }}>
          <div className="card">
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 8 }}>
              <h2 className="section-heading" style={{ margin: 0 }}>
                {flow === 'create' ? `${loaderInfo.label} Notes` : 'Import Summary'}
              </h2>
              {flow === 'create' && <span className="badge">{loaderInfo.badge}</span>}
            </div>

            {flow === 'create' ? (
              <>
                <p style={{ margin: '0 0 10px', fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                  {loaderInfo.summary}
                </p>
                <ul style={{ margin: 0, paddingLeft: 16, display: 'grid', gap: 5, fontSize: 12, color: 'var(--text-muted)' }}>
                  {loaderInfo.bullets.map((b) => (
                    <li key={b}>{b}</li>
                  ))}
                </ul>

                <div className="section-block" style={{ marginTop: 14, paddingTop: 12 }}>
                  <div className="meta-list">
                    <div className="meta-row">
                      <span className="meta-key">Name</span>
                      <span className="meta-val">{name.trim() || '—'}</span>
                    </div>
                    <div className="meta-row">
                      <span className="meta-key">Target</span>
                      <span className="meta-val">
                        {loaderInfo.label} {mcVersion.trim() || '—'}
                      </span>
                    </div>
                    <div className="meta-row">
                      <span className="meta-key">Port</span>
                      <span className="meta-val" style={{ color: conflictingServer ? 'var(--status-warn)' : undefined }}>
                        {port}
                        {conflictingServer ? ' (conflict)' : ''}
                      </span>
                    </div>
                    <div className="meta-row">
                      <span className="meta-key">Memory</span>
                      <span className="meta-val">
                        {ramMinMb} – {ramMaxMb} MB
                      </span>
                    </div>
                  </div>
                </div>
              </>
            ) : (
              <div className="meta-list">
                <div className="meta-row">
                  <span className="meta-key">Directory</span>
                  <span className="meta-val">{importDir.trim() || 'Not selected'}</span>
                </div>
                <div className="meta-row">
                  <span className="meta-key">Name</span>
                  <span className="meta-val">
                    {name.trim() || folderBasename(importDir.trim()) || 'Imported Server'}
                  </span>
                </div>
                <div className="meta-row">
                  <span className="meta-key">Loader</span>
                  <span className="meta-val">{importLoader || 'Auto-detect'}</span>
                </div>
                <div className="meta-row">
                  <span className="meta-key">Port</span>
                  <span className="meta-val" style={{ color: conflictingServer ? 'var(--status-warn)' : undefined }}>
                    {importPort.trim() || 'Auto'}
                    {conflictingServer ? ' (conflict)' : ''}
                  </span>
                </div>
              </div>
            )}
          </div>

          <div className="card">
            <h2 className="section-heading" style={{ marginBottom: 10 }}>
              Host Java Runtimes
            </h2>
            {javaLoading ? (
              <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>Scanning host for Java…</div>
            ) : javaError ? (
              <div style={{ fontSize: 12, color: 'var(--status-warn)' }}>
                Failed to query Java runtimes: {javaError}
              </div>
            ) : javaRuntimes.length === 0 ? (
              <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                No Java runtimes detected. Install Java 21 for modern Minecraft versions.
              </div>
            ) : (
              <div style={{ display: 'grid', gap: 10 }}>
                {javaRuntimes.map((rt) => (
                  <div
                    key={rt.path}
                    style={{
                      paddingBottom: 8,
                      borderBottom: '1px solid var(--border-hairline)',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                      <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-primary)' }}>
                        Java {rt.major}
                      </span>
                      <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                        {rt.version} · {rt.vendor}
                      </span>
                    </div>
                    <div
                      className="mono"
                      style={{
                        fontSize: 10.5,
                        color: 'var(--text-muted)',
                        marginTop: 2,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                      title={rt.path}
                    >
                      {rt.path}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </aside>
      </div>

      <HostFolderModal
        open={hostModalOpen}
        initialPath={importDir}
        onSelect={(selected) => {
          applySelectedDir(selected);
          setHostModalOpen(false);
        }}
        onClose={() => setHostModalOpen(false)}
      />
    </div>
  );
}
