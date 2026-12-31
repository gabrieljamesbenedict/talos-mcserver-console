import React, { useEffect, useRef, useState } from 'react';
import { useTalos } from '../context/TalosContext';
import { useToast } from '../context/ToastContext';

const SEGMENTED_ENUMS: Record<string, { options: readonly (string | number)[]; numeric?: boolean }> = {
  difficulty: { options: ['peaceful', 'easy', 'normal', 'hard'] },
  gamemode: { options: ['survival', 'creative', 'adventure', 'spectator'] },
  'op-permission-level': { options: [1, 2, 3, 4], numeric: true },
  'function-permission-level': { options: [1, 2, 3, 4], numeric: true },
  'region-file-compression': { options: ['deflate', 'lz4', 'none'] },
};

const LEVEL_TYPE_OPTIONS = [
  'minecraft:normal',
  'minecraft:flat',
  'minecraft:large_biomes',
  'minecraft:amplified',
  'minecraft:single_biome_surface',
] as const;

const PROPERTY_DESCRIPTIONS: Record<string, string> = {
  'accepts-transfers': 'Allow players to join via server transfer packets from another server.',
  'allow-flight': 'Allow players to stay flying in Survival mode (useful for modded servers).',
  'allow-nether': 'Enable travel to the Nether dimension via portals.',
  'broadcast-console-to-ops': 'Send console command output to all online operators.',
  'broadcast-rcon-to-ops': 'Send RCON command output to all online operators.',
  'bug-report-link': 'Custom URL shown on the client bug report screen (optional).',
  debug: 'Enable verbose debug logging in the server console.',
  difficulty: 'Controls mob damage, hunger drain, and hostile spawn behavior.',
  'enable-command-block': 'Allow command blocks to execute commands in the world.',
  'enable-jmx-monitoring': 'Expose server tick time metrics over JMX.',
  'enable-query': 'Enable GameSpy4 protocol listener for external server status queries.',
  'enable-rcon': 'Enable remote console (RCON) TCP access.',
  'enable-status': 'Show the server as online in multiplayer server list pings.',
  'enforce-secure-profile': 'Require players to have a Mojang-signed public key for chat.',
  'enforce-whitelist': 'Immediately kick online players who are removed from the whitelist.',
  'entity-broadcast-range-percentage': 'Percentage of normal distance at which entities are sent to clients (10–1000).',
  'force-gamemode': 'Reset players to the default gamemode every time they log in.',
  'function-permission-level': 'Permission level used by datapack functions (1–4).',
  gamemode: 'Default game mode assigned to new players.',
  'generate-structures': 'Generate villages, temples, strongholds, and other structures in new chunks.',
  'generator-settings': 'JSON customization string passed to flat or custom world generators.',
  hardcore: 'Enable Hardcore mode (locked to Hard; death bans or switches to Spectator).',
  'hide-online-players': 'Do not list player names in server status ping responses.',
  'initial-disabled-packs': 'Comma-separated datapacks to keep disabled on world creation.',
  'initial-enabled-packs': 'Comma-separated datapacks to enable on world creation.',
  'level-name': 'Folder name of the primary world directory.',
  'level-seed': 'Seed string used to generate new world terrain.',
  'level-type': 'World terrain preset used when generating new chunks.',
  'log-ips': 'Record player IP addresses in the server log when they connect.',
  'max-chained-neighbor-updates': 'Limit consecutive block updates before skipping (prevents lag machines).',
  'max-players': 'Maximum number of players allowed online simultaneously.',
  'max-tick-time': 'Milliseconds a single tick may take before the watchdog stops the server (-1 disables).',
  'max-world-size': 'Maximum radius of the world border in blocks.',
  motd: 'Message of the Day displayed beneath the server name in the multiplayer list.',
  'network-compression-threshold': 'Minimum packet size (bytes) before zlib compression is applied (-1 disables).',
  'online-mode': 'Verify connecting players against Mojang authentication servers.',
  'op-permission-level': 'Default permission level granted to operators (1–4).',
  'player-idle-timeout': 'Kick players after this many idle minutes (0 disables).',
  'prevent-proxy-connections': 'Reject connections if the player ISP differs from Mojang auth.',
  pvp: 'Allow players to damage each other in combat.',
  'query.port': 'UDP port used when enable-query is turned on.',
  'rate-limit': 'Max packets per second allowed per player before kicking (0 disables).',
  'rcon.password': 'Password required for RCON connections.',
  'rcon.port': 'TCP port used when enable-rcon is turned on.',
  'region-file-compression': 'Compression algorithm used for saved chunk region files.',
  'require-resource-pack': 'Disconnect players who decline the server resource pack.',
  'resource-pack': 'Direct URL to a resource pack offered to joining players.',
  'resource-pack-id': 'Optional UUID identifying the server resource pack.',
  'resource-pack-prompt': 'Custom message displayed on the resource pack download prompt.',
  'resource-pack-sha1': 'SHA-1 checksum for verifying the resource pack download.',
  'server-ip': 'Network interface IP to bind to (leave blank to listen on all interfaces).',
  'server-port': 'TCP port Minecraft players connect to (default 25565).',
  'simulation-distance': 'Radius in chunks around each player where entities and redstone tick.',
  'spawn-animals': 'Allow passive animals to spawn naturally.',
  'spawn-monsters': 'Allow hostile monsters to spawn naturally.',
  'spawn-npcs': 'Allow villagers to spawn in villages.',
  'spawn-protection': 'Radius in blocks around world spawn protected from non-op edits (0 disables).',
  'sync-chunk-writes': 'Flush chunk writes synchronously to disk on every save.',
  'text-filtering-config': 'Optional external endpoint configuration for chat text filtering.',
  'use-native-transport': 'Use Linux epoll network transport optimizations when available.',
  'view-distance': 'Radius in chunks sent to each player around their location.',
  'white-list': 'Only allow players listed in the whitelist (or ops) to join.',
};

function PropertyHelpIcon({ propKey, description }: { propKey: string; description: string }) {
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const btnRef = useRef<HTMLButtonElement | null>(null);

  const show = () => {
    const rect = btnRef.current?.getBoundingClientRect();
    if (!rect) return;
    const tooltipMaxWidth = 280;
    const left = Math.min(Math.max(8, rect.left + rect.width / 2 - 20), window.innerWidth - tooltipMaxWidth - 12);
    const showBelow = rect.top < 76;
    setPos({ top: showBelow ? rect.bottom + 8 : rect.top - 8, left });
  };

  const hide = () => setPos(null);

  const showBelow = pos ? (btnRef.current?.getBoundingClientRect().top ?? 100) < 76 : false;

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        className="prop-help-btn"
        aria-label={`What ${propKey} does`}
        onMouseEnter={show}
        onMouseLeave={hide}
        onFocus={show}
        onBlur={hide}
      >
        ?
      </button>
      {pos && (
        <div
          role="tooltip"
          className="prop-tooltip"
          style={{
            top: pos.top,
            left: pos.left,
            transform: showBelow ? 'none' : 'translateY(-100%)',
          }}
        >
          {description}
        </div>
      )}
    </>
  );
}

function normalizeLevelType(value: unknown): string {
  return String(value ?? '').replace(/\\:/g, ':');
}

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
      const rawProps = res.properties ?? {};
      const nextProps =
        'level-type' in rawProps
          ? { ...rawProps, 'level-type': normalizeLevelType(rawProps['level-type']) }
          : rawProps;
      setProps(nextProps);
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
            const segmentedDef = SEGMENTED_ENUMS[k];
            const isLevelType = k === 'level-type';
            const isBool = typeof val === 'boolean' || val === 'true' || val === 'false';
            const boolVal = val === true || val === 'true';
            const levelTypeVal = isLevelType ? normalizeLevelType(val) : '';
            const isCustomLevelType =
              isLevelType &&
              !LEVEL_TYPE_OPTIONS.includes(levelTypeVal as (typeof LEVEL_TYPE_OPTIONS)[number]);
            return (
              <div key={k} style={{ display: 'grid', gridTemplateColumns: 'minmax(220px, 260px) 1fr', gap: 12, alignItems: 'center' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                  <label className="mono" style={{ fontSize: 11.5, color: 'var(--text-secondary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={k}>
                    {k}
                  </label>
                  {PROPERTY_DESCRIPTIONS[k] && (
                    <PropertyHelpIcon propKey={k} description={PROPERTY_DESCRIPTIONS[k]} />
                  )}
                </div>
                {segmentedDef ? (
                  <div className="segmented" role="radiogroup" aria-label={k} style={{ justifySelf: 'start' }}>
                    {segmentedDef.options.map((opt) => {
                      const active = String(val) === String(opt);
                      return (
                        <button
                          key={String(opt)}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          className={active ? 'active' : ''}
                          onClick={() => {
                            markDirty();
                            setProps((prev) => ({ ...prev, [k]: segmentedDef.numeric ? Number(opt) : opt }));
                          }}
                        >
                          {String(opt)}
                        </button>
                      );
                    })}
                  </div>
                ) : isLevelType ? (
                  <select
                    className="select"
                    aria-label={k}
                    value={levelTypeVal}
                    onChange={(e) => {
                      markDirty();
                      setProps((prev) => ({ ...prev, [k]: normalizeLevelType(e.target.value) }));
                    }}
                  >
                    {isCustomLevelType && (
                      <option value={levelTypeVal}>{levelTypeVal || '(empty)'}</option>
                    )}
                    {LEVEL_TYPE_OPTIONS.map((opt) => (
                      <option key={opt} value={opt}>
                        {opt}
                      </option>
                    ))}
                  </select>
                ) : isBool ? (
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
