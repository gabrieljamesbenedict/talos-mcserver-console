import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Role } from './wsHub.js';

export function sha256(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

export interface PairingSessionRow {
  id: string;
  pin_hash: string;
  role: Role;
  attempts: number;
  locked: number;
  expires_at: string;
  claimed_at: string | null;
  created_at: string;
}

export interface DeviceRow {
  id: string;
  name: string;
  role: Role;
  token_hash: string;
  created_at: string;
  last_seen_at: string | null;
  last_ip: string | null;
}

export function createPairingSession(
  db: DatabaseSync,
  role: Role,
  ttlSeconds = 300,
): { sessionId: string; pin: string; role: Role; expiresAt: string } {
  const id = `pair_${crypto.randomBytes(6).toString('hex')}`;
  const pin = String(crypto.randomInt(100000, 1000000));
  const pinHash = sha256(pin);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + Math.min(Math.max(ttlSeconds, 60), 900) * 1000).toISOString();

  db.prepare(
    `INSERT INTO pairing_sessions (id, pin_hash, role, attempts, locked, expires_at, created_at)
     VALUES (?, ?, ?, 0, 0, ?, ?)`,
  ).run(id, pinHash, role, expiresAt, now.toISOString());

  return { sessionId: id, pin, role, expiresAt };
}

export function claimPairingPin(
  db: DatabaseSync,
  pin: string,
  deviceName: string,
  clientIp?: string,
): { ok: true; deviceId: string; role: Role; token: string } | { ok: false; status: number; code: string; message: string } {
  const nowIso = new Date().toISOString();
  const pinHash = sha256(pin);
  const session = db
    .prepare('SELECT * FROM pairing_sessions WHERE pin_hash = ? AND claimed_at IS NULL ORDER BY created_at DESC LIMIT 1')
    .get(pinHash) as PairingSessionRow | undefined;

  if (!session) {
    // Increment attempts on active sessions to enforce lockout
    db.prepare(
      `UPDATE pairing_sessions SET attempts = attempts + 1, locked = CASE WHEN attempts + 1 >= 5 THEN 1 ELSE locked END
       WHERE claimed_at IS NULL AND locked = 0 AND expires_at > ?`,
    ).run(nowIso);
    const lockedAny = db
      .prepare('SELECT id FROM pairing_sessions WHERE claimed_at IS NULL AND locked = 1 AND expires_at > ? LIMIT 1')
      .get(nowIso);
    if (lockedAny) {
      return { ok: false, status: 429, code: 'PAIRING_LOCKED', message: 'Pairing locked after 5 failed attempts' };
    }
    return { ok: false, status: 400, code: 'INVALID_PIN', message: 'Invalid or expired pairing PIN' };
  }

  if (session.locked === 1) {
    return { ok: false, status: 429, code: 'PAIRING_LOCKED', message: 'Pairing session is locked' };
  }
  if (session.expires_at <= nowIso) {
    return { ok: false, status: 400, code: 'PIN_EXPIRED', message: 'Pairing PIN has expired' };
  }

  const deviceId = `dev_${crypto.randomBytes(6).toString('hex')}`;
  const rawToken = `talos_${crypto.randomBytes(32).toString('hex')}`;
  const tokenHash = sha256(rawToken);

  db.prepare('UPDATE pairing_sessions SET claimed_at = ? WHERE id = ?').run(nowIso, session.id);
  db.prepare(
    `INSERT INTO devices (id, name, role, token_hash, created_at, last_seen_at, last_ip)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(deviceId, deviceName.trim(), session.role, tokenHash, nowIso, nowIso, clientIp ?? null);

  return { ok: true, deviceId, role: session.role, token: rawToken };
}

export function authenticateToken(
  db: DatabaseSync,
  token: string,
  clientIp?: string,
): { deviceId: string; role: Role } | null {
  if (!token) return null;
  const hash = sha256(token);
  const row = db.prepare('SELECT * FROM devices WHERE token_hash = ?').get(hash) as DeviceRow | undefined;
  if (!row) return null;
  db.prepare('UPDATE devices SET last_seen_at = ?, last_ip = ? WHERE id = ?').run(
    new Date().toISOString(),
    clientIp ?? row.last_ip,
    row.id,
  );
  return { deviceId: row.id, role: row.role };
}

export function listDevices(db: DatabaseSync) {
  const rows = db.prepare('SELECT id, name, role, created_at, last_seen_at, last_ip FROM devices ORDER BY created_at DESC').all();
  return rows;
}

export function updateDeviceRole(db: DatabaseSync, deviceId: string, role: Role): boolean {
  const res = db.prepare('UPDATE devices SET role = ? WHERE id = ?').run(role, deviceId);
  return Number(res.changes) > 0;
}

export function revokeDevice(db: DatabaseSync, deviceId: string): boolean {
  const res = db.prepare('DELETE FROM devices WHERE id = ?').run(deviceId);
  return Number(res.changes) > 0;
}
