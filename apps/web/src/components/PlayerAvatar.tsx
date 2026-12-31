import React, { useEffect, useState } from 'react';

export function formatSessionDuration(isoTs: string, nowMs: number): string {
  const startMs = Date.parse(isoTs);
  if (!Number.isFinite(startMs)) return '';
  const totalMin = Math.max(0, Math.floor((nowMs - startMs) / 60_000));
  if (totalMin < 1) return '<1m';
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

export function SteveFaceIcon({ size = 24 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 8 8"
      shapeRendering="crispEdges"
      aria-hidden="true"
      style={{
        display: 'block',
        borderRadius: 2,
        flexShrink: 0,
        border: '1px solid var(--border-hairline)',
      }}
    >
      <rect width="8" height="8" fill="#c6906c" />
      <rect x="0" y="0" width="8" height="2" fill="#462b1a" />
      <rect x="0" y="2" width="1" height="1" fill="#462b1a" />
      <rect x="7" y="2" width="1" height="1" fill="#462b1a" />
      <rect x="1" y="4" width="1" height="1" fill="#ffffff" />
      <rect x="2" y="4" width="1" height="1" fill="#4d3b8c" />
      <rect x="5" y="4" width="1" height="1" fill="#4d3b8c" />
      <rect x="6" y="4" width="1" height="1" fill="#ffffff" />
      <rect x="3" y="5" width="2" height="1" fill="#8f5b42" />
      <rect x="2" y="6" width="4" height="1" fill="#5e3a28" />
      <rect x="2" y="7" width="1" height="1" fill="#5e3a28" />
      <rect x="5" y="7" width="1" height="1" fill="#5e3a28" />
      <rect x="3" y="7" width="2" height="1" fill="#b47a5b" />
    </svg>
  );
}

export function PlayerAvatar({ name, size = 24 }: { name: string; size?: number }) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [name]);

  if (failed || !name) {
    return <SteveFaceIcon size={size} />;
  }

  return (
    <img
      src={`https://mc-heads.net/avatar/${encodeURIComponent(name)}/${size}`}
      alt=""
      width={size}
      height={size}
      loading="lazy"
      decoding="async"
      onError={() => setFailed(true)}
      style={{
        display: 'block',
        width: size,
        height: size,
        borderRadius: 2,
        imageRendering: 'pixelated',
        border: '1px solid var(--border-hairline)',
        flexShrink: 0,
        background: 'var(--bg-base)',
      }}
    />
  );
}
