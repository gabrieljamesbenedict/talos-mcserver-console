import React, { useEffect, useRef, useState } from 'react';
import type { FileEntry } from '@talos/sdk';
import { useTalos } from '../context/TalosContext';
import { useToast } from '../context/ToastContext';

export function FilesPanel({ serverId, serverState }: { serverId: string; serverState?: string }) {
  const { client } = useTalos();
  const { toast } = useToast();
  const [dir, setDir] = useState('');
  const [entries, setEntries] = useState<FileEntry[]>([]);
  const [editingPath, setEditingPath] = useState<string | null>(null);
  const [content, setContent] = useState('');
  const [saving, setSaving] = useState(false);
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

  const openFile = async (filePath: string) => {
    try {
      const res = await client.readFile(serverId, filePath);
      setEditingPath(res.path || filePath);
      setContent(res.content ?? '');
    } catch (err) {
      toast(`Failed to open file: ${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  };

  const saveFile = async () => {
    if (!editingPath) return;
    setSaving(true);
    try {
      await client.writeFile(serverId, editingPath, content);
      toast(`Saved ${editingPath}`, 'success');
      await loadDir(dir);
    } catch (err) {
      toast(`Failed to save file: ${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setSaving(false);
    }
  };

  const deleteEntry = async (entry: FileEntry) => {
    if (!window.confirm(`Delete "${entry.path}"?`)) return;
    try {
      await client.deleteFile(serverId, entry.path);
      toast(`Deleted ${entry.name}`, 'success');
      if (editingPath === entry.path) setEditingPath(null);
      await loadDir(dir);
    } catch (err) {
      toast(`Delete failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  };

  const createNewFile = async () => {
    const name = window.prompt('New file name (relative to current folder):', '');
    if (!name || !name.trim()) return;
    const rel = dir ? `${dir}/${name.trim()}` : name.trim();
    try {
      await client.writeFile(serverId, rel, '');
      toast(`Created ${rel}`, 'success');
      await loadDir(dir);
      setEditingPath(rel);
      setContent('');
    } catch (err) {
      toast(`Create file failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  };

  const goUp = () => {
    if (!dir) return;
    const parts = dir.split('/').filter(Boolean);
    parts.pop();
    void loadDir(parts.join('/'));
  };

  return (
    <div style={{ display: 'grid', gap: 12 }}>
      <div className="card" style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <button className="btn" onClick={() => void loadDir('')} disabled={!dir}>/</button>
        {dir && (
          <button className="btn" onClick={goUp}>.. Up</button>
        )}
        <span style={{ fontFamily: 'var(--font-mono)', fontSize: 12, color: 'var(--text-muted)' }}>
          /{dir}
        </span>
        <div style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}>
          <button className="btn btn-primary" onClick={() => void createNewFile()}>+ New File</button>
          <button className="btn" onClick={() => void loadDir(dir)}>Refresh</button>
        </div>
      </div>

      {editingPath && (
        <div className="card" style={{ display: 'grid', gap: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <span style={{ fontFamily: 'var(--font-mono)', fontSize: 12, color: 'var(--accent)' }}>
              EDITING: {editingPath}
            </span>
            <div style={{ display: 'flex', gap: 6 }}>
              <button className="btn btn-primary" onClick={() => void saveFile()} disabled={saving}>
                {saving ? 'Saving…' : 'Save'}
              </button>
              <button className="btn" onClick={() => setEditingPath(null)}>Close</button>
            </div>
          </div>
          <textarea
            className="input"
            value={content}
            onChange={(e) => setContent(e.target.value)}
            rows={16}
            spellCheck={false}
            style={{
              fontFamily: 'var(--font-mono)',
              fontSize: 12,
              lineHeight: 1.5,
              resize: 'vertical',
              whiteSpace: 'pre',
            }}
          />
        </div>
      )}

      <div className="card">
        <table className="table">
          <thead><tr><th>Name</th><th>Type</th><th>Size</th><th>Actions</th></tr></thead>
          <tbody>
            {entries.length === 0 ? (
              <tr><td colSpan={4} style={{ color: 'var(--text-muted)' }}>Empty directory.</td></tr>
            ) : (
              entries.map((f) => (
                <tr key={f.path}>
                  <td>
                    <button
                      type="button"
                      className="btn"
                      style={{ padding: '2px 8px', fontFamily: 'var(--font-mono)', fontSize: 12 }}
                      onClick={() => (f.isDirectory ? void loadDir(f.path) : void openFile(f.path))}
                    >
                      {f.isDirectory ? `📁 ${f.name}` : f.name}
                    </button>
                  </td>
                  <td>{f.isDirectory ? 'dir' : 'file'}</td>
                  <td style={{ color: 'var(--text-muted)' }}>
                    {f.isDirectory || f.size == null ? '—' : `${(f.size / 1024).toFixed(1)} KB`}
                  </td>
                  <td>
                    <button className="btn btn-danger" onClick={() => void deleteEntry(f)}>Delete</button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
