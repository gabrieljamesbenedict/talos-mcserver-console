import type { DatabaseSync } from 'node:sqlite';
import type { ProcessManager } from './processManager.js';
import { createBackup } from './backups.js';

export type ScheduleAction = 'start' | 'stop' | 'restart' | 'backup' | 'command' | 'sequence';

export interface SequenceStep {
  action: 'start' | 'stop' | 'restart' | 'backup' | 'command' | 'wait';
  payload?: string;
  label?: string;
  seconds?: number;
  continueOnError?: boolean;
}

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

  private async runStep(serverId: string, action: SequenceStep['action'], payload?: string, label?: string, seconds?: number): Promise<void> {
    switch (action) {
      case 'start':
        await this.pm.power(serverId, 'start');
        break;
      case 'stop':
        await this.pm.power(serverId, 'stop');
        break;
      case 'restart':
        await this.pm.power(serverId, 'restart');
        break;
      case 'backup':
        await createBackup(this.db, this.pm, this.backupsDir, serverId, {
          label: label ?? payload ?? 'scheduled',
        });
        break;
      case 'command':
        if (payload) {
          const res = this.pm.sendCommand(serverId, payload);
          if (!res.ok) throw new Error(res.error ?? 'Failed to send command');
        }
        break;
      case 'wait': {
        const ms = Math.max(0, Math.min(3600, Number(seconds ?? 0))) * 1000;
        if (ms > 0) {
          await new Promise<void>((resolve) => setTimeout(resolve, ms));
        }
        break;
      }
    }
  }

  private writeAudit(action: string, target: string, details: Record<string, unknown>, timestamp: string): void {
    try {
      this.db
        .prepare(
          `INSERT INTO audit_log (device_id, action, target, details_json, created_at)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .run('scheduler', action, target, JSON.stringify(details), timestamp);
    } catch (err) {
      console.error('[talos-core] failed to write schedule audit log:', err);
    }
  }

  private async runSchedule(sched: ScheduleRow, timestamp: string): Promise<void> {
    try {
      if (sched.action === 'sequence') {
        const steps = JSON.parse(sched.payload ?? '[]') as SequenceStep[];
        if (!Array.isArray(steps)) {
          throw new Error('Sequence payload must be a JSON array of steps');
        }
        for (let i = 0; i < steps.length; i++) {
          const step = steps[i];
          try {
            await this.runStep(sched.server_id, step.action, step.payload, step.label, step.seconds);
          } catch (stepErr) {
            this.writeAudit(
              'schedule.sequence.step_failed',
              sched.server_id,
              {
                scheduleId: sched.id,
                stepIndex: i,
                stepAction: step.action,
                error: stepErr instanceof Error ? stepErr.message : String(stepErr),
              },
              new Date().toISOString(),
            );
            if (!step.continueOnError) {
              throw stepErr;
            }
          }
        }
      } else {
        await this.runStep(sched.server_id, sched.action, sched.payload ?? undefined);
      }

      this.db.prepare('UPDATE schedules SET last_run_at = ? WHERE id = ?').run(timestamp, sched.id);
      this.writeAudit(
        `schedule.${sched.action}`,
        sched.server_id,
        { scheduleId: sched.id, cron: sched.cron },
        timestamp,
      );
    } catch (err) {
      console.error(`[talos-core] schedule ${sched.id} (${sched.action}) failed:`, err);
      this.writeAudit(
        `schedule.${sched.action}.failed`,
        sched.server_id,
        {
          scheduleId: sched.id,
          cron: sched.cron,
          error: err instanceof Error ? err.message : String(err),
        },
        new Date().toISOString(),
      );
    }
  }
}
