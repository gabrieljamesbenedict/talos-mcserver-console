import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { ProcessManager } from './processManager.js';
import { createBackup } from './backups.js';

export type ScheduleAction = 'start' | 'stop' | 'restart' | 'backup' | 'command';

export interface ScheduleRow {
  id: string;
  server_id: string;
  cron: string;
  action: ScheduleAction;
  payload: string | null;
  enabled: number;
  last_run_at: string | null;
  created_at: string;
}

function matchCronField(field: string, value: number): boolean {
  if (field === '*') return true;
  for (const part of field.split(',')) {
    if (part.startsWith('*/')) {
      const step = Number(part.slice(2));
      if (Number.isFinite(step) && step > 0 && value % step === 0) return true;
      continue;
    }
    if (part.includes('-')) {
      const [startStr, endStr] = part.split('-');
      const start = Number(startStr);
      const end = Number(endStr);
      if (Number.isFinite(start) && Number.isFinite(end) && value >= start && value <= end) return true;
      continue;
    }
    if (Number(part) === value) return true;
  }
  return false;
}

export function matchesCron(expr: string, date: Date): boolean {
  const fields = expr.trim().split(/\s+/);
  if (fields.length !== 5) return false;
  const [min, hour, dom, mon, dow] = fields;
  return (
    matchCronField(min, date.getMinutes()) &&
    matchCronField(hour, date.getHours()) &&
    matchCronField(dom, date.getDate()) &&
    matchCronField(mon, date.getMonth() + 1) &&
    matchCronField(dow, date.getDay())
  );
}

export class CronScheduler {
  private timer: NodeJS.Timeout | null = null;
  private lastTickMinute = -1;

  constructor(
    private db: DatabaseSync,
    private pm: ProcessManager,
    private backupsDir: string,
  ) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.tick(new Date());
    }, 15_000);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private async tick(now: Date): Promise<void> {
    const minuteKey = Math.floor(now.getTime() / 60_000);
    if (minuteKey === this.lastTickMinute) return;
    this.lastTickMinute = minuteKey;

    const schedules = this.db
      .prepare('SELECT * FROM schedules WHERE enabled = 1')
      .all() as unknown as ScheduleRow[];

    for (const sched of schedules) {
      if (!matchesCron(sched.cron, now)) continue;
      void this.runSchedule(sched, now.toISOString());
    }
  }

  private async runSchedule(sched: ScheduleRow, timestamp: string): Promise<void> {
    try {
      switch (sched.action) {
        case 'start':
          await this.pm.power(sched.server_id, 'start');
          break;
        case 'stop':
          await this.pm.power(sched.server_id, 'stop');
          break;
        case 'restart':
          await this.pm.power(sched.server_id, 'restart');
          break;
        case 'backup':
          await createBackup(this.db, this.pm, this.backupsDir, sched.server_id, {
            label: sched.payload ?? 'scheduled',
          });
          break;
        case 'command':
          if (sched.payload) this.pm.sendCommand(sched.server_id, sched.payload);
          break;
      }
      this.db.prepare('UPDATE schedules SET last_run_at = ? WHERE id = ?').run(timestamp, sched.id);
      this.db
        .prepare(
          `INSERT INTO audit_log (id, actor, action, target_id, details_json, created_at)
           VALUES (?, 'scheduler', ?, ?, ?, ?)`,
        )
        .run(
          `aud_${crypto.randomBytes(6).toString('hex')}`,
          `schedule.${sched.action}`,
          sched.server_id,
          JSON.stringify({ scheduleId: sched.id, cron: sched.cron }),
          timestamp,
        );
    } catch (err) {
      console.error(`[talos-core] schedule ${sched.id} (${sched.action}) failed:`, err);
    }
  }
}
