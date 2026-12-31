import React, { useEffect, useMemo, useState } from 'react';
import type { ScheduleAction, ScheduleRecord, SequenceStep } from '@talos/sdk';
import { useTalos } from '../context/TalosContext';
import { useToast } from '../context/ToastContext';
import { ConfirmDialog } from './DialogModal';

type FrequencyMode = 'daily' | 'weekly' | 'hourly' | 'interval' | 'custom';
type IntervalUnit = 'minutes' | 'hours';
type SequenceStepAction = SequenceStep['action'];

interface ParsedCron {
  minutes: Set<number>;
  hours: Set<number>;
  doms: Set<number>;
  months: Set<number>;
  dows: Set<number>;
  domRestricted: boolean;
  dowRestricted: boolean;
}

const ACTION_LABELS: Record<ScheduleAction, string> = {
  backup: 'Backup World',
  restart: 'Restart Server',
  start: 'Start Server',
  stop: 'Stop Server',
  command: 'Run Command',
  sequence: 'Sequence',
};

const ACTION_OPTIONS: Array<{ value: ScheduleAction; label: string }> = [
  { value: 'backup', label: 'Backup World' },
  { value: 'restart', label: 'Restart Server' },
  { value: 'start', label: 'Start Server' },
  { value: 'stop', label: 'Stop Server' },
  { value: 'command', label: 'Run Command' },
  { value: 'sequence', label: 'Sequence' },
];

const STEP_ACTION_OPTIONS: Array<{ value: SequenceStepAction; label: string }> = [
  { value: 'command', label: 'Run Command' },
  { value: 'wait', label: 'Wait' },
  { value: 'backup', label: 'Backup World' },
  { value: 'restart', label: 'Restart Server' },
  { value: 'start', label: 'Start Server' },
  { value: 'stop', label: 'Stop Server' },
];

const WEEKDAYS: Array<{ label: string; short: string; cron: number }> = [
  { label: 'M', short: 'Mon', cron: 1 },
  { label: 'T', short: 'Tue', cron: 2 },
  { label: 'W', short: 'Wed', cron: 3 },
  { label: 'T', short: 'Thu', cron: 4 },
  { label: 'F', short: 'Fri', cron: 5 },
  { label: 'S', short: 'Sat', cron: 6 },
  { label: 'S', short: 'Sun', cron: 0 },
];

const DOW_NAMES: Record<number, string> = {
  0: 'Sun',
  1: 'Mon',
  2: 'Tue',
  3: 'Wed',
  4: 'Thu',
  5: 'Fri',
  6: 'Sat',
};

const HOURLY_OFFSETS = [0, 15, 30, 45];

const DEFAULT_SEQUENCE_STEPS: SequenceStep[] = [
  { action: 'command', payload: 'say Server restarting in 1 minute!', continueOnError: true },
  { action: 'wait', seconds: 60 },
  { action: 'backup', label: 'pre-restart', continueOnError: true },
  { action: 'restart' },
];

const STARTER_PRESETS: Array<{
  label: string;
  cron: string;
  action: ScheduleAction;
  payload?: string;
}> = [
  { label: 'Daily backup at 04:00', cron: '0 4 * * *', action: 'backup', payload: 'daily-backup' },
  { label: 'Daily restart at 05:00', cron: '0 5 * * *', action: 'restart' },
  { label: 'Backup every 6 hours', cron: '0 */6 * * *', action: 'backup', payload: 'auto-6h' },
];

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function parseIntStrict(raw: string): number | null {
  if (!/^\d+$/.test(raw)) return null;
  return Number.parseInt(raw, 10);
}

function parseCronField(field: string, min: number, max: number, normalizeDow = false): Set<number> | null {
  const trimmed = field.trim();
  if (!trimmed) return null;
  const result = new Set<number>();

  const parts = trimmed.split(',');
  for (const part of parts) {
    if (!part) return null;
    const slashParts = part.split('/');
    if (slashParts.length > 2) return null;

    const rangePart = slashParts[0];
    const step = slashParts.length === 2 ? parseIntStrict(slashParts[1]) : 1;
    if (step === null || step <= 0) return null;

    let start: number;
    let end: number;

    if (rangePart === '*') {
      start = min;
      end = max;
    } else if (rangePart.includes('-')) {
      const bounds = rangePart.split('-');
      if (bounds.length !== 2) return null;
      const s = parseIntStrict(bounds[0]);
      const e = parseIntStrict(bounds[1]);
      if (s === null || e === null || s < min || e > max || s > e) return null;
      start = s;
      end = e;
    } else {
      const single = parseIntStrict(rangePart);
      if (single === null || single < min || single > max) return null;
      start = single;
      end = slashParts.length === 2 ? max : single;
    }

    for (let v = start; v <= end; v += step) {
      result.add(normalizeDow && v === 7 ? 0 : v);
    }
  }

  return result.size > 0 ? result : null;
}

function parseCron(expr: string): ParsedCron | null {
  const fields = expr.trim().split(/\s+/);
  if (fields.length !== 5) return null;
  const minutes = parseCronField(fields[0], 0, 59);
  const hours = parseCronField(fields[1], 0, 23);
  const doms = parseCronField(fields[2], 1, 31);
  const months = parseCronField(fields[3], 1, 12);
  const dows = parseCronField(fields[4], 0, 7, true);
  if (!minutes || !hours || !doms || !months || !dows) return null;
  return {
    minutes,
    hours,
    doms,
    months,
    dows,
    domRestricted: fields[2] !== '*',
    dowRestricted: fields[4] !== '*',
  };
}

function getNextRun(expr: string, fromDate: Date = new Date()): Date | null {
  const parsed = parseCron(expr);
  if (!parsed) return null;

  const cursor = new Date(fromDate.getTime());
  cursor.setSeconds(0, 0);
  cursor.setMinutes(cursor.getMinutes() + 1);

  const maxYear = cursor.getFullYear() + 4;

  while (cursor.getFullYear() <= maxYear) {
    const month = cursor.getMonth() + 1;
    if (!parsed.months.has(month)) {
      cursor.setMonth(cursor.getMonth() + 1, 1);
      cursor.setHours(0, 0, 0, 0);
      continue;
    }

    const dom = cursor.getDate();
    const dow = cursor.getDay();
    const dayMatches =
      parsed.domRestricted && parsed.dowRestricted
        ? parsed.doms.has(dom) || parsed.dows.has(dow)
        : parsed.doms.has(dom) && parsed.dows.has(dow);

    if (!dayMatches) {
      cursor.setDate(cursor.getDate() + 1);
      cursor.setHours(0, 0, 0, 0);
      continue;
    }

    if (!parsed.hours.has(cursor.getHours())) {
      cursor.setHours(cursor.getHours() + 1, 0, 0, 0);
      continue;
    }

    if (!parsed.minutes.has(cursor.getMinutes())) {
      cursor.setMinutes(cursor.getMinutes() + 1, 0, 0);
      continue;
    }

    return new Date(cursor.getTime());
  }

  return null;
}

function describeCron(expr: string): string {
  const trimmed = expr.trim();
  const fields = trimmed.split(/\s+/);
  if (fields.length !== 5) return 'Invalid cron expression';
  const [min, hour, dom, month, dow] = fields;

  if (!parseCron(trimmed)) return 'Invalid cron expression';

  // Interval minutes: */n * * * *
  if (/^\*\/\d+$/.test(min) && hour === '*' && dom === '*' && month === '*' && dow === '*') {
    const step = Number.parseInt(min.slice(2), 10);
    return step === 1 ? 'Every minute' : `Every ${step} minutes`;
  }

  // Interval hours: 0 */n * * * or M */n * * *
  if (/^\d+$/.test(min) && /^\*\/\d+$/.test(hour) && dom === '*' && month === '*' && dow === '*') {
    const step = Number.parseInt(hour.slice(2), 10);
    const m = Number.parseInt(min, 10);
    const base = step === 1 ? 'Every hour' : `Every ${step} hours`;
    return m === 0 ? base : `${base} at :${pad2(m)}`;
  }

  // Hourly at :MM
  if (/^\d+$/.test(min) && hour === '*' && dom === '*' && month === '*' && dow === '*') {
    return `Hourly at :${pad2(Number.parseInt(min, 10))}`;
  }

  // Daily at HH:MM
  if (/^\d+$/.test(min) && /^\d+$/.test(hour) && dom === '*' && month === '*' && dow === '*') {
    return `Daily at ${pad2(Number.parseInt(hour, 10))}:${pad2(Number.parseInt(min, 10))}`;
  }

  // Weekly on specific days at HH:MM
  if (/^\d+$/.test(min) && /^\d+$/.test(hour) && dom === '*' && month === '*' && dow !== '*') {
    const dowSet = parseCronField(dow, 0, 7, true);
    if (dowSet) {
      const order = [1, 2, 3, 4, 5, 6, 0];
      const days = order.filter((d) => dowSet.has(d));
      const timeStr = `${pad2(Number.parseInt(hour, 10))}:${pad2(Number.parseInt(min, 10))}`;
      if (days.length === 7) return `Daily at ${timeStr}`;
      if (days.length === 5 && !dowSet.has(0) && !dowSet.has(6)) return `Weekdays at ${timeStr}`;
      if (days.length === 2 && dowSet.has(0) && dowSet.has(6)) return `Weekends at ${timeStr}`;
      return `Weekly on ${days.map((d) => DOW_NAMES[d]).join(', ')} at ${timeStr}`;
    }
  }

  return `Custom schedule (${trimmed})`;
}

function formatLocalTimestamp(date: Date): string {
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

function formatLastRun(raw: string | null): string {
  if (!raw) return 'Never';
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return raw;
  return formatLocalTimestamp(d);
}

function parseSequenceSteps(payload: string | null): SequenceStep[] | null {
  if (!payload) return null;
  try {
    const parsed = JSON.parse(payload);
    if (Array.isArray(parsed)) return parsed as SequenceStep[];
    return null;
  } catch {
    return null;
  }
}

function buildCronFromState(
  mode: FrequencyMode,
  time: string,
  weeklyDays: number[],
  hourlyMinute: number,
  intervalValue: number,
  intervalUnit: IntervalUnit,
  customCron: string,
): string {
  const [hRaw, mRaw] = time.split(':');
  const h = Math.max(0, Math.min(23, Number.parseInt(hRaw || '4', 10) || 0));
  const m = Math.max(0, Math.min(59, Number.parseInt(mRaw || '0', 10) || 0));

  switch (mode) {
    case 'daily':
      return `${m} ${h} * * *`;
    case 'weekly': {
      const days = weeklyDays.length > 0 ? weeklyDays : [1];
      return `${m} ${h} * * ${days.join(',')}`;
    }
    case 'hourly':
      return `${hourlyMinute} * * * *`;
    case 'interval': {
      const n = Math.max(1, Math.floor(intervalValue || 1));
      if (intervalUnit === 'minutes') {
        return `*/${Math.min(59, n)} * * * *`;
      }
      return `0 */${Math.min(23, n)} * * *`;
    }
    case 'custom':
      return customCron.trim();
  }
}

function renderScheduleActionSummary(s: ScheduleRecord): React.ReactNode {
  const label = ACTION_LABELS[s.action] ?? s.action;
  if (s.action === 'sequence') {
    const steps = parseSequenceSteps(s.payload);
    if (!steps) {
      return (
        <div>
          <div style={{ fontWeight: 500 }}>{label}</div>
          <div style={{ fontSize: 11, color: 'var(--status-warn)' }}>Invalid sequence payload</div>
        </div>
      );
    }
    return (
      <div>
        <div style={{ fontWeight: 500 }}>{label}</div>
        <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
          {steps.length} {steps.length === 1 ? 'step' : 'steps'}
        </div>
      </div>
    );
  }
  if (s.action === 'backup') {
    return (
      <div>
        <div style={{ fontWeight: 500 }}>{label}</div>
        {s.payload && (
          <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>Label: {s.payload}</div>
        )}
      </div>
    );
  }
  if (s.action === 'command') {
    return (
      <div>
        <div style={{ fontWeight: 500 }}>{label}</div>
        {s.payload && (
          <div className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
            {s.payload}
          </div>
        )}
      </div>
    );
  }
  return <div style={{ fontWeight: 500 }}>{label}</div>;
}

export function SchedulesPanel({ serverId }: { serverId: string }) {
  const { client } = useTalos();
  const { toast } = useToast();

  const [schedules, setSchedules] = useState<ScheduleRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ScheduleRecord | null>(null);

  // Frequency builder state
  const [mode, setMode] = useState<FrequencyMode>('daily');
  const [time, setTime] = useState('04:00');
  const [weeklyDays, setWeeklyDays] = useState<number[]>([1]);
  const [hourlyMinute, setHourlyMinute] = useState<number>(0);
  const [intervalValue, setIntervalValue] = useState<number>(6);
  const [intervalUnit, setIntervalUnit] = useState<IntervalUnit>('hours');
  const [customCron, setCustomCron] = useState('0 4 * * *');

  // Action & payload state
  const [action, setAction] = useState<ScheduleAction>('backup');
  const [backupLabel, setBackupLabel] = useState('');
  const [commandText, setCommandText] = useState('');
  const [steps, setSteps] = useState<SequenceStep[]>([]);

  const load = async () => {
    try {
      const data = await client.listSchedules(serverId);
      setSchedules(data.schedules ?? []);
    } catch (err) {
      toast(`Failed to load schedules: ${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setLoading(true);
    setSchedules([]);
    void load();
  }, [serverId, client]);

  const cronExpr = useMemo(
    () => buildCronFromState(mode, time, weeklyDays, hourlyMinute, intervalValue, intervalUnit, customCron),
    [mode, time, weeklyDays, hourlyMinute, intervalValue, intervalUnit, customCron],
  );

  const cronValid = useMemo(() => Boolean(parseCron(cronExpr)), [cronExpr]);
  const cronSummary = useMemo(() => describeCron(cronExpr), [cronExpr]);
  const nextPreviewRun = useMemo(() => (cronValid ? getNextRun(cronExpr) : null), [cronValid, cronExpr]);

  const toggleWeeklyDay = (cronDay: number) => {
    setWeeklyDays((prev) => {
      if (prev.includes(cronDay)) {
        if (prev.length === 1) return prev; // Keep at least one day selected
        return prev.filter((d) => d !== cronDay);
      }
      return [...prev, cronDay];
    });
  };

  const handleActionChange = (next: ScheduleAction) => {
    setAction(next);
    if (next === 'sequence' && steps.length === 0) {
      setSteps(DEFAULT_SEQUENCE_STEPS.map((s) => ({ ...s })));
    }
  };

  const addStep = () => {
    setSteps((prev) => [...prev, { action: 'command', payload: '', continueOnError: false }]);
  };

  const updateStep = (index: number, patch: Partial<SequenceStep>) => {
    setSteps((prev) => prev.map((step, i) => (i === index ? { ...step, ...patch } : step)));
  };

  const moveStep = (index: number, delta: -1 | 1) => {
    setSteps((prev) => {
      const target = index + delta;
      if (target < 0 || target >= prev.length) return prev;
      const copy = [...prev];
      const [item] = copy.splice(index, 1);
      copy.splice(target, 0, item);
      return copy;
    });
  };

  const removeStep = (index: number) => {
    setSteps((prev) => prev.filter((_, i) => i !== index));
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    if (!cronValid) {
      toast('Please enter a valid 5-field cron expression', 'error');
      return;
    }

    let payload: string | undefined;
    if (action === 'backup') {
      payload = backupLabel.trim() || undefined;
    } else if (action === 'command') {
      const cmd = commandText.trim();
      if (!cmd) {
        toast('Command cannot be empty', 'error');
        return;
      }
      payload = cmd;
    } else if (action === 'sequence') {
      if (steps.length === 0) {
        toast('Add at least one step to the sequence', 'error');
        return;
      }
      for (let i = 0; i < steps.length; i++) {
        const s = steps[i];
        if (s.action === 'command' && !s.payload?.trim()) {
          toast(`Step ${i + 1}: command cannot be empty`, 'error');
          return;
        }
        if (s.action === 'wait' && (!s.seconds || s.seconds < 1)) {
          toast(`Step ${i + 1}: wait duration must be at least 1 second`, 'error');
          return;
        }
      }
      const cleaned: SequenceStep[] = steps.map((s) => {
        const item: SequenceStep = { action: s.action };
        if (s.action === 'command') item.payload = s.payload?.trim();
        if (s.action === 'backup' && s.label?.trim()) item.label = s.label.trim();
        if (s.action === 'wait') item.seconds = Math.max(1, Math.floor(s.seconds ?? 1));
        if (s.continueOnError) item.continueOnError = true;
        return item;
      });
      payload = JSON.stringify(cleaned);
    }

    setSubmitting(true);
    try {
      await client.createSchedule(serverId, {
        cron: cronExpr,
        action,
        payload,
        enabled: true,
      });
      toast('Schedule created', 'success');
      setBackupLabel('');
      setCommandText('');
      if (action === 'sequence') setSteps([]);
      await load();
    } catch (err) {
      toast(`Failed to create schedule: ${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const applyPreset = async (preset: (typeof STARTER_PRESETS)[number]) => {
    if (submitting) return;
    setSubmitting(true);
    try {
      await client.createSchedule(serverId, {
        cron: preset.cron,
        action: preset.action,
        payload: preset.payload,
        enabled: true,
      });
      toast(`Added "${preset.label}"`, 'success');
      await load();
    } catch (err) {
      toast(`Failed to add preset: ${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleEnabled = async (schedule: ScheduleRecord) => {
    const nextEnabled = !Boolean(schedule.enabled);
    setBusyId(schedule.id);
    try {
      await client.updateSchedule(serverId, schedule.id, { enabled: nextEnabled });
      toast(nextEnabled ? 'Schedule resumed' : 'Schedule paused', 'success');
      await load();
    } catch (err) {
      toast(`Failed to update schedule: ${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setBusyId(null);
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    const target = deleteTarget;
    setBusyId(target.id);
    try {
      await client.deleteSchedule(serverId, target.id);
      setDeleteTarget(null);
      toast('Schedule deleted', 'success');
      await load();
    } catch (err) {
      toast(`Failed to delete schedule: ${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setBusyId(null);
    }
  };

  const frequencyTabs: Array<{ id: FrequencyMode; label: string }> = [
    { id: 'daily', label: 'DAILY' },
    { id: 'weekly', label: 'WEEKLY' },
    { id: 'hourly', label: 'HOURLY' },
    { id: 'interval', label: 'INTERVAL' },
    { id: 'custom', label: 'CUSTOM CRON' },
  ];

  return (
    <div>
      <form className="card" onSubmit={handleCreate} style={{ marginBottom: 16 }}>
        <div className="section-heading" style={{ marginBottom: 10 }}>New Schedule</div>

        {/* Frequency mode pill tabs */}
        <div className="toolbar-row">
          {frequencyTabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              className={`btn btn-sm ${mode === tab.id ? 'btn-primary' : ''}`}
              onClick={() => setMode(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* Frequency controls */}
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'flex-end', marginBottom: 12 }}>
          {(mode === 'daily' || mode === 'weekly') && (
            <div>
              <label className="field-label">Time</label>
              <input
                type="time"
                className="input tabular"
                style={{ width: 130 }}
                value={time}
                onChange={(e) => setTime(e.target.value)}
                required
              />
            </div>
          )}

          {mode === 'weekly' && (
            <div>
              <label className="field-label">Days</label>
              <div style={{ display: 'flex', gap: 4 }}>
                {WEEKDAYS.map((day) => {
                  const active = weeklyDays.includes(day.cron);
                  return (
                    <button
                      key={day.cron}
                      type="button"
                      className={`btn btn-sm ${active ? 'btn-primary' : ''}`}
                      style={{ width: 32, padding: '6px 0' }}
                      title={day.short}
                      aria-pressed={active}
                      onClick={() => toggleWeeklyDay(day.cron)}
                    >
                      {day.label}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {mode === 'hourly' && (
            <div>
              <label className="field-label">Minute offset</label>
              <div style={{ display: 'flex', gap: 4 }}>
                {HOURLY_OFFSETS.map((min) => (
                  <button
                    key={min}
                    type="button"
                    className={`btn btn-sm mono tabular ${hourlyMinute === min ? 'btn-primary' : ''}`}
                    onClick={() => setHourlyMinute(min)}
                  >
                    :{pad2(min)}
                  </button>
                ))}
              </div>
            </div>
          )}

          {mode === 'interval' && (
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <span style={{ color: 'var(--text-secondary)', fontSize: 12.5 }}>Every</span>
              <input
                type="number"
                className="input tabular"
                style={{ width: 76 }}
                min={1}
                max={intervalUnit === 'minutes' ? 59 : 23}
                value={intervalValue}
                onChange={(e) => setIntervalValue(Number(e.target.value))}
                required
              />
              <select
                className="select"
                style={{ width: 112 }}
                value={intervalUnit}
                onChange={(e) => {
                  const unit = e.target.value as IntervalUnit;
                  setIntervalUnit(unit);
                  if (unit === 'hours' && intervalValue > 23) setIntervalValue(6);
                  if (unit === 'minutes' && intervalValue < 1) setIntervalValue(30);
                }}
              >
                <option value="minutes">minutes</option>
                <option value="hours">hours</option>
              </select>
            </div>
          )}

          {mode === 'custom' && (
            <div style={{ flex: 1, minWidth: 220, maxWidth: 340 }}>
              <label className="field-label">5-field Cron Expression</label>
              <input
                type="text"
                className="input mono"
                value={customCron}
                onChange={(e) => setCustomCron(e.target.value)}
                placeholder="0 4 * * *"
                required
              />
            </div>
          )}
        </div>

        {/* Live one-line preview */}
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: '6px 14px',
            padding: '8px 10px',
            marginBottom: 14,
            background: 'var(--bg-base)',
            border: `1px solid ${cronValid ? 'var(--border-hairline)' : 'var(--status-danger-border)'}`,
            borderRadius: 'var(--radius-sm)',
            fontSize: 12,
          }}
        >
          <span style={{ color: cronValid ? 'var(--text-primary)' : 'var(--status-danger-text)', fontWeight: 500 }}>
            {cronSummary}
          </span>
          <span className="mono" style={{ color: 'var(--text-muted)', fontSize: 11.5 }}>
            {cronExpr || '—'}
          </span>
          <span style={{ marginLeft: 'auto', color: 'var(--text-secondary)', fontSize: 11.5 }}>
            Next run:{' '}
            <span className="mono tabular" style={{ color: 'var(--accent-soft)' }}>
              {nextPreviewRun ? formatLocalTimestamp(nextPreviewRun) : '—'}
            </span>{' '}
            <span style={{ color: 'var(--text-muted)' }}>(host local time)</span>
          </span>
        </div>

        {/* Action & payload controls */}
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'flex-end' }}>
          <div style={{ minWidth: 180 }}>
            <label className="field-label">Action</label>
            <select
              className="select"
              value={action}
              onChange={(e) => handleActionChange(e.target.value as ScheduleAction)}
              disabled={submitting}
            >
              {ACTION_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>{opt.label}</option>
              ))}
            </select>
          </div>

          {action === 'backup' && (
            <div style={{ flex: 1, minWidth: 200 }}>
              <label className="field-label">Backup Label (optional)</label>
              <input
                type="text"
                className="input"
                value={backupLabel}
                onChange={(e) => setBackupLabel(e.target.value)}
                placeholder="nightly-backup"
                disabled={submitting}
              />
            </div>
          )}

          {action === 'command' && (
            <div style={{ flex: 1, minWidth: 220 }}>
              <label className="field-label">Command</label>
              <input
                type="text"
                className="input mono"
                value={commandText}
                onChange={(e) => setCommandText(e.target.value)}
                placeholder="say Server maintenance soon"
                required
                disabled={submitting}
              />
            </div>
          )}

          {action !== 'sequence' && (
            <button
              type="submit"
              className="btn btn-primary"
              disabled={submitting || !cronValid}
            >
              {submitting ? 'Creating…' : '+ Add Schedule'}
            </button>
          )}
        </div>

        {/* Sequence Step-list Editor */}
        {action === 'sequence' && (
          <div style={{ marginTop: 14, paddingTop: 12, borderTop: '1px solid var(--border-hairline)' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
              <span className="field-label" style={{ marginBottom: 0 }}>
                Sequence Steps ({steps.length})
              </span>
              <button type="button" className="btn btn-sm" onClick={addStep} disabled={submitting}>
                + Add Step
              </button>
            </div>

            {steps.length === 0 ? (
              <div className="empty-state" style={{ padding: '16px 12px' }}>
                No steps configured. Click &ldquo;+ Add Step&rdquo; to build a sequence.
              </div>
            ) : (
              <div style={{ display: 'grid', gap: 6 }}>
                {steps.map((step, index) => (
                  <div
                    key={index}
                    style={{
                      display: 'flex',
                      flexWrap: 'wrap',
                      alignItems: 'center',
                      gap: 8,
                      padding: '8px 10px',
                      background: 'var(--bg-base)',
                      border: '1px solid var(--border-hairline)',
                      borderRadius: 'var(--radius-sm)',
                    }}
                  >
                    <span className="mono tabular" style={{ color: 'var(--text-muted)', fontSize: 11, width: 20 }}>
                      {index + 1}.
                    </span>

                    <select
                      className="select"
                      style={{ width: 150 }}
                      value={step.action}
                      onChange={(e) => {
                        const nextAction = e.target.value as SequenceStepAction;
                        const patch: Partial<SequenceStep> = { action: nextAction };
                        if (nextAction === 'wait' && !step.seconds) patch.seconds = 30;
                        updateStep(index, patch);
                      }}
                      disabled={submitting}
                    >
                      {STEP_ACTION_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>{opt.label}</option>
                      ))}
                    </select>

                    {step.action === 'wait' && (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <input
                          type="number"
                          className="input tabular"
                          style={{ width: 84 }}
                          min={1}
                          value={step.seconds ?? 30}
                          onChange={(e) => updateStep(index, { seconds: Number(e.target.value) })}
                          disabled={submitting}
                        />
                        <span style={{ color: 'var(--text-muted)', fontSize: 11.5 }}>seconds</span>
                      </div>
                    )}

                    {step.action === 'command' && (
                      <input
                        type="text"
                        className="input mono"
                        style={{ flex: 1, minWidth: 180 }}
                        value={step.payload ?? ''}
                        onChange={(e) => updateStep(index, { payload: e.target.value })}
                        placeholder="say Restarting in 1 minute..."
                        disabled={submitting}
                      />
                    )}

                    {step.action === 'backup' && (
                      <input
                        type="text"
                        className="input"
                        style={{ flex: 1, minWidth: 160 }}
                        value={step.label ?? ''}
                        onChange={(e) => updateStep(index, { label: e.target.value })}
                        placeholder="Backup label (optional)"
                        disabled={submitting}
                      />
                    )}

                    <label
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 6,
                        fontSize: 11.5,
                        color: 'var(--text-secondary)',
                        cursor: 'pointer',
                        marginLeft: 'auto',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={Boolean(step.continueOnError)}
                        onChange={(e) => updateStep(index, { continueOnError: e.target.checked })}
                        disabled={submitting}
                      />
                      Continue on error
                    </label>

                    <div style={{ display: 'flex', gap: 4 }}>
                      <button
                        type="button"
                        className="btn btn-sm"
                        title="Move up"
                        disabled={index === 0 || submitting}
                        onClick={() => moveStep(index, -1)}
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        title="Move down"
                        disabled={index === steps.length - 1 || submitting}
                        onClick={() => moveStep(index, 1)}
                      >
                        ↓
                      </button>
                      <button
                        type="button"
                        className="btn btn-danger btn-sm"
                        title="Remove step"
                        disabled={submitting}
                        onClick={() => removeStep(index)}
                      >
                        ×
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 12 }}>
              <button
                type="submit"
                className="btn btn-primary"
                disabled={submitting || !cronValid || steps.length === 0}
              >
                {submitting ? 'Creating…' : '+ Add Sequence Schedule'}
              </button>
            </div>
          </div>
        )}
      </form>

      {/* Existing Schedules Table or Empty State */}
      {loading ? (
        <div className="empty-state">Loading schedules…</div>
      ) : schedules.length === 0 ? (
        <div className="empty-state">
          <div style={{ marginBottom: 12, color: 'var(--text-secondary)' }}>
            No automated schedules configured yet. Start with a preset or use the builder above:
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, justifyContent: 'center' }}>
            {STARTER_PRESETS.map((preset) => (
              <button
                key={preset.label}
                type="button"
                className="btn btn-sm"
                disabled={submitting}
                onClick={() => void applyPreset(preset)}
              >
                {preset.label}
              </button>
            ))}
          </div>
        </div>
      ) : (
        <table className="table">
          <thead>
            <tr>
              <th>Schedule</th>
              <th>Action / Summary</th>
              <th>Last Run</th>
              <th>Next Run</th>
              <th style={{ textAlign: 'right' }}>Actions</th>
            </tr>
          </thead>
          <tbody>
            {schedules.map((s) => {
              const enabled = Boolean(s.enabled);
              const nextRun = enabled ? getNextRun(s.cron) : null;
              const isBusy = busyId === s.id;
              return (
                <tr key={s.id} style={enabled ? undefined : { opacity: 0.65 }}>
                  <td>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span style={{ fontWeight: 500 }}>{describeCron(s.cron)}</span>
                      {!enabled && <span className="badge">Paused</span>}
                    </div>
                    <div className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                      {s.cron}
                    </div>
                  </td>
                  <td>{renderScheduleActionSummary(s)}</td>
                  <td className="mono tabular" style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                    {formatLastRun(s.last_run_at)}
                  </td>
                  <td className="mono tabular" style={{ fontSize: 12, color: enabled ? 'var(--accent-soft)' : 'var(--text-muted)' }}>
                    {enabled ? (nextRun ? formatLocalTimestamp(nextRun) : '—') : 'Paused'}
                  </td>
                  <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                    <div style={{ display: 'inline-flex', gap: 6 }}>
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={isBusy}
                        onClick={() => void handleToggleEnabled(s)}
                      >
                        {enabled ? 'Pause' : 'Resume'}
                      </button>
                      <button
                        type="button"
                        className="btn btn-danger btn-sm"
                        disabled={isBusy}
                        onClick={() => setDeleteTarget(s)}
                      >
                        Delete
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="Delete schedule?"
        message={
          deleteTarget
            ? `Delete "${describeCron(deleteTarget.cron)}" (${ACTION_LABELS[deleteTarget.action] ?? deleteTarget.action})? This cannot be undone.`
            : ''
        }
        confirmLabel="Delete"
        danger
        busy={Boolean(deleteTarget && busyId === deleteTarget.id)}
        onConfirm={confirmDelete}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  );
}
