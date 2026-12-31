import React, { useEffect, useState } from 'react';
import type { CoreConfig, UpdateInfo } from '@talos/sdk';
import { useTalos } from '../context/TalosContext';
import { useToast } from '../context/ToastContext';
import { ConfirmDialog } from './DialogModal';
import type { DesktopUpdateInfo } from '../types/desktop';

export interface UpdatesPanelProps {
  config: CoreConfig | null;
  onPatchConfig: (patch: Partial<CoreConfig>, label: string) => Promise<void>;
}

function StatusPill({ status }: { status: UpdateInfo['status'] | DesktopUpdateInfo['status'] }) {
  if (status === 'up-to-date') {
    return <span className="badge badge-running">Up to date</span>;
  }
  if (status === 'update-available') {
    return (
      <span
        className="badge"
        style={{
          color: 'var(--accent-soft, #e0a96d)',
          borderColor: 'var(--accent, #b87c42)',
          background: 'rgba(184, 124, 66, 0.14)',
        }}
      >
        Update available
      </span>
    );
  }
  if (status === 'no-releases') {
    return <span className="badge">No releases yet</span>;
  }
  return (
    <span
      className="badge"
      style={{
        color: 'var(--status-danger-text, #f07b72)',
        borderColor: 'var(--status-danger-border, rgba(240, 123, 114, 0.4))',
        background: 'rgba(240, 123, 114, 0.1)',
      }}
    >
      Error
    </span>
  );
}

function formatCheckedAt(iso?: string): string {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleString();
  } catch {
    return iso;
  }
}

export function UpdatesPanel({ config, onPatchConfig }: UpdatesPanelProps) {
  const { client } = useTalos();
  const { toast } = useToast();

  const [coreInfo, setCoreInfo] = useState<UpdateInfo | null>(null);
  const [checkingCore, setCheckingCore] = useState(false);
  const [applyingCore, setApplyingCore] = useState(false);
  const [confirmCoreOpen, setConfirmCoreOpen] = useState(false);

  const hasDesktopUpdater = Boolean(window.talosDesktop?.checkDesktopUpdate);
  const [desktopInfo, setDesktopInfo] = useState<DesktopUpdateInfo | null>(null);
  const [checkingDesktop, setCheckingDesktop] = useState(false);
  const [installingDesktop, setInstallingDesktop] = useState(false);

  const loadCoreStatus = async (force = false) => {
    setCheckingCore(true);
    try {
      const info = force ? await client.checkForUpdates() : await client.getUpdateStatus(false);
      setCoreInfo(info);
      if (force) {
        if (info.status === 'update-available') {
          toast(`Update available: v${info.latestVersion}`, 'info');
        } else if (info.status === 'up-to-date') {
          toast(`Core is up to date (v${info.currentVersion})`, 'success');
        } else if (info.status === 'no-releases') {
          toast('No GitHub releases published yet', 'info');
        } else if (info.status === 'error') {
          toast(`Update check failed: ${info.error ?? 'Unknown error'}`, 'error');
        }
      }
    } catch (err) {
      toast(`Failed to check updates: ${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setCheckingCore(false);
    }
  };

  const checkDesktop = async (notify = false) => {
    const fn = window.talosDesktop?.checkDesktopUpdate;
    if (!fn) return;
    setCheckingDesktop(true);
    try {
      const info = await fn();
      setDesktopInfo(info);
      if (notify) {
        if (info.status === 'update-available') {
          toast(`Desktop update available: v${info.latestVersion}`, 'info');
        } else if (info.status === 'up-to-date') {
          toast(`Desktop client is up to date (v${info.currentVersion})`, 'success');
        } else if (info.status === 'no-releases') {
          toast('No GitHub releases published yet', 'info');
        } else if (info.status === 'error') {
          toast(`Desktop update check failed: ${info.error ?? 'Unknown error'}`, 'error');
        }
      }
    } catch (err) {
      toast(`Desktop update check failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setCheckingDesktop(false);
    }
  };

  useEffect(() => {
    if (config?.autoCheckUpdates !== false) {
      void loadCoreStatus(false);
      if (hasDesktopUpdater) void checkDesktop(false);
    }
  }, [client, hasDesktopUpdater]);

  const handleApplyCore = async () => {
    setApplyingCore(true);
    try {
      const res = await client.applyUpdate();
      toast(res.message, res.status === 'restarting' ? 'success' : 'info');
      setConfirmCoreOpen(false);
    } catch (err) {
      toast(`Core update failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setApplyingCore(false);
    }
  };

  const handleInstallDesktop = async () => {
    const fn = window.talosDesktop?.installDesktopUpdate;
    if (!fn) return;
    setInstallingDesktop(true);
    try {
      const res = await fn();
      toast(res.message, res.ok ? 'success' : 'warn');
    } catch (err) {
      toast(`Desktop update failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setInstallingDesktop(false);
    }
  };

  const openReleaseUrl = (url: string) => {
    if (window.talosDesktop?.openExternal) {
      void window.talosDesktop.openExternal(url);
    } else {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  };

  const notesPreview = coreInfo?.notes?.trim()
    ? coreInfo.notes.trim().slice(0, 360) + (coreInfo.notes.trim().length > 360 ? '…' : '')
    : '';

  return (
    <div className="section-block">
      <h2 className="section-heading">Updates</h2>

      <div style={{ display: 'grid', gap: 14 }}>
        {/* Core Updater Row */}
        <div
          style={{
            padding: '12px 14px',
            background: 'var(--bg-surface)',
            border: '1px solid var(--border-subtle, var(--border-hairline))',
            borderRadius: 6,
            display: 'grid',
            gap: 10,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
            <div style={{ display: 'grid', gap: 4 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <span style={{ fontWeight: 600, fontSize: 13 }}>Talos Core</span>
                <span className="mono tabular" style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                  v{coreInfo?.currentVersion ?? '—'}
                </span>
                {coreInfo && <StatusPill status={coreInfo.status} />}
                {coreInfo?.isDevMode && (
                  <span className="badge" style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                    dev mode
                  </span>
                )}
              </div>
              <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                {coreInfo?.status === 'update-available' && coreInfo.latestVersion
                  ? `Latest: v${coreInfo.latestVersion}${coreInfo.releaseName && coreInfo.releaseName !== `v${coreInfo.latestVersion}` ? ` — ${coreInfo.releaseName}` : ''}`
                  : coreInfo?.status === 'error'
                    ? coreInfo.error ?? 'Could not reach GitHub Releases'
                    : coreInfo?.checkedAt
                      ? `Last checked ${formatCheckedAt(coreInfo.checkedAt)}`
                      : 'Checks GitHub Releases for core, CLI, and Web UI updates.'}
              </div>
            </div>

            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => void loadCoreStatus(true)}
                disabled={checkingCore}
              >
                {checkingCore ? 'Checking…' : 'Check for Updates'}
              </button>
              {coreInfo?.status === 'update-available' && (
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  onClick={() => setConfirmCoreOpen(true)}
                  disabled={applyingCore}
                >
                  Update &amp; Restart Core
                </button>
              )}
              {coreInfo?.releaseUrl && (
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  onClick={() => openReleaseUrl(coreInfo.releaseUrl!)}
                >
                  Release Page ↗
                </button>
              )}
            </div>
          </div>

          {coreInfo?.status === 'update-available' && notesPreview && (
            <pre
              className="mono"
              style={{
                margin: 0,
                padding: '8px 10px',
                fontSize: 11.5,
                lineHeight: 1.45,
                color: 'var(--text-secondary)',
                background: 'rgba(0, 0, 0, 0.22)',
                border: '1px solid var(--border-hairline)',
                borderRadius: 4,
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-word',
              }}
            >
              {notesPreview}
            </pre>
          )}
        </div>

        {/* Desktop Client Updater Row (only in Electron) */}
        {hasDesktopUpdater && (
          <div
            style={{
              padding: '12px 14px',
              background: 'var(--bg-surface)',
              border: '1px solid var(--border-subtle, var(--border-hairline))',
              borderRadius: 6,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              flexWrap: 'wrap',
            }}
          >
            <div style={{ display: 'grid', gap: 4 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <span style={{ fontWeight: 600, fontSize: 13 }}>Desktop Client</span>
                <span className="mono tabular" style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                  v{desktopInfo?.currentVersion ?? '—'}
                </span>
                {desktopInfo && <StatusPill status={desktopInfo.status} />}
                {desktopInfo && !desktopInfo.isPackaged && (
                  <span className="badge" style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                    dev mode
                  </span>
                )}
              </div>
              <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                {desktopInfo?.status === 'update-available' && desktopInfo.latestVersion
                  ? `Latest: v${desktopInfo.latestVersion}${desktopInfo.matchedAsset ? ` (${desktopInfo.matchedAsset.name})` : ''}`
                  : desktopInfo?.status === 'error'
                    ? desktopInfo.error ?? 'Could not reach GitHub Releases'
                    : desktopInfo?.checkedAt
                      ? `Last checked ${formatCheckedAt(desktopInfo.checkedAt)}`
                      : 'Checks GitHub Releases for desktop app installers.'}
              </div>
            </div>

            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => void checkDesktop(true)}
                disabled={checkingDesktop}
              >
                {checkingDesktop ? 'Checking…' : 'Check Desktop Update'}
              </button>
              {desktopInfo?.status === 'update-available' && (
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  onClick={() => void handleInstallDesktop()}
                  disabled={installingDesktop}
                >
                  {installingDesktop ? 'Downloading…' : 'Download & Install'}
                </button>
              )}
              {desktopInfo?.releaseUrl && (
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  onClick={() => openReleaseUrl(desktopInfo.releaseUrl!)}
                >
                  Release Page ↗
                </button>
              )}
            </div>
          </div>
        )}

        {/* Auto-check toggle */}
        {config && (
          <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, cursor: 'pointer' }}>
            <span>
              <span style={{ fontWeight: 600, fontSize: 12.5, display: 'block' }}>Auto-check for updates</span>
              <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                Check GitHub Releases automatically when opening Talos Settings.
              </span>
            </span>
            <input
              type="checkbox"
              checked={config.autoCheckUpdates !== false}
              onChange={(e) =>
                void onPatchConfig(
                  { autoCheckUpdates: e.target.checked },
                  `Auto-check updates ${e.target.checked ? 'enabled' : 'disabled'}`,
                )
              }
            />
          </label>
        )}
      </div>

      <ConfirmDialog
        open={confirmCoreOpen}
        title={coreInfo?.isDevMode ? 'Core running in dev mode' : `Update Talos Core to v${coreInfo?.latestVersion ?? 'latest'}?`}
        message={
          coreInfo?.isDevMode
            ? 'Talos Core is currently running via Node.js in development mode. Self-replace is refused to protect your Node binary — pull the latest commits and rebuild instead.'
            : `Talos Core will download${coreInfo?.checksumAsset ? ', verify SHA-256,' : ''} replace the binary, and restart. Running Minecraft servers will be stopped during the restart.`
        }
        confirmLabel={coreInfo?.isDevMode ? 'Got it' : 'Update & Restart'}
        busy={applyingCore}
        onConfirm={async () => {
          if (coreInfo?.isDevMode) {
            setConfirmCoreOpen(false);
            return;
          }
          await handleApplyCore();
        }}
        onCancel={() => setConfirmCoreOpen(false)}
      />
    </div>
  );
}
