import React, { useCallback, useEffect, useState } from 'react';
import type { DirectoryListing } from '@talos/sdk';
import { useTalos } from '../context/TalosContext';

export interface HostFolderModalProps {
  open: boolean;
  initialPath?: string;
  onSelect: (dirPath: string) => void;
  onClose: () => void;
}

export function HostFolderModal({ open, initialPath = '', onSelect, onClose }: HostFolderModalProps) {
  const { client } = useTalos();
  const [listing, setListing] = useState<DirectoryListing | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadPath = useCallback(
    async (targetPath: string) => {
      setLoading(true);
      setError(null);
      try {
        const res = await client.listDirectories(targetPath);
        setListing(res);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setLoading(false);
      }
    },
    [client],
  );

  useEffect(() => {
    if (!open) return;
    void loadPath(initialPath.trim());
  }, [open, initialPath, loadPath]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const currentPath = listing?.currentPath ?? '';
  const canGoUp = listing?.parentPath !== null && listing?.parentPath !== undefined;

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="host-folder-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal-dialog modal-dialog-md">
        <div className="modal-header">
          <div style={{ minWidth: 0 }}>
            <h3 id="host-folder-modal-title" className="modal-title" style={{ margin: 0 }}>
              Browse Host Folders
            </h3>
          </div>
          <button type="button" className="btn btn-sm btn-ghost" onClick={onClose} aria-label="Close">
            Close
          </button>
        </div>

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            padding: '10px 18px',
            borderBottom: '1px solid var(--border-hairline)',
            background: 'var(--bg-base)',
          }}
        >
          <button
            type="button"
            className="btn btn-sm"
            disabled={loading || !canGoUp}
            onClick={() => void loadPath(listing?.parentPath ?? '')}
          >
            Up
          </button>
          <div
            className="mono"
            style={{
              flex: 1,
              minWidth: 0,
              fontSize: 12,
              color: currentPath ? 'var(--text-primary)' : 'var(--text-muted)',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
            title={currentPath || 'Drives / Root'}
          >
            {currentPath || 'Drives / Root'}
          </div>
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            disabled={loading}
            onClick={() => void loadPath(currentPath)}
          >
            Refresh
          </button>
        </div>

        <div className="modal-scroll-body">
          {loading && !listing ? (
            <div style={{ padding: '24px 0', textAlign: 'center', color: 'var(--text-muted)', fontSize: 12.5 }}>
              Loading directories…
            </div>
          ) : error ? (
            <div style={{ display: 'grid', gap: 10 }}>
              <div
                style={{
                  padding: '10px 12px',
                  borderRadius: 'var(--radius-sm)',
                  border: '1px solid var(--status-danger-border)',
                  background: 'var(--status-danger-bg)',
                  color: 'var(--status-danger-text)',
                  fontSize: 12,
                }}
              >
                {error}
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button type="button" className="btn btn-sm" onClick={() => void loadPath('')}>
                  Go to Root
                </button>
                <button type="button" className="btn btn-sm btn-ghost" onClick={() => void loadPath(currentPath)}>
                  Retry
                </button>
              </div>
            </div>
          ) : (listing?.directories.length ?? 0) === 0 ? (
            <div className="empty-state">No subdirectories found in this folder.</div>
          ) : (
            <div style={{ display: 'grid', gap: 2 }}>
              {listing?.directories.map((dir) => (
                <button
                  key={dir.path}
                  type="button"
                  className="btn btn-ghost"
                  style={{
                    justifyContent: 'flex-start',
                    padding: '8px 10px',
                    width: '100%',
                    textAlign: 'left',
                    fontFamily: 'var(--font-mono)',
                    fontSize: 12,
                    fontWeight: 500,
                    opacity: loading ? 0.6 : 1,
                  }}
                  disabled={loading}
                  onClick={() => void loadPath(dir.path)}
                  title={dir.path}
                >
                  <span style={{ color: 'var(--accent)', flexShrink: 0 }} aria-hidden="true">
                    ▸
                  </span>
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {dir.name}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="modal-footer">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={loading || !currentPath}
            onClick={() => onSelect(currentPath)}
          >
            Select This Folder
          </button>
        </div>
      </div>
    </div>
  );
}
