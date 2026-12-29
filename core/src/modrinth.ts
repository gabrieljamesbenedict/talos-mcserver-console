import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const MODRINTH_API = 'https://api.modrinth.com/v2';
const USER_AGENT = 'talos-mcserver-console/0.1.0';

export function getModSubdir(loader: string): 'plugins' | 'mods' {
  return loader === 'paper' ? 'plugins' : 'mods';
}

function getSafeTargetPath(serverDir: string, loader: string, filename: string): string {
  const base = path.basename(filename);
  if (base !== filename || base === '.' || base === '..' || filename.includes('\0')) {
    throw new Error(`Invalid filename: ${filename}`);
  }
  const subdir = path.join(serverDir, getModSubdir(loader));
  fs.mkdirSync(subdir, { recursive: true });
  return path.join(subdir, base);
}

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT } });
  if (!res.ok) {
    throw new Error(`Modrinth API HTTP ${res.status} for ${url}`);
  }
  return (await res.json()) as T;
}

export interface ModrinthSearchHit {
  project_id: string;
  slug: string;
  title: string;
  description: string;
  downloads: number;
  icon_url?: string;
  categories?: string[];
  versions?: string[];
}

export async function searchModrinth(
  query: string,
  opts?: { loader?: string; mcVersion?: string; limit?: number; offset?: number },
): Promise<{ hits: ModrinthSearchHit[]; total_hits: number }> {
  const facets: string[][] = [];
  if (opts?.loader) facets.push([`categories:${opts.loader}`]);
  if (opts?.mcVersion) facets.push([`versions:${opts.mcVersion}`]);

  const params = new URLSearchParams({
    query,
    limit: String(Math.min(50, Math.max(1, opts?.limit ?? 20))),
    offset: String(Math.max(0, opts?.offset ?? 0)),
  });
  if (facets.length > 0) {
    params.set('facets', JSON.stringify(facets));
  }

  return fetchJson(`${MODRINTH_API}/search?${params.toString()}`);
}

export interface ModrinthVersionFile {
  url: string;
  filename: string;
  primary: boolean;
  size: number;
  hashes: { sha512?: string; sha1?: string };
}

export interface ModrinthVersion {
  id: string;
  project_id: string;
  name: string;
  version_number: string;
  game_versions: string[];
  loaders: string[];
  files: ModrinthVersionFile[];
}

export async function getProjectVersions(
  projectId: string,
  opts?: { loader?: string; mcVersion?: string },
): Promise<ModrinthVersion[]> {
  const params = new URLSearchParams();
  if (opts?.loader) params.set('loaders', JSON.stringify([opts.loader]));
  if (opts?.mcVersion) params.set('game_versions', JSON.stringify([opts.mcVersion]));
  const qs = params.toString();
  return fetchJson(`${MODRINTH_API}/project/${encodeURIComponent(projectId)}/version${qs ? `?${qs}` : ''}`);
}

export async function installModrinthVersion(
  serverDir: string,
  loader: string,
  versionId: string,
): Promise<{ filename: string; path: string; size: number; versionId: string }> {
  const version = await fetchJson<ModrinthVersion>(`${MODRINTH_API}/version/${encodeURIComponent(versionId)}`);
  const file = version.files.find((f) => f.primary) ?? version.files[0];
  if (!file) throw new Error(`Modrinth version ${versionId} has no downloadable files`);

  const targetPath = getSafeTargetPath(serverDir, loader, file.filename);
  const tmpPath = `${targetPath}.tmp`;

  const res = await fetch(file.url, { headers: { 'User-Agent': USER_AGENT } });
  if (!res.ok || !res.body) {
    throw new Error(`Failed to download ${file.filename}: HTTP ${res.status}`);
  }

  const hashAlgo = file.hashes.sha512 ? 'sha512' : file.hashes.sha1 ? 'sha1' : null;
  const expected = file.hashes.sha512 ?? file.hashes.sha1;
  const hasher = hashAlgo ? crypto.createHash(hashAlgo) : null;

  const out = fs.createWriteStream(tmpPath);
  try {
    for await (const chunk of res.body as AsyncIterable<Uint8Array>) {
      const buf = Buffer.from(chunk);
      if (hasher) hasher.update(buf);
      if (!out.write(buf)) {
        await new Promise<void>((resolve) => out.once('drain', resolve));
      }
    }
    await new Promise<void>((resolve, reject) => {
      out.end((err?: Error | null) => (err ? reject(err) : resolve()));
    });
    if (hasher && expected) {
      const actual = hasher.digest('hex').toLowerCase();
      if (actual !== expected.toLowerCase()) {
        throw new Error(`Checksum mismatch for ${file.filename}`);
      }
    }
    fs.renameSync(tmpPath, targetPath);
    return { filename: path.basename(targetPath), path: targetPath, size: file.size, versionId };
  } catch (err) {
    out.destroy();
    try { fs.rmSync(tmpPath, { force: true }); } catch { /* ignore */ }
    throw err;
  }
}

export interface InstalledModEntry {
  filename: string;
  enabled: boolean;
  size: number;
  updatedAt: string;
}

export function listInstalledMods(serverDir: string, loader: string): InstalledModEntry[] {
  const subdir = path.join(serverDir, getModSubdir(loader));
  if (!fs.existsSync(subdir)) return [];
  const entries = fs.readdirSync(subdir, { withFileTypes: true });
  const results: InstalledModEntry[] = [];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    if (!entry.name.endsWith('.jar') && !entry.name.endsWith('.jar.disabled')) continue;
    const stat = fs.statSync(path.join(subdir, entry.name));
    results.push({
      filename: entry.name,
      enabled: entry.name.endsWith('.jar'),
      size: stat.size,
      updatedAt: stat.mtime.toISOString(),
    });
  }
  return results.sort((a, b) => a.filename.localeCompare(b.filename));
}

export function toggleInstalledMod(
  serverDir: string,
  loader: string,
  filename: string,
): { filename: string; enabled: boolean } {
  const currentPath = getSafeTargetPath(serverDir, loader, filename);
  if (!fs.existsSync(currentPath)) {
    throw new Error(`Mod/plugin not found: ${filename}`);
  }
  let nextName: string;
  let enabled: boolean;
  if (filename.endsWith('.jar.disabled')) {
    nextName = filename.slice(0, -'.disabled'.length);
    enabled = true;
  } else if (filename.endsWith('.jar')) {
    nextName = `${filename}.disabled`;
    enabled = false;
  } else {
    throw new Error(`Unsupported file extension: ${filename}`);
  }
  const nextPath = getSafeTargetPath(serverDir, loader, nextName);
  fs.renameSync(currentPath, nextPath);
  return { filename: nextName, enabled };
}

export function deleteInstalledMod(serverDir: string, loader: string, filename: string): boolean {
  const targetPath = getSafeTargetPath(serverDir, loader, filename);
  if (!fs.existsSync(targetPath)) return false;
  fs.rmSync(targetPath, { force: true });
  return true;
}
