import React, { useEffect, useState } from 'react';
import type { ServerDetail, TelemetryPayload } from '@talos/sdk';

export interface ResourcesPanelProps {
  server: ServerDetail;
  telemetry: TelemetryPayload | null;
  onOpenFiles: () => void;
}

const MAX_SAMPLES = 120;

function formatUptime(sec: number | null | undefined): string {
  if (sec == null || sec < 0) return '—';
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  if (h > 0) return `${h}h ${m}m ${s}s`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

function statsOf(samples: number[]): { current: number | null; avg: number | null; peak: number | null } {
  if (samples.length === 0) return { current: null, avg: null, peak: null };
  let sum = 0;
  let peak = -Infinity;
  for (const v of samples) {
    sum += v;
    if (v > peak) peak = v;
  }
  return {
    current: samples[samples.length - 1],
    avg: sum / samples.length,
    peak,
  };
}

function AreaChart({
  samples,
  maxValue,
  unit,
  stroke,
  fill,
}: {
  samples: number[];
  maxValue: number;
  unit: string;
  stroke: string;
  fill: string;
}) {
  const width = 520;
  const height = 170;
  const padTop = 10;
  const padBottom = 18;
  const padLeft = 42;
  const padRight = 8;
  const chartW = width - padLeft - padRight;
  const chartH = height - padTop - padBottom;
  const ceiling = Math.max(maxValue, ...samples, 1);

  const ticks = [0, 0.5, 1];
  const stepX = samples.length > 1 ? chartW / (samples.length - 1) : chartW;
  const coords = samples.map((val, idx) => {
    const x = padLeft + idx * stepX;
    const y = padTop + chartH - (Math.max(0, val) / ceiling) * chartH;
    return { x, y };
  });
  const linePoints = coords.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  const areaPoints =
    coords.length >= 2
      ? `${padLeft},${padTop + chartH} ${linePoints} ${coords[coords.length - 1].x.toFixed(1)},${padTop + chartH}`
      : '';

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      style={{ display: 'block', width: '100%', height: 180 }}
      aria-hidden="true"
    >
      {ticks.map((t) => {
        const y = padTop + chartH - t * chartH;
        const label = Math.round(ceiling * t);
        return (
          <g key={t}>
            <line
              x1={padLeft}
              y1={y}
              x2={width - padRight}
              y2={y}
              stroke="var(--border-hairline)"
              strokeWidth={1}
            />
            <text
              x={padLeft - 6}
              y={y + 3.5}
              textAnchor="end"
              fill="var(--text-muted)"
              fontSize="10"
              fontFamily="var(--font-mono)"
            >
              {label}
              {unit}
            </text>
          </g>
        );
      })}
      {areaPoints && <polygon fill={fill} points={areaPoints} />}
      {coords.length >= 2 ? (
        <polyline
          fill="none"
          stroke={stroke}
          strokeWidth={1.75}
          strokeLinejoin="round"
          strokeLinecap="round"
          points={linePoints}
        />
      ) : (
        <text
          x={padLeft + chartW / 2}
          y={padTop + chartH / 2 + 4}
          textAnchor="middle"
          fill="var(--text-muted)"
          fontSize="11"
          fontFamily="var(--font-sans)"
        >
          Waiting for telemetry samples…
        </text>
      )}
    </svg>
  );
}

export function ResourcesPanel({ server, telemetry, onOpenFiles }: ResourcesPanelProps) {
  const [cpuSamples, setCpuSamples] = useState<number[]>([]);
  const [ramSamples, setRamSamples] = useState<number[]>([]);
  const [gpuSamples, setGpuSamples] = useState<number[]>([]);

  useEffect(() => {
    setCpuSamples([]);
    setRamSamples([]);
    setGpuSamples([]);
  }, [server.id]);

  useEffect(() => {
    if (!telemetry) return;
    if (telemetry.cpuPercent != null && Number.isFinite(telemetry.cpuPercent)) {
      const val = telemetry.cpuPercent;
      setCpuSamples((prev) => [...prev.slice(-(MAX_SAMPLES - 1)), val]);
    }
    if (telemetry.ramUsedMb != null && Number.isFinite(telemetry.ramUsedMb)) {
      const val = telemetry.ramUsedMb;
      setRamSamples((prev) => [...prev.slice(-(MAX_SAMPLES - 1)), val]);
    }
    if (telemetry.gpuPercent != null && Number.isFinite(telemetry.gpuPercent)) {
      const val = telemetry.gpuPercent;
      setGpuSamples((prev) => [...prev.slice(-(MAX_SAMPLES - 1)), val]);
    }
  }, [telemetry]);

  const ramMax = telemetry?.ramMaxMb ?? server.ramMaxMb ?? 0;
  const cpuStats = statsOf(cpuSamples);
  const ramStats = statsOf(ramSamples);
  const gpuStats = statsOf(gpuSamples);
  const isManaged = /[\\/](?:Talos-Console|\.talos-console)[\\/]servers[\\/]/i.test(server.directory);
  const ramCeiling = ramMax > 0 ? ramMax : Math.max(ramStats.peak ?? 0, 1) * 1.25;

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))', gap: 16 }}>
        <div className="card">
          <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', marginBottom: 10 }}>
            <h2 className="section-heading" style={{ margin: 0 }}>
              CPU Usage
              <span className="mono tabular" style={{ marginLeft: 10, fontSize: 13, fontWeight: 500, color: 'var(--text-primary)' }}>
                {telemetry?.cpuPercent != null ? `${telemetry.cpuPercent.toFixed(1)}%` : '—'}
              </span>
            </h2>
            <span className="mono tabular" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
              {cpuStats.avg != null ? `avg ${cpuStats.avg.toFixed(1)}% · ` : ''}
              {cpuStats.peak != null ? `peak ${cpuStats.peak.toFixed(1)}% · ` : ''}
              {cpuSamples.length} pts
            </span>
          </div>
          <AreaChart
            samples={cpuSamples}
            maxValue={100}
            unit="%"
            stroke="var(--accent)"
            fill="rgba(200, 138, 75, 0.14)"
          />
        </div>

        <div className="card">
          <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', marginBottom: 10 }}>
            <h2 className="section-heading" style={{ margin: 0 }}>
              Memory Usage
              <span className="mono tabular" style={{ marginLeft: 10, fontSize: 13, fontWeight: 500, color: 'var(--text-primary)' }}>
                {telemetry?.ramUsedMb != null ? `${Math.round(telemetry.ramUsedMb)} MB` : '—'}
                {ramMax > 0 && <span style={{ color: 'var(--text-muted)', fontWeight: 400 }}> / {ramMax} MB</span>}
              </span>
            </h2>
            <span className="mono tabular" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
              {ramStats.avg != null ? `avg ${Math.round(ramStats.avg)} MB · ` : ''}
              {ramStats.peak != null ? `peak ${Math.round(ramStats.peak)} MB · ` : ''}
              {ramSamples.length} pts
            </span>
          </div>
          <AreaChart
            samples={ramSamples}
            maxValue={ramCeiling}
            unit=""
            stroke="var(--accent-soft)"
            fill="rgba(229, 194, 135, 0.12)"
          />
        </div>

        <div className="card">
          <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', marginBottom: 10 }}>
            <h2 className="section-heading" style={{ margin: 0 }}>
              GPU Usage
              <span className="mono tabular" style={{ marginLeft: 10, fontSize: 13, fontWeight: 500, color: 'var(--text-primary)' }}>
                {telemetry?.gpuPercent != null ? `${telemetry.gpuPercent.toFixed(1)}%` : '—'}
              </span>
            </h2>
            <span className="mono tabular" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
              {gpuStats.avg != null ? `avg ${gpuStats.avg.toFixed(1)}% · ` : ''}
              {gpuStats.peak != null ? `peak ${gpuStats.peak.toFixed(1)}% · ` : ''}
              {gpuSamples.length > 0 ? `${gpuSamples.length} pts` : 'process tree'}
            </span>
          </div>
          <AreaChart
            samples={gpuSamples}
            maxValue={100}
            unit="%"
            stroke="var(--status-running, #7ec699)"
            fill="rgba(126, 198, 153, 0.12)"
          />
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: 16 }}>
        <div className="card">
          <h2 className="section-heading">Process & Allocation</h2>
          <div className="meta-list">
            <div className="meta-row">
              <span className="meta-key">State</span>
              <span className="meta-val">{server.state.toUpperCase()}</span>
            </div>
            <div className="meta-row">
              <span className="meta-key">Uptime</span>
              <span className="meta-val tabular">{formatUptime(telemetry?.uptimeSec)}</span>
            </div>
            <div className="meta-row">
              <span className="meta-key">Min RAM (-Xms)</span>
              <span className="meta-val tabular">{server.ramMinMb ?? '—'} MB</span>
            </div>
            <div className="meta-row">
              <span className="meta-key">Max RAM (-Xmx)</span>
              <span className="meta-val tabular">{server.ramMaxMb ?? '—'} MB</span>
            </div>
            <div className="meta-row">
              <span className="meta-key">Players</span>
              <span className="meta-val tabular">
                {telemetry ? `${telemetry.playersOnline} / ${telemetry.playersMax}` : '—'}
              </span>
            </div>
            <div className="meta-row">
              <span className="meta-key">TPS</span>
              <span className="meta-val tabular">
                {telemetry?.tps != null ? telemetry.tps.toFixed(1) : '—'}
              </span>
            </div>
          </div>
        </div>

        <div className="card">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
            <h2 className="section-heading" style={{ margin: 0 }}>Storage</h2>
            <button type="button" className="btn btn-sm btn-ghost" onClick={onOpenFiles}>
              Open Files
            </button>
          </div>
          <div className="meta-list">
            <div className="meta-row">
              <span className="meta-key">Disk Usage</span>
              <span className="meta-val tabular">
                {telemetry?.diskMb != null ? `${telemetry.diskMb.toFixed(1)} MB` : '—'}
              </span>
            </div>
            <div className="meta-row">
              <span className="meta-key">Storage Type</span>
              <span className="meta-val">{isManaged ? 'Managed' : 'Imported'}</span>
            </div>
            <div className="meta-row">
              <span className="meta-key">Directory</span>
              <code className="meta-val" style={{ fontSize: 11 }}>{server.directory}</code>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
