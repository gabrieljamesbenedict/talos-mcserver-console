import React, { useEffect, useRef, useState } from 'react';
import { useTalos } from '../context/TalosContext';
import { useToast } from '../context/ToastContext';

export function PropertiesPanel({ serverId, serverState }: { serverId: string; serverState?: string }) {
  const { client } = useTalos();
  const { toast } = useToast();
  const [props, setProps] = useState<Record<string, string | number | boolean>>({});
  const [filter, setFilter] = useState('');
  const [newKey, setNewKey] = useState('');
  const [newVal, setNewVal] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const dirtyRef = useRef(false);
  const prevStateRef = useRef<string | undefined>(serverState);

  const load = async () => {
    try {
      const res = await client.getProperties(serverId);
      setProps(res.properties ?? {});
      dirtyRef.current = false;
      setDirty(false);
    } catch (err) {
      toast(`Failed to load server.properties: ${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setLoading(true);
    void load();
  }, [serverId, client]);

  useEffect(() => {
    const prev = prevStateRef.current;
    prevStateRef.current = serverState;
    if (prev === 'starting' && serverState === 'running' && !dirtyRef.current) {
      void load();
    }
  }, [serverState]);

  const markDirty = () => {
    dirtyRef.current = true;
    setDirty(true);
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      await client.updateProperties(serverId, props);
      dirtyRef.current = false;
      setDirty(false);
      toast('Saved server.properties (restart server to apply)', 'success');
    } catch (err) {
      toast(`Failed to save server.properties: ${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleAdd = (e: React.FormEvent) => {
    e.preventDefault();
    const k = newKey.trim();
    if (!k) return;
    markDirty();
    setProps((prev) => ({ ...prev, [k]: newVal }));
    setNewKey('');
    setNewVal('');
    toast(`Added "${k}" — click Save Properties to persist`, 'info');
  };

  const keys = Object.keys(props)
    .filter((k) => !filter || k.toLowerCase().includes(filter.toLowerCase()))
    .sort();

  return (
    <div className="section-block" style={{ marginTop: 0, paddingTop: 0, borderTop: 'none' }}>
      <div className="toolbar-row">
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <h3 className="section-heading" style={{ margin: 0 }}>server.properties</h3>
            {dirty && <span className="badge badge-starting">unsaved</span>}
          </div>
          <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginTop: 2 }}>
            Changes take effect the next time the server starts.
          </div>
        </div>
        <div style={{ marginLeft: 'auto', display: 'flex', gap: 8, alignItems: 'center' }}>
          <input
            className="input"
            style={{ width: 200 }}
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Filter keys…"
          />
          <button type="button" className="btn btn-primary" onClick={() => void handleSave()} disabled={saving}>
            {saving ? 'Saving…' : 'Save Properties'}
          </button>
        </div>
      </div>

      {loading ? (
        <div className="empty-state">Loading server.properties…</div>
      ) : keys.length === 0 ? (
        <div className="empty-state">
          {Object.keys(props).length === 0
            ? 'No properties found yet. Start the server once or add a property below.'
            : `No properties matching "${filter}".`}
        </div>
      ) : (
        <div style={{ display: 'grid', gap: 8, maxHeight: 420, overflowY: 'auto', paddingRight: 4, marginBottom: 14 }}>
          {keys.map((k) => {
            const val = props[k];
            const isBool = typeof val === 'boolean' || val === 'true' || val === 'false';
            const boolVal = val === true || val === 'true';
            return (
              <div key={k} style={{ display: 'grid', gridTemplateColumns: '220px 1fr', gap: 12, alignItems: 'center' }}>
                <label className="mono" style={{ fontSize: 11.5, color: 'var(--text-secondary)', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {k}
                </label>
                {isBool ? (
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 12, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={boolVal}
                      onChange={(e) => {
                        markDirty();
                        setProps((prev) => ({ ...prev, [k]: e.target.checked }));
                      }}
                    />
                    <span className="mono" style={{ fontSize: 11.5 }}>{boolVal ? 'true' : 'false'}</span>
                  </label>
                ) : (
                  <input
                    className="input"
                    value={String(val ?? '')}
                    onChange={(e) => {
                      markDirty();
                      setProps((prev) => ({ ...prev, [k]: e.target.value }));
                    }}
                  />
                )}
              </div>
            );
          })}
        </div>
      )}

      <form onSubmit={handleAdd} style={{ display: 'flex', gap: 8, borderTop: '1px solid var(--border-hairline)', paddingTop: 12 }}>
        <input className="input" value={newKey} onChange={(e) => setNewKey(e.target.value)} placeholder="New property key (e.g. motd)" />
        <input className="input" value={newVal} onChange={(e) => setNewVal(e.target.value)} placeholder="Value" />
        <button className="btn" type="submit">+ Add</button>
      </form>
    </div>
  );
}
