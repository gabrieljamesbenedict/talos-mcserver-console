import type { DatabaseSync } from 'node:sqlite';
import type { ProcessManager, ServerRow } from './processManager.js';
import { getCachedDiskMb, getProcessStats } from './systemStats.js';
import type { Role, WsHub } from './wsHub.js';

export function startTelemetrySampler(
  db: DatabaseSync,
  pm: ProcessManager,
  wsHub: WsHub,
  intervalMs = 1000,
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
          const procStats = pid ? await getProcessStats(pid) : { ramUsedMb: null, cpuPercent: null };
          const diskMb = await getCachedDiskMb(row.directory);
          const playersOnline = pm.getPlayersOnline(row.id).length;
          const uptimeSec = pm.getUptimeSec(row.id);

          const payload = {
            cpuPercent: procStats.cpuPercent,
            ramUsedMb: procStats.ramUsedMb,
            ramMaxMb: row.ram_max_mb,
            diskMb,
            uptimeSec,
            playersOnline,
            playersMax: 20,
            tps: null as number | null,
          };

          wsHub.broadcast(row.id, 'telemetry', 'telemetry.tick', payload, (role: Role, data: unknown) => {
            if (role === 'player') {
              const p = data as typeof payload;
              return {
                cpuPercent: null,
                ramUsedMb: null,
                ramMaxMb: null,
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
