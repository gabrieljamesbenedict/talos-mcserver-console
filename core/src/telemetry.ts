import type { DatabaseSync } from 'node:sqlite';
import type { ProcessManager, ServerRow } from './processManager.js';
import { readServerProperties } from './properties.js';
import { getCachedDiskMb, getCachedProcessGpuPercent, getProcessStats } from './systemStats.js';
import type { Role, WsHub } from './wsHub.js';

const MAX_PLAYERS_CACHE_MS = 10_000;
const maxPlayersCache = new Map<string, { value: number; fetchedAt: number }>();

function getCachedMaxPlayers(serverDir: string): number {
  const cached = maxPlayersCache.get(serverDir);
  if (cached && Date.now() - cached.fetchedAt < MAX_PLAYERS_CACHE_MS) {
    return cached.value;
  }
  let value = 20;
  try {
    const raw = readServerProperties(serverDir)['max-players'];
    const parsed = typeof raw === 'number' ? raw : Number(raw);
    if (Number.isFinite(parsed) && parsed > 0) value = Math.floor(parsed);
  } catch {
    // Fallback to default 20 if server.properties is unreadable
  }
  maxPlayersCache.set(serverDir, { value, fetchedAt: Date.now() });
  return value;
}

export function startTelemetrySampler(
  db: DatabaseSync,
  pm: ProcessManager,
  wsHub: WsHub,
  intervalMs = process.platform === 'win32' ? 2000 : 1000,
): NodeJS.Timeout {
  let running = false;
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    void (async () => {
      try {
        const rows = db
          .prepare("SELECT * FROM servers WHERE state IN ('running', 'starting')")
          .all() as unknown as ServerRow[];

        for (const row of rows) {
          const pid = pm.getPid(row.id);
          const procStats = pid
            ? await getProcessStats(pid)
            : { ramUsedMb: null, cpuPercent: null, treePids: [] as number[] };
          const gpuPercent = pid ? getCachedProcessGpuPercent(pid, procStats.treePids) : null;
          const diskMb = await getCachedDiskMb(row.directory);
          const playersOnline = pm.getPlayersOnline(row.id).length;
          const playersMax = getCachedMaxPlayers(row.directory);
          const uptimeSec = pm.getUptimeSec(row.id);

          const payload = {
            cpuPercent: procStats.cpuPercent,
            ramUsedMb: procStats.ramUsedMb,
            ramMaxMb: row.ram_max_mb,
            gpuPercent,
            diskMb,
            uptimeSec,
            playersOnline,
            playersMax,
            tps: null as number | null,
          };

          wsHub.broadcast(row.id, 'telemetry', 'telemetry.tick', payload, (role: Role, data: unknown) => {
            if (role === 'player') {
              const p = data as typeof payload;
              return {
                cpuPercent: null,
                ramUsedMb: null,
                ramMaxMb: null,
                gpuPercent: null,
                diskMb: null,
                uptimeSec: null,
                playersOnline: p.playersOnline,
                playersMax: p.playersMax,
                tps: null,
              };
            }
            return data;
          });
        }
      } finally {
        running = false;
      }
    })();
  }, intervalMs);
  timer.unref();
  return timer;
}
