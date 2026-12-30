import React, { useEffect, useRef, useState } from 'react';
import type { FileEntry } from '@talos/sdk';
import { useTalos } from '../context/TalosContext';
import { useToast } from '../context/ToastContext';
import { ConfirmDialog, PromptDialog } from './DialogModal';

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
  const { client } = useTalos();
  const { toast } = useToast();
  const [dir, setDir] = useState('');
  const [entries, setEntries] = useState<FileEntry[]>([]);
  const [editingPath, setEditingPath] = useState<string | null>(null);
  const [content, setContent] = useState('');
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<FileEntry | null>(null);
  const [newFileOpen, setNewFileOpen] = useState(false);
  const [pendingAction, setPendingAction] = useState<(() => void) | null>(null);
  const prevStateRef = useRef<string | undefined>(serverState);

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
    setEditingPath(null);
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

  const openFile = async (filePath: string) => {
    try {
      const res = await client.readFile(serverId, filePath);
      setEditingPath(res.path || filePath);
      setContent(res.content ?? '');
      setDirty(false);
    } catch (err) {
      toast(`Failed to open file: ${err instanceof Error ? err.message : String(err)}`, 'error');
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
      if (editingPath === target.path) {
        setEditingPath(null);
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
      setEditingPath(rel);
      setContent('');
      setDirty(false);
    } catch (err) {
      toast(`Create file failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  };

  const segments = dir.split('/').filter(Boolean);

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

      {editingPath && (
        <div className="card" style={{ marginBottom: 16, display: 'grid', gap: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span className="mono" style={{ fontSize: 12, color: 'var(--accent-soft)' }}>{editingPath}</span>
              {dirty && <span className="badge badge-starting">unsaved</span>}
            </div>
            <div style={{ display: 'flex', gap: 6 }}>
              <button type="button" className="btn btn-primary btn-sm" onClick={() => void saveFile()} disabled={saving}>
                {saving ? 'Saving…' : 'Save'}
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => guardDirty(() => { setEditingPath(null); setDirty(false); })}
              >
                Close
              </button>
            </div>
          </div>
          <textarea
            className="textarea"
            value={content}
            onChange={(e) => {
              setContent(e.target.value);
              setDirty(true);
            }}
            rows={16}
            spellCheck={false}
            style={{ lineHeight: 1.55, resize: 'vertical', whiteSpace: 'pre' }}
          />
        </div>
      )}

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
                else guardDirty(() => void openFile(f.path));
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
                    {f.isDirectory || f.size == null ? '—' : `${(f.size / 1024).toFixed(1)} KB`}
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
