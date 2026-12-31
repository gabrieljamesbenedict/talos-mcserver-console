import React, { useEffect, useMemo, useRef, useState } from 'react';
import type {
  DatapackEntry,
  GameruleCategory,
  GameruleDef,
  ServerState,
  WorldDimension,
  WorldDimensionId,
  WorldInfo,
} from '@talos/sdk';
import { useTalos } from '../context/TalosContext';
import { useToast } from '../context/ToastContext';
import { ConfirmDialog, ModalShell } from './DialogModal';

type WorldTab = 'dimensions' | 'datapacks' | 'gamerules';

const GAMERULE_CATEGORIES: GameruleCategory[] = ['World', 'Gameplay', 'Mobs', 'Drops', 'Players'];

const WORLD_TYPE_OPTIONS = [
  { value: 'minecraft:normal', label: 'Default (normal)' },
  { value: 'minecraft:flat', label: 'Superflat' },
  { value: 'minecraft:large_biomes', label: 'Large Biomes' },
  { value: 'minecraft:amplified', label: 'Amplified' },
  { value: 'minecraft:single_biome_surface', label: 'Single Biome' },
];

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(2)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
}

function formatDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(d);
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const res = typeof reader.result === 'string' ? reader.result : '';
      const comma = res.indexOf(',');
      resolve(comma >= 0 ? res.slice(comma + 1) : res);
    };
    reader.onerror = () => reject(new Error('Failed to read selected file'));
    reader.readAsDataURL(file);
  });
}

function isLocalCoreUrl(url: string): boolean {
  try {
    const h = new URL(url).hostname;
    return h === '127.0.0.1' || h === 'localhost' || h === '::1';
  } catch {
    return false;
  }
}

export function WorldPanel({
  serverId,
  serverState,
  serverDirectory,
}: {
  serverId: string;
  serverState: ServerState;
  serverDirectory?: string;
}) {
  const { client, baseUrl, isDesktop } = useTalos();
  const { toast } = useToast();

  const [activeTab, setActiveTab] = useState<WorldTab>('dimensions');
  const [world, setWorld] = useState<WorldInfo | null>(null);
  const [loading, setLoading] = useState(true);

  // Dimension reset modal
  const [resetTarget, setResetTarget] = useState<WorldDimension | null>(null);
  const [resetConfirmText, setResetConfirmText] = useState('');
  const [resetBackupFirst, setResetBackupFirst] = useState(true);
  const [resetBusy, setResetBusy] = useState(false);

  // New world modal
  const [newWorldOpen, setNewWorldOpen] = useState(false);
  const [newLevelName, setNewLevelName] = useState('');
  const [newSeed, setNewSeed] = useState('');
  const [newWorldType, setNewWorldType] = useState('minecraft:normal');
  const [newWipeExisting, setNewWipeExisting] = useState(false);
  const [newBackupFirst, setNewBackupFirst] = useState(true);
  const [newWorldBusy, setNewWorldBusy] = useState(false);

  // Import world zip modal
  const [importOpen, setImportOpen] = useState(false);
  const [importFile, setImportFile] = useState<File | null>(null);
  const [importReplace, setImportReplace] = useState(false);
  const [importBusy, setImportBusy] = useState(false);

  // Datapacks
  const datapackInputRef = useRef<HTMLInputElement | null>(null);
  const [uploadingDatapack, setUploadingDatapack] = useState(false);
  const [reloadingDatapacks, setReloadingDatapacks] = useState(false);
  const [deleteDatapackTarget, setDeleteDatapackTarget] = useState<DatapackEntry | null>(null);
  const [deletingDatapack, setDeletingDatapack] = useState(false);

  // Gamerules
  const [gamerules, setGamerules] = useState<GameruleDef[]>([]);
  const [gamerulesLoading, setGamerulesLoading] = useState(false);
  const [gameruleQuery, setGameruleQuery] = useState('');
  const [gameruleCategory, setGameruleCategory] = useState<'ALL' | GameruleCategory>('ALL');
  const [gameruleDrafts, setGameruleDrafts] = useState<Record<string, boolean | string>>({});
  const [gameruleApplied, setGameruleApplied] = useState<Record<string, string>>({});
  const [applyingRule, setApplyingRule] = useState<string | null>(null);

  const isStopped = serverState === 'stopped' || serverState === 'crashed';
  const isRunning = serverState === 'running';
  const canOpenFolder = Boolean(serverDirectory) && (
    isDesktop ||
    isLocalCoreUrl(baseUrl) ||
    Boolean((window as { talosDesktop?: { openPath?: unknown } }).talosDesktop?.openPath)
  );

  const loadWorld = async () => {
    try {
      const info = await client.getWorld(serverId);
      setWorld(info);
    } catch (err) {
      toast(`Failed to load world info: ${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setLoading(false);
    }
  };

  const loadGamerules = async () => {
    setGamerulesLoading(true);
    try {
      const res = await client.getGamerules(serverId);
      setGamerules(res.gamerules ?? []);
      setGameruleDrafts((prev) => {
        const next = { ...prev };
        for (const r of res.gamerules ?? []) {
          if (next[r.name] === undefined) {
            next[r.name] = r.type === 'boolean' ? Boolean(r.defaultValue) : String(r.defaultValue);
          }
        }
        return next;
      });
    } catch (err) {
      toast(`Failed to load gamerules: ${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setGamerulesLoading(false);
    }
  };

  useEffect(() => {
    setLoading(true);
    setWorld(null);
    setGameruleApplied({});
    void loadWorld();
    void loadGamerules();
  }, [serverId, client]);

  const handleOpenWorldFolder = async () => {
    if (!serverDirectory) return;
    try {
      const desktopOpen = (window as { talosDesktop?: { openPath?: (p: string) => Promise<string> } }).talosDesktop?.openPath;
      if (isDesktop && desktopOpen) {
        const err = await desktopOpen(serverDirectory);
        if (err) toast(`Failed to open folder: ${err}`, 'error');
        return;
      }
      await client.openFolder(serverDirectory);
    } catch (err) {
      toast(`Failed to open folder: ${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  };

  const handleResetDimension = async () => {
    if (!resetTarget || resetBusy) return;
    setResetBusy(true);
    try {
      const res = await client.resetDimension(serverId, resetTarget.id, { backup: resetBackupFirst });
      toast(
        res.backupId
          ? `Reset ${resetTarget.label} (backup ${res.backupId} created)`
          : `Reset ${resetTarget.label}`,
        'success',
      );
      setResetTarget(null);
      setResetConfirmText('');
      await loadWorld();
    } catch (err) {
      toast(`Failed to reset ${resetTarget.label}: ${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setResetBusy(false);
    }
  };

  const handleCreateNewWorld = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newLevelName.trim();
    if (!trimmed || newWorldBusy) return;
    setNewWorldBusy(true);
    try {
      const res = await client.createNewWorld(serverId, {
        levelName: trimmed,
        seed: newSeed.trim(),
        worldType: newWorldType,
        wipeExisting: newWipeExisting,
        backup: newBackupFirst,
      });
      toast(`Switched active world to "${res.levelName}". Start the server to generate chunks.`, 'success');
      setNewWorldOpen(false);
      setNewLevelName('');
      setNewSeed('');
      setNewWipeExisting(false);
      await loadWorld();
    } catch (err) {
      toast(`Failed to create world: ${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setNewWorldBusy(false);
    }
  };

  const handleImportWorld = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!importFile || importBusy) return;
    setImportBusy(true);
    try {
      const contentBase64 = await readFileAsBase64(importFile);
      const res = await client.uploadWorldZip(serverId, {
        filename: importFile.name,
        contentBase64,
        replaceExisting: importReplace,
      });
      toast(`Imported world "${res.levelName}" (${res.extractedFiles} files)`, 'success');
      setImportOpen(false);
      setImportFile(null);
      setImportReplace(false);
      await loadWorld();
    } catch (err) {
      toast(`World import failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setImportBusy(false);
    }
  };

  const handleUploadDatapack = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setUploadingDatapack(true);
    try {
      const contentBase64 = await readFileAsBase64(file);
      const entry = await client.uploadDatapack(serverId, {
        filename: file.name,
        contentBase64,
      });
      toast(`Uploaded datapack "${entry.name}"${isRunning ? ' — click Reload to activate' : ''}`, 'success');
      await loadWorld();
    } catch (err) {
      toast(`Datapack upload failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setUploadingDatapack(false);
    }
  };

  const handleReloadDatapacks = async () => {
    if (!isRunning || reloadingDatapacks) return;
    setReloadingDatapacks(true);
    try {
      await client.reloadDatapacks(serverId);
      toast('Sent /reload to server', 'success');
    } catch (err) {
      toast(`Reload failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setReloadingDatapacks(false);
    }
  };

  const handleDeleteDatapack = async () => {
    if (!deleteDatapackTarget || deletingDatapack) return;
    setDeletingDatapack(true);
    try {
      await client.deleteDatapack(serverId, deleteDatapackTarget.name);
      toast(`Deleted datapack "${deleteDatapackTarget.name}"`, 'success');
      setDeleteDatapackTarget(null);
      await loadWorld();
    } catch (err) {
      toast(`Delete failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setDeletingDatapack(false);
    }
  };

  const handleApplyGamerule = async (rule: GameruleDef) => {
    if (!isRunning || applyingRule) return;
    const draft = gameruleDrafts[rule.name];
    const value = rule.type === 'boolean' ? Boolean(draft) : String(draft ?? rule.defaultValue).trim();
    setApplyingRule(rule.name);
    try {
      const res = await client.setGamerule(serverId, rule.name, value);
      setGameruleApplied((prev) => ({ ...prev, [rule.name]: res.value }));
      toast(`Applied gamerule ${res.name} = ${res.value}`, 'success');
    } catch (err) {
      toast(`Failed to apply ${rule.name}: ${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setApplyingRule(null);
    }
  };

  const filteredGamerules = useMemo(() => {
    const q = gameruleQuery.trim().toLowerCase();
    return gamerules.filter((r) => {
      if (gameruleCategory !== 'ALL' && r.category !== gameruleCategory) return false;
      if (q && !r.name.toLowerCase().includes(q) && !r.description.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [gamerules, gameruleCategory, gameruleQuery]);

  const groupedGamerules = useMemo(() => {
    const map = new Map<GameruleCategory, GameruleDef[]>();
    for (const r of filteredGamerules) {
      const list = map.get(r.category) ?? [];
      list.push(r);
      map.set(r.category, list);
    }
    return GAMERULE_CATEGORIES.filter((c) => map.has(c)).map((c) => ({
      category: c,
      rules: map.get(c)!,
    }));
  }, [filteredGamerules]);

  const tabs: Array<{ id: WorldTab; label: string; count?: number }> = [
    { id: 'dimensions', label: 'Dimensions', count: world?.dimensions.filter((d) => d.exists).length },
    { id: 'datapacks', label: 'Datapacks', count: world?.datapacks.length ?? 0 },
    { id: 'gamerules', label: 'Gamerules', count: gamerules.length },
  ];

  const expectedResetWord = (dim: WorldDimension | null) =>
    dim ? (dim.id === 'overworld' ? (world?.levelName || 'overworld') : dim.id) : '';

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
            {t.count !== undefined && (
              <span className="mono tabular" style={{ opacity: 0.75 }}>{t.count}</span>
            )}
          </button>
        ))}
        <button
          type="button"
          className="btn btn-sm"
          style={{ marginLeft: 'auto' }}
          onClick={() => {
            void loadWorld();
            if (activeTab === 'gamerules') void loadGamerules();
          }}
        >
          Refresh
        </button>
      </div>

      {loading && !world ? (
        <div className="empty-state">Loading world data…</div>
      ) : activeTab === 'dimensions' && world ? (
        <div>
          <div
            className="card"
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: 16,
              flexWrap: 'wrap',
              marginBottom: 16,
            }}
          >
            <div style={{ display: 'flex', gap: 24, flexWrap: 'wrap', alignItems: 'baseline' }}>
              <div>
                <div className="field-label" style={{ marginBottom: 2 }}>Active World</div>
                <div className="mono" style={{ fontSize: 13.5, fontWeight: 600, color: 'var(--text-primary)' }}>
                  {world.levelName}
                </div>
              </div>
              <div>
                <div className="field-label" style={{ marginBottom: 2 }}>Seed</div>
                <div className="mono tabular" style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                  {world.seed || 'random'}
                </div>
              </div>
              <div>
                <div className="field-label" style={{ marginBottom: 2 }}>World Type</div>
                <div className="mono" style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                  {world.worldType}
                </div>
              </div>
              <div>
                <div className="field-label" style={{ marginBottom: 2 }}>Total Disk</div>
                <div className="mono tabular" style={{ fontSize: 12.5, color: 'var(--accent-soft)' }}>
                  {formatBytes(world.totalSizeBytes)}
                </div>
              </div>
            </div>

            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="btn btn-sm btn-primary"
                disabled={!isStopped}
                title={isStopped ? 'Create or switch to a new world' : 'Stop the server first'}
                onClick={() => {
                  setNewLevelName(world.levelName);
                  setNewSeed('');
                  setNewWorldType(world.worldType || 'minecraft:normal');
                  setNewWipeExisting(false);
                  setNewBackupFirst(true);
                  setNewWorldOpen(true);
                }}
              >
                New World
              </button>
              <button
                type="button"
                className="btn btn-sm"
                disabled={!isStopped}
                title={isStopped ? 'Upload a world .zip archive' : 'Stop the server first'}
                onClick={() => {
                  setImportFile(null);
                  setImportReplace(false);
                  setImportOpen(true);
                }}
              >
                Import .zip
              </button>
              {canOpenFolder && (
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => void handleOpenWorldFolder()}
                >
                  Open Folder
                </button>
              )}
            </div>
          </div>

          {!isStopped && (
            <div
              className="card"
              style={{
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-muted)',
                fontSize: 12,
                marginBottom: 16,
                padding: '10px 14px',
              }}
            >
              Server is currently <span className="mono" style={{ color: 'var(--text-primary)' }}>{serverState}</span>. Stop the server to reset dimensions, create a new world, or import an archive.
            </div>
          )}

          <div className="grid-cards">
            {world.dimensions.map((dim) => (
              <div key={dim.id} className="card" style={{ display: 'grid', gap: 12 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  <div style={{ fontFamily: 'var(--font-display)', fontSize: 15, fontWeight: 700, color: 'var(--text-primary)' }}>
                    {dim.label}
                  </div>
                  <span className={`badge ${dim.exists ? 'badge-running' : ''}`}>
                    {dim.exists ? 'Generated' : 'Not Generated'}
                  </span>
                </div>

                <div style={{ display: 'grid', gap: 6, fontSize: 12 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}>
                    <span style={{ color: 'var(--text-muted)' }}>Path</span>
                    <span className="mono" style={{ color: 'var(--text-secondary)', textAlign: 'right', wordBreak: 'break-all' }}>
                      {dim.path}
                    </span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}>
                    <span style={{ color: 'var(--text-muted)' }}>Size</span>
                    <span className="mono tabular" style={{ color: 'var(--text-primary)' }}>
                      {dim.exists ? formatBytes(dim.sizeBytes) : '—'}
                    </span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}>
                    <span style={{ color: 'var(--text-muted)' }}>Last Modified</span>
                    <span className="tabular" style={{ color: 'var(--text-secondary)' }}>
                      {dim.exists ? formatDate(dim.updatedAt) : '—'}
                    </span>
                  </div>
                </div>

                <div style={{ display: 'flex', gap: 8, paddingTop: 4, borderTop: '1px solid var(--border-hairline)' }}>
                  {dim.exists ? (
                    <a
                      className="btn btn-sm"
                      href={client.getDimensionDownloadUrl(serverId, dim.id as WorldDimensionId)}
                      download
                    >
                      Download .zip
                    </a>
                  ) : (
                    <button type="button" className="btn btn-sm" disabled>
                      Download .zip
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-sm btn-danger"
                    style={{ marginLeft: 'auto' }}
                    disabled={!isStopped || !dim.exists}
                    title={!isStopped ? 'Stop the server to reset this dimension' : !dim.exists ? 'Dimension not generated' : `Reset ${dim.label}`}
                    onClick={() => {
                      setResetTarget(dim);
                      setResetConfirmText('');
                      setResetBackupFirst(true);
                    }}
                  >
                    Reset
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : activeTab === 'datapacks' && world ? (
        <div>
          <div className="toolbar-row">
            <input
              ref={datapackInputRef}
              type="file"
              accept=".zip"
              style={{ display: 'none' }}
              onChange={(e) => void handleUploadDatapack(e)}
            />
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={uploadingDatapack}
              onClick={() => datapackInputRef.current?.click()}
            >
              {uploadingDatapack ? 'Uploading…' : 'Upload .zip'}
            </button>
            <button
              type="button"
              className="btn btn-sm"
              disabled={!isRunning || reloadingDatapacks}
              title={isRunning ? 'Run /reload to apply datapack changes' : 'Start the server to reload datapacks'}
              onClick={() => void handleReloadDatapacks()}
            >
              {reloadingDatapacks ? 'Reloading…' : 'Reload'}
            </button>
            <span className="mono" style={{ marginLeft: 'auto', fontSize: 11.5, color: 'var(--text-muted)' }}>
              {world.levelName}/datapacks/
            </span>
          </div>

          {world.datapacks.length === 0 ? (
            <div className="empty-state">No datapacks installed in this world yet.</div>
          ) : (
            <table className="table">
              <thead>
                <tr>
                  <th>Datapack</th>
                  <th>Type</th>
                  <th>Size</th>
                  <th>Modified</th>
                  <th style={{ textAlign: 'right' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {world.datapacks.map((dp) => (
                  <tr key={dp.name}>
                    <td className="mono" style={{ fontSize: 12 }}>{dp.name}</td>
                    <td>
                      <span className="badge">{dp.type}</span>
                    </td>
                    <td className="mono tabular" style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                      {formatBytes(dp.sizeBytes)}
                    </td>
                    <td className="tabular" style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                      {formatDate(dp.updatedAt)}
                    </td>
                    <td style={{ textAlign: 'right' }}>
                      <button
                        type="button"
                        className="btn btn-sm btn-danger"
                        onClick={() => setDeleteDatapackTarget(dp)}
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
      ) : activeTab === 'gamerules' ? (
        <div>
          {!isRunning && (
            <div
              className="card"
              style={{
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-secondary)',
                fontSize: 12,
                marginBottom: 14,
                padding: '10px 14px',
              }}
            >
              Server is stopped. Gamerules are stored in binary <code className="mono">level.dat</code> and applied live via <code className="mono">/gamerule</code> while running so the world file is never corrupted. Start the server to apply changes.
            </div>
          )}

          <div className="toolbar-row" style={{ flexWrap: 'wrap' }}>
            <input
              className="input"
              style={{ maxWidth: 260 }}
              placeholder="Search gamerules…"
              value={gameruleQuery}
              onChange={(e) => setGameruleQuery(e.target.value)}
            />
            {(['ALL', ...GAMERULE_CATEGORIES] as const).map((cat) => (
              <button
                key={cat}
                type="button"
                className={`btn btn-sm ${gameruleCategory === cat ? 'btn-primary' : 'btn-ghost'}`}
                onClick={() => setGameruleCategory(cat)}
              >
                {cat === 'ALL' ? 'All' : cat}
              </button>
            ))}
          </div>

          {gamerulesLoading && gamerules.length === 0 ? (
            <div className="empty-state">Loading gamerules…</div>
          ) : groupedGamerules.length === 0 ? (
            <div className="empty-state">No gamerules match your filter.</div>
          ) : (
            <div style={{ display: 'grid', gap: 18 }}>
              {groupedGamerules.map(({ category, rules }) => (
                <div key={category} className="section-block" style={{ marginTop: 0, paddingTop: 14 }}>
                  <h3 className="section-heading" style={{ marginBottom: 10 }}>{category}</h3>
                  <div style={{ display: 'grid', gap: 8 }}>
                    {rules.map((rule) => {
                      const draft = gameruleDrafts[rule.name];
                      const applied = gameruleApplied[rule.name];
                      const busy = applyingRule === rule.name;
                      return (
                        <div
                          key={rule.name}
                          className="card"
                          style={{
                            padding: '10px 14px',
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            gap: 12,
                            flexWrap: 'wrap',
                          }}
                        >
                          <div style={{ minWidth: 220, flex: 1 }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                              <span className="mono" style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--text-primary)' }}>
                                {rule.name}
                              </span>
                              <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                                default: {String(rule.defaultValue)}
                              </span>
                              {applied !== undefined && (
                                <span className="badge badge-running mono" style={{ fontSize: 10 }}>
                                  sent: {applied}
                                </span>
                              )}
                            </div>
                            <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginTop: 2 }}>
                              {rule.description}
                            </div>
                          </div>

                          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                            {rule.type === 'boolean' ? (
                              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, cursor: 'pointer' }}>
                                <input
                                  type="checkbox"
                                  checked={Boolean(draft)}
                                  onChange={(e) =>
                                    setGameruleDrafts((prev) => ({ ...prev, [rule.name]: e.target.checked }))
                                  }
                                />
                                <span className="mono">{draft ? 'true' : 'false'}</span>
                              </label>
                            ) : (
                              <input
                                className="input mono tabular"
                                type="number"
                                step={1}
                                style={{ width: 92 }}
                                value={String(draft ?? rule.defaultValue)}
                                onChange={(e) =>
                                  setGameruleDrafts((prev) => ({ ...prev, [rule.name]: e.target.value }))
                                }
                              />
                            )}
                            <button
                              type="button"
                              className="btn btn-sm btn-primary"
                              disabled={!isRunning || busy}
                              onClick={() => void handleApplyGamerule(rule)}
                            >
                              {busy ? 'Sending…' : 'Apply'}
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : null}

      {/* Reset Dimension Modal */}
      <ModalShell
        open={Boolean(resetTarget)}
        title={`Reset ${resetTarget?.label ?? 'Dimension'}?`}
        subtitle={resetTarget?.path}
        busy={resetBusy}
        onClose={() => setResetTarget(null)}
        footer={
          <>
            <button type="button" className="btn" onClick={() => setResetTarget(null)} disabled={resetBusy}>
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-danger"
              disabled={resetBusy || resetConfirmText.trim() !== expectedResetWord(resetTarget)}
              onClick={() => void handleResetDimension()}
            >
              {resetBusy ? 'Resetting…' : 'Reset Dimension'}
            </button>
          </>
        }
      >
        <p style={{ fontSize: 12.5, color: 'var(--text-secondary)', marginTop: 0 }}>
          This permanently deletes <code className="mono">{resetTarget?.path}</code>. The server will regenerate this dimension fresh the next time it starts.
        </p>
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 12.5, marginBottom: 14, cursor: 'pointer' }}>
          <input
            type="checkbox"
            checked={resetBackupFirst}
            onChange={(e) => setResetBackupFirst(e.target.checked)}
            disabled={resetBusy}
          />
          <span>Create a full server backup first (recommended)</span>
        </label>
        <label style={{ display: 'block' }}>
          <span className="field-label">
            Type <code className="mono" style={{ color: 'var(--text-primary)' }}>{expectedResetWord(resetTarget)}</code> to confirm
          </span>
          <input
            className="input mono"
            value={resetConfirmText}
            onChange={(e) => setResetConfirmText(e.target.value)}
            placeholder={expectedResetWord(resetTarget)}
            disabled={resetBusy}
          />
        </label>
      </ModalShell>

      {/* New World Modal */}
      <ModalShell
        open={newWorldOpen}
        title="New World"
        subtitle="Updates server.properties (server must be stopped)"
        busy={newWorldBusy}
        onClose={() => setNewWorldOpen(false)}
        footer={
          <>
            <button type="button" className="btn" onClick={() => setNewWorldOpen(false)} disabled={newWorldBusy}>
              Cancel
            </button>
            <button
              type="submit"
              form="talos-new-world-form"
              className="btn btn-primary"
              disabled={newWorldBusy || !newLevelName.trim()}
            >
              {newWorldBusy ? 'Saving…' : 'Save World Settings'}
            </button>
          </>
        }
      >
        <form id="talos-new-world-form" onSubmit={handleCreateNewWorld} style={{ display: 'grid', gap: 12 }}>
          <label>
            <span className="field-label">World Name (level-name)</span>
            <input
              className="input mono"
              value={newLevelName}
              onChange={(e) => setNewLevelName(e.target.value)}
              placeholder="world"
              required
              disabled={newWorldBusy}
            />
          </label>
          <label>
            <span className="field-label">Seed (optional)</span>
            <input
              className="input mono"
              value={newSeed}
              onChange={(e) => setNewSeed(e.target.value)}
              placeholder="Leave blank for random seed"
              disabled={newWorldBusy}
            />
          </label>
          <label>
            <span className="field-label">World Type</span>
            <select
              className="select"
              value={newWorldType}
              onChange={(e) => setNewWorldType(e.target.value)}
              disabled={newWorldBusy}
            >
              {WORLD_TYPE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>{opt.label}</option>
              ))}
            </select>
          </label>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 12.5, cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={newWipeExisting}
              onChange={(e) => setNewWipeExisting(e.target.checked)}
              disabled={newWorldBusy}
            />
            <span>Wipe existing world folders if this name already exists</span>
          </label>
          {newWipeExisting && (
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 12.5, cursor: 'pointer', marginLeft: 20 }}>
              <input
                type="checkbox"
                checked={newBackupFirst}
                onChange={(e) => setNewBackupFirst(e.target.checked)}
                disabled={newWorldBusy}
              />
              <span>Create backup before wiping</span>
            </label>
          )}
        </form>
      </ModalShell>

      {/* Import World Modal */}
      <ModalShell
        open={importOpen}
        title="Import World (.zip)"
        subtitle={world ? `Target folder: ${world.levelName}/` : undefined}
        busy={importBusy}
        onClose={() => setImportOpen(false)}
        footer={
          <>
            <button type="button" className="btn" onClick={() => setImportOpen(false)} disabled={importBusy}>
              Cancel
            </button>
            <button
              type="submit"
              form="talos-import-world-form"
              className="btn btn-primary"
              disabled={importBusy || !importFile}
            >
              {importBusy ? 'Importing…' : 'Import Archive'}
            </button>
          </>
        }
      >
        <form id="talos-import-world-form" onSubmit={handleImportWorld} style={{ display: 'grid', gap: 12 }}>
          <p style={{ fontSize: 12.5, color: 'var(--text-secondary)', margin: 0 }}>
            Upload a <code className="mono">.zip</code> containing <code className="mono">level.dat</code> at the root or inside a single top-level folder.
          </p>
          <input
            className="input"
            type="file"
            accept=".zip"
            disabled={importBusy}
            onChange={(e) => setImportFile(e.target.files?.[0] ?? null)}
          />
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 12.5, cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={importReplace}
              onChange={(e) => setImportReplace(e.target.checked)}
              disabled={importBusy}
            />
            <span>Replace existing world folder if present</span>
          </label>
        </form>
      </ModalShell>

      {/* Delete Datapack Confirm */}
      <ConfirmDialog
        open={Boolean(deleteDatapackTarget)}
        title="Delete datapack?"
        message={`Permanently delete "${deleteDatapackTarget?.name ?? ''}" from ${world?.levelName ?? 'world'}/datapacks/?`}
        confirmLabel="Delete Datapack"
        danger
        busy={deletingDatapack}
        onConfirm={() => void handleDeleteDatapack()}
        onCancel={() => setDeleteDatapackTarget(null)}
      />
    </div>
  );
}
