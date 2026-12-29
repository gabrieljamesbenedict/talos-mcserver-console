import fs from 'node:fs';
import path from 'node:path';
import { atomicWriteFileSync } from './config.js';

export type PropertyValue = string | number | boolean;

function parseValue(raw: string): PropertyValue {
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  if (/^-?\d+$/.test(raw)) return Number(raw);
  return raw;
}

export function readServerProperties(serverDir: string): Record<string, PropertyValue> {
  const filePath = path.join(serverDir, 'server.properties');
  if (!fs.existsSync(filePath)) return {};
  const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
  const props: Record<string, PropertyValue> = {};
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx === -1) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    const val = trimmed.slice(eqIdx + 1).trim();
    props[key] = parseValue(val);
  }
  return props;
}

export function writeServerProperties(
  serverDir: string,
  updates: Record<string, PropertyValue>,
): { properties: Record<string, PropertyValue>; restartRequired: boolean } {
  const current = readServerProperties(serverDir);
  let restartRequired = false;
  const merged: Record<string, PropertyValue> = { ...current };

  for (const [k, v] of Object.entries(updates)) {
    if (current[k] !== v) {
      restartRequired = true;
    }
    merged[k] = v;
  }

  const lines = ['#Minecraft server properties', `#Updated by Talos at ${new Date().toISOString()}`];
  for (const [k, v] of Object.entries(merged)) {
    lines.push(`${k}=${String(v)}`);
  }

  const filePath = path.join(serverDir, 'server.properties');
  atomicWriteFileSync(filePath, lines.join('\n') + '\n');
  return { properties: merged, restartRequired };
}
