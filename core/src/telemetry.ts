import type { DatabaseSync } from 'node:sqlite';
import type { ProcessManager, ServerRow } from './processManager.js';
import type { Role, WsHub } from './wsHub.js';

export function startTelemetrySampler(
  db: DatabaseSync,
  pm: ProcessManager,
  wsHub: WsHub,
  intervalMs = 2000,
): NodeJS.Timeout {
  const timer = setInterval(() => {
    const rows = db
      .prepare("SELECT * FROM servers WHERE state IN ('running', 'starting')")
      .all() as unknown as ServerRow[];

    for (const row of rows) {
      const playersOnline = pm.getPlayersOnline(row.id).length;
      const uptimeSec = pm.getUptimeSec(row.id);
      const mem = process.memoryUsage();
      const payload = {
        cpuPercent: null as number | null,
        ramUsedMb: Math.round(mem.rss / 1024 / 1024),
        ramMaxMb: row.ram_max_mb,
        diskMb: null as number | null,
        uptimeSec,
        playersOnline,
        playersMax: 20,
        tps: null as number | null,
      };

      wsHub.broadcast(row.id, 'telemetry', 'telemetry.tick', payload, (role: Role, data: unknown) => {
        if (role === 'friend') {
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
  }, intervalMs);
  timer.unref();
  return timer;
}
