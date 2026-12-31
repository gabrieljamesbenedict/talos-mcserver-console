import os from 'node:os';
import type { DatabaseSync } from 'node:sqlite';
import type { ProcessManager, ServerRow } from './processManager.js';
import { readServerProperties } from './properties.js';
import {
  getCachedProcessGpuPercent,
  getCachedStorageBreakdown,
  getProcessStats,
  type StorageBreakdown,
} from './systemStats.js';
import type { Role, WsHub } from './wsHub.js';

const MAX_PLAYERS_CACHE_MS = 10_000;
const TELEMETRY_HISTORY_MAX = 120;
const maxPlayersCache = new Map<string, { value: number; fetchedAt: number }>();

export interface TelemetryHostInfo {
  cpuCores: number;
  totalRamMb: number;
}

export interface TelemetrySample {
  cpuPercent: number | null;
  ramUsedMb: number | null;
  ramMaxMb: number | null;
  gpuPercent: number | null;
  diskMb: number | null;
  uptimeSec: number | null;
  playersOnline: number;
  playersMax: number;
  tps: number | null;
  mspt: number | null;
  pid: number | null;
  storage: StorageBreakdown | null;
  host: TelemetryHostInfo;
}

const telemetryHistory = new Map<string, TelemetrySample[]>();
const HOST_INFO: TelemetryHostInfo = {
  cpuCores: Math.max(1, os.cpus().length || 1),
  totalRamMb: Math.round(os.totalmem() / 1024 / 1024),
};

export async function getTelemetrySnapshot(serverId: string, row: ServerRow, pm: ProcessManager) {
  const storage = await getCachedStorageBreakdown(row.directory);
  const pid = pm.getPid(serverId);
  const history = telemetryHistory.get(serverId) ?? [];
  const latest = history.length > 0 ? history[history.length - 1] : null;
  return {
    latest,
    history,
    host: HOST_INFO,
    pid,
    storage,
  };
}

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

        const activeIds = new Set(rows.map((r) => r.id));
        for (const existingId of telemetryHistory.keys()) {
          if (!activeIds.has(existingId)) {
            telemetryHistory.delete(existingId);
          }
        }

        for (const row of rows) {
          const pid = pm.getPid(row.id);
          const procStats = pid
            ? await getProcessStats(pid)
            : { ramUsedMb: null, cpuPercent: null, treePids: [] as number[] };
          const gpuPercent = pid ? getCachedProcessGpuPercent(pid, procStats.treePids) : null;
          const storage = await getCachedStorageBreakdown(row.directory);
          const playersOnline = pm.getPlayersOnline(row.id).length;
          const playersMax = getCachedMaxPlayers(row.directory);
          const uptimeSec = pm.getUptimeSec(row.id);

          const payload: TelemetrySample = {
            cpuPercent: procStats.cpuPercent,
            ramUsedMb: procStats.ramUsedMb,
            ramMaxMb: row.ram_max_mb,
            gpuPercent,
            diskMb: storage ? storage.totalMb : null,
            uptimeSec,
            playersOnline,
            playersMax,
            tps: pm.getTps(row.id),
            mspt: pm.getMspt(row.id),
            pid,
            storage,
            host: HOST_INFO,
          };

          const hist = telemetryHistory.get(row.id) ?? [];
          hist.push(payload);
          if (hist.length > TELEMETRY_HISTORY_MAX) {
            hist.splice(0, hist.length - TELEMETRY_HISTORY_MAX);
          }
          telemetryHistory.set(row.id, hist);

          wsHub.broadcast(row.id, 'telemetry', 'telemetry.tick', payload, (role: Role, data: unknown) => {
            if (role === 'player') {
              const p = data as TelemetrySample;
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
                mspt: null,
                pid: null,
                storage: null,
                host: p.host,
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
