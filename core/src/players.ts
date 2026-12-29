import fs from 'node:fs';
import path from 'node:path';
import { atomicWriteFileSync } from './config.js';

export type PlayerListName = 'whitelist' | 'ops' | 'banned-players' | 'banned-ips';

export interface PlayerEntry {
  uuid?: string;
  name?: string;
  ip?: string;
  level?: number;
  reason?: string;
  created?: string;
  source?: string;
  expires?: string;
}

function readJsonArray(filePath: string): PlayerEntry[] {
  if (!fs.existsSync(filePath)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return Array.isArray(parsed) ? (parsed as PlayerEntry[]) : [];
  } catch {
    return [];
  }
}

export function getPlayerLists(serverDir: string, online: string[]) {
  return {
    online,
    whitelist: readJsonArray(path.join(serverDir, 'whitelist.json')),
    ops: readJsonArray(path.join(serverDir, 'ops.json')),
    bannedPlayers: readJsonArray(path.join(serverDir, 'banned-players.json')),
    bannedIps: readJsonArray(path.join(serverDir, 'banned-ips.json')),
  };
}

export function addPlayerEntry(serverDir: string, list: PlayerListName, entry: PlayerEntry): PlayerEntry[] {
  const filePath = path.join(serverDir, `${list}.json`);
  const entries = readJsonArray(filePath);
  const key = list === 'banned-ips' ? 'ip' : 'name';
  const targetVal = entry[key];
  const exists = entries.some((e) => e[key] && e[key]?.toLowerCase() === targetVal?.toLowerCase());
  if (!exists) {
    entries.push({
      ...entry,
      ...(list === 'banned-players' || list === 'banned-ips'
        ? { created: new Date().toISOString(), source: 'Talos', expires: 'forever' }
        : {}),
    });
    atomicWriteFileSync(filePath, JSON.stringify(entries, null, 2) + '\n');
  }
  return entries;
}

export function removePlayerEntry(serverDir: string, list: PlayerListName, identifier: string): PlayerEntry[] {
  const filePath = path.join(serverDir, `${list}.json`);
  const entries = readJsonArray(filePath);
  const key = list === 'banned-ips' ? 'ip' : 'name';
  const next = entries.filter((e) => e[key]?.toLowerCase() !== identifier.toLowerCase());
  atomicWriteFileSync(filePath, JSON.stringify(next, null, 2) + '\n');
  return next;
}
