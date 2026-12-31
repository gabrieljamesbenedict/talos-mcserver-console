import fs from 'node:fs';
import path from 'node:path';
import { unzipSync, zipSync, type Zippable } from 'fflate';
import { readServerProperties, writeServerProperties, type PropertyValue } from './properties.js';

export type WorldDimensionId = 'overworld' | 'nether' | 'end';

export interface WorldDimensionInfo {
  id: WorldDimensionId;
  label: string;
  path: string;
  exists: boolean;
  sizeBytes: number;
  updatedAt: string | null;
}

export interface DatapackEntry {
  name: string;
  type: 'zip' | 'dir';
  sizeBytes: number;
  updatedAt: string;
}

export interface WorldInfo {
  levelName: string;
  seed: string;
  worldType: string;
  totalSizeBytes: number;
  dimensions: WorldDimensionInfo[];
  datapacks: DatapackEntry[];
}

export type GameruleCategory = 'World' | 'Gameplay' | 'Mobs' | 'Drops' | 'Players';

export interface GameruleDef {
  name: string;
  category: GameruleCategory;
  type: 'boolean' | 'integer';
  defaultValue: boolean | number;
  description: string;
}

export const CURATED_GAMERULES: GameruleDef[] = [
  // World
  { name: 'doDaylightCycle', category: 'World', type: 'boolean', defaultValue: true, description: 'Advance the day-night cycle automatically.' },
  { name: 'doWeatherCycle', category: 'World', type: 'boolean', defaultValue: true, description: 'Allow weather to change automatically.' },
  { name: 'doFireTick', category: 'World', type: 'boolean', defaultValue: true, description: 'Allow fire to spread and extinguish naturally.' },
  { name: 'randomTickSpeed', category: 'World', type: 'integer', defaultValue: 3, description: 'Rate at which random block ticks occur per chunk section.' },
  { name: 'spawnRadius', category: 'World', type: 'integer', defaultValue: 10, description: 'Radius around world spawn where players can appear.' },
  { name: 'tntExplodes', category: 'World', type: 'boolean', defaultValue: true, description: 'Allow TNT blocks to detonate.' },

  // Gameplay
  { name: 'keepInventory', category: 'Gameplay', type: 'boolean', defaultValue: false, description: 'Players retain inventory items and XP after death.' },
  { name: 'pvp', category: 'Gameplay', type: 'boolean', defaultValue: true, description: 'Allow player-versus-player combat (where supported).' },
  { name: 'commandBlockOutput', category: 'Gameplay', type: 'boolean', defaultValue: true, description: 'Broadcast command block execution messages to operators.' },
  { name: 'sendCommandFeedback', category: 'Gameplay', type: 'boolean', defaultValue: true, description: 'Show feedback from player-executed commands.' },
  { name: 'logAdminCommands', category: 'Gameplay', type: 'boolean', defaultValue: true, description: 'Record operator commands in the server log.' },
  { name: 'maxEntityCramming', category: 'Gameplay', type: 'integer', defaultValue: 24, description: 'Maximum entities in one block before suffocation damage.' },
  { name: 'playersSleepingPercentage', category: 'Gameplay', type: 'integer', defaultValue: 100, description: 'Percentage of players required to sleep to skip the night.' },

  // Mobs
  { name: 'doMobSpawning', category: 'Mobs', type: 'boolean', defaultValue: true, description: 'Allow mobs to spawn naturally.' },
  { name: 'mobGriefing', category: 'Mobs', type: 'boolean', defaultValue: true, description: 'Allow mobs to modify blocks and pick up items.' },
  { name: 'doInsomnia', category: 'Mobs', type: 'boolean', defaultValue: true, description: 'Allow phantoms to spawn when players do not sleep.' },
  { name: 'doPatrolSpawning', category: 'Mobs', type: 'boolean', defaultValue: true, description: 'Allow pillager patrols to spawn.' },
  { name: 'doTraderSpawning', category: 'Mobs', type: 'boolean', defaultValue: true, description: 'Allow wandering traders to spawn.' },
  { name: 'disableRaids', category: 'Mobs', type: 'boolean', defaultValue: false, description: 'Prevent village raids from starting.' },
  { name: 'universalAnger', category: 'Mobs', type: 'boolean', defaultValue: false, description: 'Angered neutral mobs attack any nearby player.' },

  // Drops
  { name: 'doMobLoot', category: 'Drops', type: 'boolean', defaultValue: true, description: 'Allow mobs to drop items and experience when killed.' },
  { name: 'doTileDrops', category: 'Drops', type: 'boolean', defaultValue: true, description: 'Allow broken blocks to drop items.' },
  { name: 'doEntityDrops', category: 'Drops', type: 'boolean', defaultValue: true, description: 'Allow non-living entities (minecarts, boats) to drop items.' },
  { name: 'blockExplosionDropDecay', category: 'Drops', type: 'boolean', defaultValue: true, description: 'Destroy some blocks dropped by non-mob explosions.' },

  // Players
  { name: 'doImmediateRespawn', category: 'Players', type: 'boolean', defaultValue: false, description: 'Respawn players immediately without showing the death screen.' },
  { name: 'showDeathMessages', category: 'Players', type: 'boolean', defaultValue: true, description: 'Broadcast player death messages in chat.' },
  { name: 'naturalRegeneration', category: 'Players', type: 'boolean', defaultValue: true, description: 'Allow players to regenerate health naturally when fed.' },
  { name: 'fallDamage', category: 'Players', type: 'boolean', defaultValue: true, description: 'Enable fall damage for players.' },
  { name: 'fireDamage', category: 'Players', type: 'boolean', defaultValue: true, description: 'Enable fire and lava damage for players.' },
  { name: 'drowningDamage', category: 'Players', type: 'boolean', defaultValue: true, description: 'Enable drowning damage underwater.' },
  { name: 'freezeDamage', category: 'Players', type: 'boolean', defaultValue: true, description: 'Enable freezing damage from powder snow.' },
  { name: 'announceAdvancements', category: 'Players', type: 'boolean', defaultValue: true, description: 'Announce player advancements in chat.' },
  { name: 'spectatorsGenerateChunks', category: 'Players', type: 'boolean', defaultValue: true, description: 'Allow spectator-mode players to generate new chunks.' },
];

const CURATED_MAP = new Map<string, GameruleDef>(
  CURATED_GAMERULES.map((g) => [g.name, g]),
);

const BUKKIT_LOADERS = new Set([
  'paper',
  'spigot',
  'bukkit',
  'purpur',
  'folia',
  'leaf',
  'pufferfish',
]);

const IGNORED_ZIP_NAMES = new Set(['session.lock']);

export function isValidDimensionId(dim: string): dim is WorldDimensionId {
  return dim === 'overworld' || dim === 'nether' || dim === 'end';
}

export function isBukkitFamilyLoader(loader: string): boolean {
  return BUKKIT_LOADERS.has((loader ?? '').toLowerCase());
}

export function getActiveLevelName(serverDir: string): string {
  const props = readServerProperties(serverDir);
  const raw = props['level-name'];
  const name = raw !== undefined ? String(raw).trim() : 'world';
  return name || 'world';
}

export function sanitizeFolderName(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed === '.' || trimmed === '..') return null;
  if (/[/\\:\0]/.test(trimmed)) return null;
  if (/[\x00-\x1f\x7f]/.test(trimmed)) return null;
  if (trimmed.includes('..')) return null;
  return trimmed;
}

export function assertContainedPath(rootDir: string, targetPath: string): string {
  const resolvedRoot = fs.existsSync(rootDir) ? fs.realpathSync(rootDir) : path.resolve(rootDir);
  const resolvedTarget = path.resolve(targetPath);
  const rootWithSep = resolvedRoot.endsWith(path.sep) ? resolvedRoot : `${resolvedRoot}${path.sep}`;
  if (!resolvedTarget.startsWith(rootWithSep)) {
    throw new Error(`Unsafe path escapes server directory: "${targetPath}"`);
  }
  if (fs.existsSync(resolvedTarget)) {
    const realTarget = fs.realpathSync(resolvedTarget);
    if (!realTarget.startsWith(rootWithSep)) {
      throw new Error(`Unsafe symlink target escapes server directory: "${targetPath}"`);
    }
    return realTarget;
  }
  return resolvedTarget;
}

export function assertSafeZipEntry(targetRoot: string, entryName: string): string {
  if (entryName.includes('\0') || path.isAbsolute(entryName) || /^[a-zA-Z]:/.test(entryName)) {
    throw new Error(`Zip-slip rejected: unsafe absolute path "${entryName}"`);
  }
  const normalized = entryName.replace(/\\/g, '/');
  if (normalized.split('/').some((seg) => seg === '..')) {
    throw new Error(`Zip-slip rejected: path traversal in "${entryName}"`);
  }
  const resolved = path.resolve(targetRoot, normalized);
  const rootWithSep = targetRoot.endsWith(path.sep) ? targetRoot : `${targetRoot}${path.sep}`;
  if (resolved !== targetRoot && !resolved.startsWith(rootWithSep)) {
    throw new Error(`Zip-slip rejected: path escapes target directory "${entryName}"`);
  }
  return resolved;
}

export function detectDimensionPaths(
  serverDir: string,
  loader: string,
  levelName: string,
): Record<WorldDimensionId, { label: string; relPath: string; absPath: string }> {
  const overworldRel = levelName;
  const overworldAbs = path.resolve(serverDir, overworldRel);

  const pickExisting = (candidates: string[], fallback: string): string => {
    for (const rel of candidates) {
      if (fs.existsSync(path.resolve(serverDir, rel))) {
        return rel;
      }
    }
    return fallback;
  };

  let netherRel: string;
  let endRel: string;

  if (isBukkitFamilyLoader(loader)) {
    netherRel = pickExisting(
      [
        `${levelName}_nether`,
        path.join(levelName, 'DIM-1'),
        path.join(levelName, 'dimensions', 'minecraft', 'the_nether'),
      ],
      `${levelName}_nether`,
    );
    endRel = pickExisting(
      [
        `${levelName}_the_end`,
        path.join(levelName, 'DIM1'),
        path.join(levelName, 'dimensions', 'minecraft', 'the_end'),
      ],
      `${levelName}_the_end`,
    );
  } else {
    netherRel = pickExisting(
      [
        path.join(levelName, 'DIM-1'),
        path.join(levelName, 'dimensions', 'minecraft', 'the_nether'),
        `${levelName}_nether`,
      ],
      path.join(levelName, 'DIM-1'),
    );
    endRel = pickExisting(
      [
        path.join(levelName, 'DIM1'),
        path.join(levelName, 'dimensions', 'minecraft', 'the_end'),
        `${levelName}_the_end`,
      ],
      path.join(levelName, 'DIM1'),
    );
  }

  return {
    overworld: {
      label: 'Overworld',
      relPath: overworldRel.replace(/\\/g, '/'),
      absPath: overworldAbs,
    },
    nether: {
      label: 'The Nether',
      relPath: netherRel.replace(/\\/g, '/'),
      absPath: path.resolve(serverDir, netherRel),
    },
    end: {
      label: 'The End',
      relPath: endRel.replace(/\\/g, '/'),
      absPath: path.resolve(serverDir, endRel),
    },
  };
}

function getDirStats(dirPath: string): { sizeBytes: number; updatedAt: string | null } {
  if (!fs.existsSync(dirPath)) {
    return { sizeBytes: 0, updatedAt: null };
  }
  let sizeBytes = 0;
  let latestMs = 0;

  const walk = (cur: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (IGNORED_ZIP_NAMES.has(entry.name)) continue;
      const full = path.join(cur, entry.name);
      try {
        if (entry.isDirectory()) {
          walk(full);
        } else if (entry.isFile()) {
          const st = fs.statSync(full);
          sizeBytes += st.size;
          if (st.mtimeMs > latestMs) latestMs = st.mtimeMs;
        }
      } catch {
        // Ignore unreadable transient files
      }
    }
  };

  try {
    const rootStat = fs.statSync(dirPath);
    latestMs = rootStat.mtimeMs;
  } catch {
    return { sizeBytes: 0, updatedAt: null };
  }
  walk(dirPath);

  return {
    sizeBytes,
    updatedAt: latestMs > 0 ? new Date(latestMs).toISOString() : null,
  };
}

export function listDatapacks(serverDir: string, levelName: string): DatapackEntry[] {
  const dpDir = path.resolve(serverDir, levelName, 'datapacks');
  if (!fs.existsSync(dpDir)) return [];
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dpDir, { withFileTypes: true });
  } catch {
    return [];
  }

  const results: DatapackEntry[] = [];
  for (const entry of entries) {
    const full = path.join(dpDir, entry.name);
    try {
      if (entry.isFile() && entry.name.toLowerCase().endsWith('.zip')) {
        const st = fs.statSync(full);
        results.push({
          name: entry.name,
          type: 'zip',
          sizeBytes: st.size,
          updatedAt: st.mtime.toISOString(),
        });
      } else if (entry.isDirectory()) {
        const stats = getDirStats(full);
        results.push({
          name: entry.name,
          type: 'dir',
          sizeBytes: stats.sizeBytes,
          updatedAt: stats.updatedAt ?? fs.statSync(full).mtime.toISOString(),
        });
      }
    } catch {
      // Skip unreadable entry
    }
  }
  results.sort((a, b) => a.name.localeCompare(b.name));
  return results;
}

export function getWorldInfo(serverDir: string, loader: string): WorldInfo {
  const props = readServerProperties(serverDir);
  const levelName = String(props['level-name'] ?? 'world').trim() || 'world';
  const seed = props['level-seed'] !== undefined ? String(props['level-seed']) : '';
  const worldType = props['level-type'] !== undefined ? String(props['level-type']) : 'minecraft:normal';

  const dimMap = detectDimensionPaths(serverDir, loader, levelName);
  const order: WorldDimensionId[] = ['overworld', 'nether', 'end'];

  const dimensions: WorldDimensionInfo[] = order.map((id) => {
    const info = dimMap[id];
    const exists = fs.existsSync(info.absPath);
    const stats = exists ? getDirStats(info.absPath) : { sizeBytes: 0, updatedAt: null };
    return {
      id,
      label: info.label,
      path: info.relPath,
      exists,
      sizeBytes: stats.sizeBytes,
      updatedAt: stats.updatedAt,
    };
  });

  // Avoid double-counting DIM-1 / DIM1 if they sit inside overworld folder
  const overworldStats = dimensions[0];
  let totalSizeBytes = overworldStats.sizeBytes;
  const overworldPrefix = `${dimMap.overworld.relPath}/`;
  for (const dim of dimensions.slice(1)) {
    if (!dim.path.startsWith(overworldPrefix)) {
      totalSizeBytes += dim.sizeBytes;
    }
  }

  return {
    levelName,
    seed,
    worldType,
    totalSizeBytes,
    dimensions,
    datapacks: listDatapacks(serverDir, levelName),
  };
}

function collectDimensionFiles(rootDir: string, currentDir: string, out: Zippable): void {
  const entries = fs.readdirSync(currentDir, { withFileTypes: true });
  for (const entry of entries) {
    if (IGNORED_ZIP_NAMES.has(entry.name)) continue;
    const full = path.join(currentDir, entry.name);
    const rel = path.relative(rootDir, full).replace(/\\/g, '/');
    if (entry.isDirectory()) {
      collectDimensionFiles(rootDir, full, out);
    } else if (entry.isFile()) {
      out[rel] = new Uint8Array(fs.readFileSync(full));
    }
  }
}

export function zipDimensionBuffer(
  serverDir: string,
  loader: string,
  dimId: WorldDimensionId,
): { filename: string; buffer: Buffer } {
  const levelName = getActiveLevelName(serverDir);
  const dimMap = detectDimensionPaths(serverDir, loader, levelName);
  const dim = dimMap[dimId];
  const safePath = assertContainedPath(serverDir, dim.absPath);
  if (!fs.existsSync(safePath) || !fs.statSync(safePath).isDirectory()) {
    throw new Error(`Dimension "${dim.label}" does not exist on disk`);
  }

  const files: Zippable = {};
  collectDimensionFiles(safePath, safePath, files);
  const zipped = zipSync(files, { level: 6 });
  const safeBase = `${levelName}-${dimId}`.replace(/[^a-zA-Z0-9._-]/g, '_');
  return {
    filename: `${safeBase}.zip`,
    buffer: Buffer.from(zipped),
  };
}

export function resetDimensionFolder(
  serverDir: string,
  loader: string,
  dimId: WorldDimensionId,
): { deletedPath: string | null } {
  const levelName = getActiveLevelName(serverDir);
  const dimMap = detectDimensionPaths(serverDir, loader, levelName);
  const dim = dimMap[dimId];
  const safePath = assertContainedPath(serverDir, dim.absPath);
  if (!fs.existsSync(safePath)) {
    return { deletedPath: null };
  }
  fs.rmSync(safePath, { recursive: true, force: true });
  return { deletedPath: dim.relPath };
}

export function createNewWorldConfig(
  serverDir: string,
  loader: string,
  opts: {
    levelName: string;
    seed?: string;
    worldType?: string;
    wipeExisting?: boolean;
  },
): { levelName: string; wipedPaths: string[] } {
  const safeName = sanitizeFolderName(opts.levelName);
  if (!safeName) {
    throw new Error('Invalid world level-name. Avoid slashes, colons, or path traversal segments.');
  }

  const wipedPaths: string[] = [];
  if (opts.wipeExisting) {
    const dimMap = detectDimensionPaths(serverDir, loader, safeName);
    for (const dimId of ['end', 'nether', 'overworld'] as const) {
      const target = assertContainedPath(serverDir, dimMap[dimId].absPath);
      if (fs.existsSync(target)) {
        fs.rmSync(target, { recursive: true, force: true });
        wipedPaths.push(dimMap[dimId].relPath);
      }
    }
  }

  const updates: Record<string, PropertyValue> = { 'level-name': safeName };
  if (opts.seed !== undefined) updates['level-seed'] = opts.seed;
  if (opts.worldType !== undefined && opts.worldType.trim()) updates['level-type'] = opts.worldType.trim();
  writeServerProperties(serverDir, updates);

  return { levelName: safeName, wipedPaths };
}

export function extractWorldZip(
  serverDir: string,
  loader: string,
  filename: string,
  contentBase64: string,
  replaceExisting = false,
): { levelName: string; extractedFiles: number } {
  if (!filename.toLowerCase().endsWith('.zip')) {
    throw new Error('Uploaded file must be a .zip archive');
  }
  const rawBytes = new Uint8Array(Buffer.from(contentBase64, 'base64'));
  if (rawBytes.length === 0) {
    throw new Error('Uploaded archive is empty');
  }

  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(rawBytes);
  } catch {
    throw new Error('Invalid or corrupted .zip archive');
  }

  const entryNames = Object.keys(entries).map((n) => n.replace(/\\/g, '/'));
  // Find level.dat either at root or inside a single top-level folder
  let stripPrefix = '';
  if (entryNames.includes('level.dat')) {
    stripPrefix = '';
  } else {
    const levelDatMatches = entryNames.filter((n) => /^[^/]+\/level\.dat$/.test(n));
    if (levelDatMatches.length !== 1) {
      throw new Error('Archive must contain level.dat at the root or inside a single top-level folder');
    }
    stripPrefix = levelDatMatches[0].slice(0, levelDatMatches[0].indexOf('/') + 1);
  }

  const levelName = getActiveLevelName(serverDir);
  const safeLevelName = sanitizeFolderName(levelName);
  if (!safeLevelName) {
    throw new Error('Active level-name in server.properties is unsafe');
  }

  const targetDir = assertContainedPath(serverDir, path.resolve(serverDir, safeLevelName));
  if (fs.existsSync(targetDir) && !replaceExisting) {
    throw new Error(`World folder "${safeLevelName}" already exists. Enable replaceExisting to overwrite it.`);
  }

  // Validate all zip entries before touching disk (fail-fast zip-slip protection)
  const plannedWrites: Array<{ dest: string; data: Uint8Array }> = [];
  for (const [rawName, data] of Object.entries(entries)) {
    const normalized = rawName.replace(/\\/g, '/');
    if (normalized.endsWith('/')) continue;
    // Always verify raw entry name itself has no traversal
    assertSafeZipEntry(targetDir, normalized);
    if (stripPrefix && !normalized.startsWith(stripPrefix)) {
      continue;
    }
    const relative = stripPrefix ? normalized.slice(stripPrefix.length) : normalized;
    if (!relative) continue;
    const baseName = path.posix.basename(relative);
    if (IGNORED_ZIP_NAMES.has(baseName)) continue;
    const dest = assertSafeZipEntry(targetDir, relative);
    plannedWrites.push({ dest, data });
  }

  if (plannedWrites.length === 0) {
    throw new Error('No extractable files found in archive');
  }

  if (fs.existsSync(targetDir) && replaceExisting) {
    const dimMap = detectDimensionPaths(serverDir, loader, safeLevelName);
    for (const dimId of ['end', 'nether', 'overworld'] as const) {
      const p = assertContainedPath(serverDir, dimMap[dimId].absPath);
      if (fs.existsSync(p)) {
        fs.rmSync(p, { recursive: true, force: true });
      }
    }
  }

  fs.mkdirSync(targetDir, { recursive: true });
  for (const { dest, data } of plannedWrites) {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, data);
  }

  return { levelName: safeLevelName, extractedFiles: plannedWrites.length };
}

export function uploadDatapackZip(
  serverDir: string,
  filename: string,
  contentBase64: string,
): DatapackEntry {
  const safeName = sanitizeFolderName(filename);
  if (!safeName || !safeName.toLowerCase().endsWith('.zip')) {
    throw new Error('Datapack filename must be a safe .zip filename without path separators');
  }
  const rawBytes = new Uint8Array(Buffer.from(contentBase64, 'base64'));
  if (rawBytes.length === 0) {
    throw new Error('Uploaded datapack is empty');
  }

  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(rawBytes);
  } catch {
    throw new Error('Invalid or corrupted datapack .zip archive');
  }

  const dummyRoot = path.resolve(serverDir, '__datapack_check__');
  for (const entryName of Object.keys(entries)) {
    assertSafeZipEntry(dummyRoot, entryName);
  }

  const levelName = getActiveLevelName(serverDir);
  const dpDir = assertContainedPath(serverDir, path.resolve(serverDir, levelName, 'datapacks'));
  fs.mkdirSync(dpDir, { recursive: true });
  const targetFile = assertContainedPath(dpDir, path.join(dpDir, safeName));
  const tmpFile = `${targetFile}.tmp`;
  fs.writeFileSync(tmpFile, rawBytes);
  fs.renameSync(tmpFile, targetFile);

  const st = fs.statSync(targetFile);
  return {
    name: safeName,
    type: 'zip',
    sizeBytes: st.size,
    updatedAt: st.mtime.toISOString(),
  };
}

export function deleteDatapackEntry(serverDir: string, name: string): boolean {
  const safeName = sanitizeFolderName(name);
  if (!safeName) {
    throw new Error('Invalid datapack name');
  }
  const levelName = getActiveLevelName(serverDir);
  const dpDir = assertContainedPath(serverDir, path.resolve(serverDir, levelName, 'datapacks'));
  const target = assertContainedPath(dpDir, path.join(dpDir, safeName));
  if (!fs.existsSync(target)) {
    return false;
  }
  fs.rmSync(target, { recursive: true, force: true });
  return true;
}

export function validateGameruleInput(
  name: string,
  value: unknown,
): { ok: true; name: string; formattedValue: string } | { ok: false; message: string } {
  const cleanName = typeof name === 'string' ? name.trim() : '';
  if (!/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(cleanName)) {
    return { ok: false, message: 'Gamerule name must start with a letter and contain only letters, numbers, or underscores' };
  }

  const def = CURATED_MAP.get(cleanName);
  const expectedType = def?.type;

  if (expectedType === 'boolean') {
    if (typeof value === 'boolean') {
      return { ok: true, name: cleanName, formattedValue: value ? 'true' : 'false' };
    }
    if (value === 'true' || value === 'false') {
      return { ok: true, name: cleanName, formattedValue: value };
    }
    return { ok: false, message: `Gamerule "${cleanName}" expects a boolean value (true or false)` };
  }

  if (expectedType === 'integer') {
    const str = typeof value === 'number' ? String(value) : typeof value === 'string' ? value.trim() : '';
    if (!/^-?\d{1,9}$/.test(str)) {
      return { ok: false, message: `Gamerule "${cleanName}" expects an integer value` };
    }
    return { ok: true, name: cleanName, formattedValue: String(parseInt(str, 10)) };
  }

  // Fallback for valid custom/modded gamerules
  if (typeof value === 'boolean') {
    return { ok: true, name: cleanName, formattedValue: value ? 'true' : 'false' };
  }
  if (typeof value === 'number' && Number.isInteger(value) && Math.abs(value) < 1_000_000_000) {
    return { ok: true, name: cleanName, formattedValue: String(value) };
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed === 'true' || trimmed === 'false') {
      return { ok: true, name: cleanName, formattedValue: trimmed };
    }
    if (/^-?\d{1,9}$/.test(trimmed)) {
      return { ok: true, name: cleanName, formattedValue: String(parseInt(trimmed, 10)) };
    }
  }
  return { ok: false, message: 'Gamerule value must be a boolean or integer' };
}
