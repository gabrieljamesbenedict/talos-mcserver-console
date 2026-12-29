import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { unzipSync, zipSync, type Zippable } from 'fflate';
import type { DatabaseSync } from 'node:sqlite';
import type { ProcessManager } from './processManager.js';

export interface BackupRow {
  id: string;
  server_id: string;
  label: string | null;
  file_path: string;
  size_bytes: number;
  created_at: string;
}

const IGNORED_NAMES = new Set(['backups', 'session.lock']);

function collectFiles(rootDir: string, currentDir: string, out: Zippable): void {
  const entries = fs.readdirSync(currentDir, { withFileTypes: true });
  for (const entry of entries) {
    if (IGNORED_NAMES.has(entry.name)) continue;
    const full = path.join(currentDir, entry.name);
    const rel = path.relative(rootDir, full).replace(/\\/g, '/');
    if (entry.isDirectory()) {
      collectFiles(rootDir, full, out);
    } else if (entry.isFile()) {
      out[rel] = new Uint8Array(fs.readFileSync(full));
    }
  }
}

function assertSafeZipEntry(targetRoot: string, entryName: string): string {
  if (entryName.includes('\0') || path.isAbsolute(entryName) || /^[a-zA-Z]:/.test(entryName)) {
    throw new Error(`Zip-slip rejected: unsafe absolute path "${entryName}"`);
  }
  const normalized = entryName.replace(/\\/g, '/');
  const resolved = path.resolve(targetRoot, normalized);
  const rootWithSep = targetRoot.endsWith(path.sep) ? targetRoot : `${targetRoot}${path.sep}`;
  if (resolved !== targetRoot && !resolved.startsWith(rootWithSep)) {
    throw new Error(`Zip-slip rejected: path escapes server directory "${entryName}"`);
  }
  return resolved;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function createBackup(
  db: DatabaseSync,
  pm: ProcessManager,
  backupsDir: string,
  serverId: string,
  opts?: { label?: string; maxBackups?: number },
): Promise<BackupRow> {
  const server = pm.getServer(serverId);
  if (!server) {
    throw new Error(`Server not found: ${serverId}`);
  }
  if (!fs.existsSync(server.directory)) {
    throw new Error(`Server directory does not exist: ${server.directory}`);
  }

  const wasRunning = server.state === 'running';
  if (wasRunning) {
    try {
      pm.sendCommand(serverId, 'save-off');
      pm.sendCommand(serverId, 'save-all flush');
      await sleep(1500);
    } catch {
      // Proceed even if command write fails
    }
  }

  const id = `bak_${crypto.randomBytes(6).toString('hex')}`;
  const serverBackupDir = path.join(backupsDir, serverId);
  fs.mkdirSync(serverBackupDir, { recursive: true });
  const zipPath = path.join(serverBackupDir, `${id}.zip`);
  const tmpPath = `${zipPath}.tmp`;

  try {
    const files: Zippable = {};
    collectFiles(server.directory, server.directory, files);
    const zipped = zipSync(files, { level: 6 });
    fs.writeFileSync(tmpPath, zipped);
    fs.renameSync(tmpPath, zipPath);

    const sizeBytes = fs.statSync(zipPath).size;
    const now = new Date().toISOString();
    const label = opts?.label?.trim() || null;

    db.prepare(
      `INSERT INTO backups (id, server_id, label, file_path, size_bytes, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(id, serverId, label, zipPath, sizeBytes, now);

    pruneBackups(db, serverId, opts?.maxBackups ?? 10);

    return {
      id,
      server_id: serverId,
      label,
      file_path: zipPath,
      size_bytes: sizeBytes,
      created_at: now,
    };
  } catch (err) {
    try { fs.rmSync(tmpPath, { force: true }); } catch { /* ignore */ }
    throw err;
  } finally {
    if (wasRunning) {
      try {
        pm.sendCommand(serverId, 'save-on');
      } catch {
        // Ignore if server stopped during backup
      }
    }
  }
}

export function restoreBackup(
  db: DatabaseSync,
  pm: ProcessManager,
  serverId: string,
  backupId: string,
): { restoredFiles: number } {
  const server = pm.getServer(serverId);
  if (!server) {
    throw new Error(`Server not found: ${serverId}`);
  }
  if (server.state === 'running' || server.state === 'starting' || server.state === 'stopping') {
    throw new Error('Cannot restore backup while server is running');
  }

  const row = db
    .prepare('SELECT * FROM backups WHERE id = ? AND server_id = ?')
    .get(backupId, serverId) as unknown as BackupRow | undefined;
  if (!row) {
    throw new Error(`Backup not found: ${backupId}`);
  }
  if (!fs.existsSync(row.file_path)) {
    throw new Error(`Backup archive missing on disk: ${row.file_path}`);
  }

  const data = new Uint8Array(fs.readFileSync(row.file_path));
  const entries = unzipSync(data);
  const canonicalRoot = fs.realpathSync(server.directory);

  // Validate all entries before writing anything (fail-fast zip-slip check)
  const resolvedEntries: Array<{ targetPath: string; content: Uint8Array }> = [];
  for (const [name, content] of Object.entries(entries)) {
    if (name.endsWith('/')) continue;
    const targetPath = assertSafeZipEntry(canonicalRoot, name);
    resolvedEntries.push({ targetPath, content });
  }

  for (const { targetPath, content } of resolvedEntries) {
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    fs.writeFileSync(targetPath, content);
  }

  return { restoredFiles: resolvedEntries.length };
}

export function deleteBackup(
  db: DatabaseSync,
  serverId: string,
  backupId: string,
): boolean {
  const row = db
    .prepare('SELECT * FROM backups WHERE id = ? AND server_id = ?')
    .get(backupId, serverId) as unknown as BackupRow | undefined;
  if (!row) return false;

  try {
    if (fs.existsSync(row.file_path)) {
      fs.rmSync(row.file_path, { force: true });
    }
  } catch {
    // Ignore missing file during delete
  }
  db.prepare('DELETE FROM backups WHERE id = ? AND server_id = ?').run(backupId, serverId);
  return true;
}

export function pruneBackups(
  db: DatabaseSync,
  serverId: string,
  keepCount: number,
): number {
  if (keepCount < 1) return 0;
  const rows = db
    .prepare('SELECT * FROM backups WHERE server_id = ? ORDER BY created_at DESC')
    .all(serverId) as unknown as BackupRow[];

  let pruned = 0;
  for (const old of rows.slice(keepCount)) {
    if (deleteBackup(db, serverId, old.id)) {
      pruned += 1;
    }
  }
  return pruned;
}
