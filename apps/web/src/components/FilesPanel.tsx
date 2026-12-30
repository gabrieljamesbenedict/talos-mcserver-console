import React, { useEffect, useRef, useState } from 'react';
import { TalosApiError, type FileEntry } from '@talos/sdk';
import { useTalos } from '../context/TalosContext';
import { useToast } from '../context/ToastContext';
import { ConfirmDialog, ModalShell, PromptDialog } from './DialogModal';

const MAX_EDITABLE_BYTES = 1024 * 1024; // 1 MB

function formatBytes(bytes?: number): string {
  if (bytes == null || !Number.isFinite(bytes)) return '—';
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(1)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
}

function isUnsupportedOrLargeError(err: unknown): string | null {
  if (err instanceof TalosApiError) {
    if (err.status === 413) {
      return 'This file is too large to edit in the browser. Download it to inspect or edit locally.';
    }
    if (err.status === 415) {
      return 'This file format is not supported by the text editor. Download it to open locally.';
    }
    const msg = err.message || '';
    if (/too large|exceeds|max.*size|size limit/i.test(msg)) {
      return 'This file is too large to edit in the browser. Download it to inspect or edit locally.';
    }
    if (/binary|unsupported|non-?text|utf-?8|null byte|cannot.*edit/i.test(msg)) {
      return 'This file appears to be binary or unsupported for text editing. Download it to open locally.';
    }
  } else if (err instanceof Error) {
    const msg = err.message || '';
    if (/too large|exceeds|max.*size|size limit/i.test(msg)) {
      return 'This file is too large to edit in the browser. Download it to inspect or edit locally.';
    }
    if (/binary|unsupported|non-?text|utf-?8|null byte|cannot.*edit/i.test(msg)) {
      return 'This file appears to be binary or unsupported for text editing. Download it to open locally.';
    }
  }
  return null;
}

type ModalMode =
  | { kind: 'loading'; entry: FileEntry }
  | { kind: 'edit'; entry: FileEntry }
  | { kind: 'download'; entry: FileEntry; reason: string };

function FolderIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true" style={{ flexShrink: 0, color: 'var(--accent)' }}>
      <path d="M1.5 3.5h4.2l1.4 1.5h7.4v8h-13v-9.5Z" stroke="currentColor" strokeWidth="1.25" strokeLinejoin="round" />
    </svg>
  );
}

function FileIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true" style={{ flexShrink: 0, color: 'var(--text-muted)' }}>
      <path d="M3.5 1.75h6l3 3v9.5h-9v-12.5Z" stroke="currentColor" strokeWidth="1.25" strokeLinejoin="round" />
      <path d="M9.5 1.75v3h3" stroke="currentColor" strokeWidth="1.25" strokeLinejoin="round" />
    </svg>
  );
}

export function FilesPanel({ serverId, serverState }: { serverId: string; serverState?: string }) {
  const { client, token } = useTalos();
  const { toast } = useToast();
  const [dir, setDir] = useState('');
  const [entries, setEntries] = useState<FileEntry[]>([]);
  const [fileModal, setFileModal] = useState<ModalMode | null>(null);
  const [content, setContent] = useState('');
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<FileEntry | null>(null);
  const [newFileOpen, setNewFileOpen] = useState(false);
  const [pendingAction, setPendingAction] = useState<(() => void) | null>(null);
  const prevStateRef = useRef<string | undefined>(serverState);
  const loadSeqRef = useRef(0);

  const editingPath = fileModal?.kind === 'edit' ? fileModal.entry.path : null;

  const loadDir = async (targetDir: string) => {
    try {
      const res = await client.listFiles(serverId, targetDir);
      const sorted = [...(res.entries ?? [])].sort((a, b) => {
        if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
        return a.name.localeCompare(b.name);
      });
      setEntries(sorted);
      setDir(targetDir);
    } catch (err) {
      toast(`Failed to list files: ${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  };

  useEffect(() => {
    loadSeqRef.current += 1;
    setFileModal(null);
    setContent('');
    setDirty(false);
    void loadDir('');
  }, [serverId, client]);

  useEffect(() => {
    const prev = prevStateRef.current;
    prevStateRef.current = serverState;
    if (
      (prev === 'downloading' && serverState === 'stopped') ||
      (prev === 'starting' && serverState === 'running')
    ) {
      void loadDir(dir);
    }
  }, [serverState]);

  const guardDirty = (action: () => void) => {
    if (dirty && editingPath) {
      setPendingAction(() => action);
      return;
    }
    action();
  };

  const closeFileModal = () => {
    if (pendingAction || saving) return;
    guardDirty(() => {
      loadSeqRef.current += 1;
      setFileModal(null);
      setContent('');
      setDirty(false);
    });
  };

  const openFile = async (entry: FileEntry) => {
    const seq = ++loadSeqRef.current;

    if ((entry.sizeBytes ?? 0) > MAX_EDITABLE_BYTES) {
      setContent('');
      setDirty(false);
      setFileModal({
        kind: 'download',
        entry,
        reason: `This file exceeds the ${formatBytes(MAX_EDITABLE_BYTES)} in-browser editing limit. Download it to inspect or edit locally.`,
      });
      return;
    }

    setContent('');
    setDirty(false);
    setFileModal({ kind: 'loading', entry });

    try {
      const res = await client.readFile(serverId, entry.path);
      if (seq !== loadSeqRef.current) return;
      const text = res.content ?? '';
      if (text.includes('\0')) {
        setFileModal({
          kind: 'download',
          entry: { ...entry, path: res.path || entry.path },
          reason: 'This file contains binary data and cannot be edited as text in the browser. Download it to open locally.',
        });
        return;
      }
      setContent(text);
      setDirty(false);
      setFileModal({
        kind: 'edit',
        entry: { ...entry, path: res.path || entry.path },
      });
    } catch (err) {
      if (seq !== loadSeqRef.current) return;
      const reason = isUnsupportedOrLargeError(err);
      if (reason) {
        setFileModal({ kind: 'download', entry, reason });
        return;
      }
      setFileModal(null);
      toast(`Failed to open file: ${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  };

  const downloadFile = async (entry: FileEntry) => {
    const url = client.getFileDownloadUrl(serverId, entry.path);
    setDownloading(true);
    try {
      if (token) {
        const res = await fetch(url, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        const blob = await res.blob();
        const objectUrl = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = objectUrl;
        link.download = entry.name;
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
      } else {
        const link = document.createElement('a');
        link.href = url;
        link.download = entry.name;
        link.rel = 'noopener noreferrer';
        document.body.appendChild(link);
        link.click();
        link.remove();
      }
      toast(`Downloading ${entry.name}`, 'success');
    } catch (err) {
      toast(`Download failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setDownloading(false);
    }
  };

  const saveFile = async () => {
    if (!editingPath) return;
    setSaving(true);
    try {
      await client.writeFile(serverId, editingPath, content);
      setDirty(false);
      toast(`Saved ${editingPath}`, 'success');
      await loadDir(dir);
    } catch (err) {
      toast(`Failed to save file: ${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setSaving(false);
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    const target = deleteTarget;
    try {
      await client.deleteFile(serverId, target.path);
      toast(`Deleted ${target.name}`, 'success');
      if (fileModal?.entry.path === target.path) {
        setFileModal(null);
        setContent('');
        setDirty(false);
      }
      setDeleteTarget(null);
      await loadDir(dir);
    } catch (err) {
      toast(`Delete failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  };

  const handleCreateFile = async (name: string) => {
    const rel = dir ? `${dir}/${name}` : name;
    try {
      await client.writeFile(serverId, rel, '');
      setNewFileOpen(false);
      toast(`Created ${rel}`, 'success');
      await loadDir(dir);
      const entry: FileEntry = { name, path: rel, isDirectory: false, sizeBytes: 0 };
      setContent('');
      setDirty(false);
      setFileModal({ kind: 'edit', entry });
    } catch (err) {
      toast(`Create file failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  };

  const segments = dir.split('/').filter(Boolean);

  const modalFooter = (() => {
    if (!fileModal) return undefined;
    if (fileModal.kind === 'edit') {
      return (
        <>
          {dirty && <span className="badge badge-starting" style={{ marginRight: 'auto' }}>unsaved</span>}
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => void downloadFile(fileModal.entry)}
            disabled={saving || downloading}
          >
            {downloading ? 'Downloading…' : 'Download'}
          </button>
          <button type="button" className="btn btn-sm" onClick={closeFileModal} disabled={saving}>
            Close
          </button>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => void saveFile()} disabled={saving}>
            {saving ? 'Saving…' : 'Save'}
          </button>
        </>
      );
    }
    if (fileModal.kind === 'download') {
      return (
        <>
          <button type="button" className="btn btn-sm" onClick={closeFileModal} disabled={downloading}>
            Close
          </button>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => void downloadFile(fileModal.entry)}
            disabled={downloading}
          >
            {downloading ? 'Downloading…' : 'Download'}
          </button>
        </>
      );
    }
    return (
      <button type="button" className="btn btn-sm" onClick={closeFileModal}>
        Cancel
      </button>
    );
  })();

  return (
    <div>
      <div className="toolbar-row">
        <nav aria-label="Directory path" style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap', fontFamily: 'var(--font-mono)', fontSize: 12 }}>
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => void loadDir('')} disabled={!dir}>
            /
          </button>
          {segments.map((seg, idx) => {
            const target = segments.slice(0, idx + 1).join('/');
            const isLast = idx === segments.length - 1;
            return (
              <React.Fragment key={target}>
                <span style={{ color: 'var(--text-muted)' }}>/</span>
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  style={{ color: isLast ? 'var(--text-primary)' : 'var(--text-secondary)' }}
                  disabled={isLast}
                  onClick={() => void loadDir(target)}
                >
                  {seg}
                </button>
              </React.Fragment>
            );
          })}
        </nav>
        <div style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => setNewFileOpen(true)}>
            + New File
          </button>
          <button type="button" className="btn btn-sm" onClick={() => void loadDir(dir)}>
            Refresh
          </button>
        </div>
      </div>

      {entries.length === 0 ? (
        <div className="empty-state">Empty directory.</div>
      ) : (
        <table className="table">
          <thead>
            <tr>
              <th>Name</th>
              <th>Type</th>
              <th>Size</th>
              <th style={{ textAlign: 'right' }}>Actions</th>
            </tr>
          </thead>
          <tbody>
            {entries.map((f) => {
              const openEntry = () => {
                if (f.isDirectory) void loadDir(f.path);
                else guardDirty(() => void openFile(f));
              };
              return (
                <tr key={f.path} className="table-row-clickable" onClick={openEntry}>
                  <td>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm mono"
                      style={{ padding: '3px 6px', fontSize: 12 }}
                      onClick={(e) => {
                        e.stopPropagation();
                        openEntry();
                      }}
                    >
                      {f.isDirectory ? <FolderIcon /> : <FileIcon />}
                      <span>{f.isDirectory ? `${f.name}/` : f.name}</span>
                    </button>
                  </td>
                  <td className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                    {f.isDirectory ? 'dir' : 'file'}
                  </td>
                  <td className="mono tabular" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                    {f.isDirectory ? '—' : formatBytes(f.sizeBytes)}
                  </td>
                  <td style={{ textAlign: 'right' }}>
                    <button
                      type="button"
                      className="btn btn-danger btn-sm"
                      onClick={(e) => {
                        e.stopPropagation();
                        setDeleteTarget(f);
                      }}
                    >
                      Delete
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}

      <ModalShell
        open={Boolean(fileModal)}
        title={fileModal?.entry.name ?? ''}
        subtitle={
          fileModal
            ? `${fileModal.entry.path}${fileModal.entry.sizeBytes != null ? ` · ${formatBytes(fileModal.entry.sizeBytes)}` : ''}`
            : undefined
        }
        size="lg"
        busy={saving || downloading}
        onClose={closeFileModal}
        footer={modalFooter}
      >
        {fileModal?.kind === 'loading' && (
          <div className="empty-state" style={{ padding: '48px 16px' }}>
            Loading file…
          </div>
        )}

        {fileModal?.kind === 'edit' && (
          <textarea
            className="textarea mono"
            value={content}
            onChange={(e) => {
              setContent(e.target.value);
              setDirty(true);
            }}
            rows={22}
            spellCheck={false}
            style={{
              width: '100%',
              minHeight: 380,
              lineHeight: 1.55,
              resize: 'vertical',
              whiteSpace: 'pre',
              fontSize: 12,
            }}
          />
        )}

        {fileModal?.kind === 'download' && (
          <div style={{ display: 'grid', gap: 12, padding: '8px 0' }}>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 10,
                padding: '12px 14px',
                border: '1px solid var(--border-subtle)',
                borderRadius: 'var(--radius-sm)',
                background: 'var(--bg-surface)',
              }}
            >
              <FileIcon />
              <div style={{ minWidth: 0, flex: 1 }}>
                <div className="mono" style={{ fontSize: 12.5, color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {fileModal.entry.name}
                </div>
                <div className="mono tabular" style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>
                  {formatBytes(fileModal.entry.sizeBytes)}
                </div>
              </div>
            </div>
            <p style={{ margin: 0, fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.55 }}>
              {fileModal.reason}
            </p>
          </div>
        )}
      </ModalShell>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title={`Delete ${deleteTarget?.isDirectory ? 'folder' : 'file'}?`}
        message={`Permanently delete "${deleteTarget?.path ?? ''}" from this server?`}
        confirmLabel="Delete"
        danger
        onConfirm={confirmDelete}
        onCancel={() => setDeleteTarget(null)}
      />

      <ConfirmDialog
        open={Boolean(pendingAction)}
        title="Discard unsaved changes?"
        message={`You have unsaved edits in "${editingPath ?? ''}". Discard them and continue?`}
        confirmLabel="Discard"
        danger
        onConfirm={() => {
          const fn = pendingAction;
          setPendingAction(null);
          setDirty(false);
          fn?.();
        }}
        onCancel={() => setPendingAction(null)}
      />

      <PromptDialog
        open={newFileOpen}
        title="Create New File"
        message={dir ? `File path relative to /${dir}:` : 'File name in server root:'}
        placeholder="example.txt"
        confirmLabel="Create"
        required
        onConfirm={handleCreateFile}
        onCancel={() => setNewFileOpen(false)}
      />
    </div>
  );
}
