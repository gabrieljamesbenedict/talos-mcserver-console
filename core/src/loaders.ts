import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { discoverJavaRuntimes } from './java.js';

const execFileAsync = promisify(execFile);

export type SupportedLoader = 'vanilla' | 'paper' | 'fabric' | 'forge' | 'neoforge';

export const SUPPORTED_LOADERS: readonly SupportedLoader[] = [
  'vanilla',
  'paper',
  'fabric',
  'forge',
  'neoforge',
] as const;

export function isSupportedLoader(value: string): value is SupportedLoader {
  return (SUPPORTED_LOADERS as readonly string[]).includes(value);
}

export interface LoaderProgressEvent {
  phase: 'resolving' | 'downloading' | 'installing' | 'done' | 'error';
  message: string;
  percent?: number;
}

export interface InstallLoaderResult {
  loader: SupportedLoader;
  mcVersion: string;
  loaderVersion?: string;
  jarPath?: string;
}

const USER_AGENT = 'talos-mcserver-console/0.1.0';

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT } });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} fetching ${url}`);
  }
  return (await res.json()) as T;
}

async function downloadFile(
  url: string,
  destPath: string,
  opts?: {
    expectedHash?: string;
    hashAlgorithm?: 'sha1' | 'sha256';
    onProgress?: (percent: number) => void;
  },
): Promise<void> {
  const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT } });
  if (!res.ok || !res.body) {
    throw new Error(`HTTP ${res.status} downloading ${url}`);
  }

  const totalBytes = Number(res.headers.get('content-length') ?? 0);
  const tmpPath = `${destPath}.tmp`;
  const hasher = opts?.expectedHash && opts.hashAlgorithm
    ? crypto.createHash(opts.hashAlgorithm)
    : null;

  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  const out = fs.createWriteStream(tmpPath);

  let downloaded = 0;
  let lastPercent = -1;
  try {
    for await (const chunk of res.body as AsyncIterable<Uint8Array>) {
      const buf = Buffer.from(chunk);
      if (hasher) hasher.update(buf);
      downloaded += buf.length;
      if (!out.write(buf)) {
        await new Promise<void>((resolve) => out.once('drain', resolve));
      }
      if (totalBytes > 0 && opts?.onProgress) {
        const pct = Math.min(100, Math.floor((downloaded / totalBytes) * 100));
        if (pct !== lastPercent) {
          lastPercent = pct;
          opts.onProgress(pct);
        }
      }
    }
    await new Promise<void>((resolve, reject) => {
      out.end((err?: Error | null) => (err ? reject(err) : resolve()));
    });

    if (hasher && opts?.expectedHash) {
      const actual = hasher.digest('hex').toLowerCase();
      if (actual !== opts.expectedHash.toLowerCase()) {
        throw new Error(`Checksum mismatch for ${path.basename(destPath)}: expected ${opts.expectedHash}, got ${actual}`);
      }
    }

    fs.renameSync(tmpPath, destPath);
  } catch (err) {
    out.destroy();
    try { fs.rmSync(tmpPath, { force: true }); } catch { /* ignore */ }
    throw err;
  }
}

function getJavaExecutable(): string {
  const runtimes = discoverJavaRuntimes();
  if (runtimes.length === 0) {
    throw new Error('No Java runtime found on host; required to install Forge/NeoForge');
  }
  return runtimes[0].path;
}

async function installVanilla(
  serverDir: string,
  mcVersion: string,
  onProgress?: (ev: LoaderProgressEvent) => void,
): Promise<InstallLoaderResult> {
  onProgress?.({ phase: 'resolving', message: `Resolving Vanilla ${mcVersion} manifest` });
  const manifest = await fetchJson<{
    versions: Array<{ id: string; url: string }>;
  }>('https://piston-meta.mojang.com/mc/game/version_manifest_v2.json');

  const entry = manifest.versions.find((v) => v.id === mcVersion);
  if (!entry) throw new Error(`Vanilla version not found: ${mcVersion}`);

  const meta = await fetchJson<{
    downloads?: { server?: { url: string; sha1: string } };
  }>(entry.url);
  if (!meta.downloads?.server) {
    throw new Error(`No server jar available for Vanilla ${mcVersion}`);
  }

  const jarPath = path.join(serverDir, 'server.jar');
  onProgress?.({ phase: 'downloading', message: `Downloading Vanilla ${mcVersion} server.jar`, percent: 0 });
  await downloadFile(meta.downloads.server.url, jarPath, {
    expectedHash: meta.downloads.server.sha1,
    hashAlgorithm: 'sha1',
    onProgress: (percent) => onProgress?.({ phase: 'downloading', message: `Downloading Vanilla ${mcVersion}`, percent }),
  });
  return { loader: 'vanilla', mcVersion, jarPath };
}

async function installPaper(
  serverDir: string,
  mcVersion: string,
  onProgress?: (ev: LoaderProgressEvent) => void,
): Promise<InstallLoaderResult> {
  onProgress?.({ phase: 'resolving', message: `Resolving Paper ${mcVersion} builds (Fill v3)` });
  const builds = await fetchJson<
    Array<{
      id: number;
      channel: string;
      downloads?: { 'server:default'?: { name: string; url: string; checksums?: { sha256?: string } } };
    }>
  >(`https://fill.papermc.io/v3/projects/paper/versions/${encodeURIComponent(mcVersion)}/builds`);

  if (!Array.isArray(builds) || builds.length === 0) {
    throw new Error(`No Paper builds found for Minecraft ${mcVersion}`);
  }
  const chosen = builds.find((b) => b.channel === 'STABLE' && b.downloads?.['server:default']) ?? builds.find((b) => b.downloads?.['server:default']);
  const dl = chosen?.downloads?.['server:default'];
  if (!chosen || !dl) {
    throw new Error(`No downloadable Paper server jar found for Minecraft ${mcVersion}`);
  }

  const jarPath = path.join(serverDir, 'server.jar');
  onProgress?.({ phase: 'downloading', message: `Downloading Paper ${mcVersion} build ${chosen.id}`, percent: 0 });
  await downloadFile(dl.url, jarPath, {
    expectedHash: dl.checksums?.sha256,
    hashAlgorithm: 'sha256',
    onProgress: (percent) => onProgress?.({ phase: 'downloading', message: `Downloading Paper ${mcVersion} #${chosen.id}`, percent }),
  });
  return { loader: 'paper', mcVersion, loaderVersion: String(chosen.id), jarPath };
}

async function installFabric(
  serverDir: string,
  mcVersion: string,
  onProgress?: (ev: LoaderProgressEvent) => void,
): Promise<InstallLoaderResult> {
  onProgress?.({ phase: 'resolving', message: `Resolving Fabric loader for ${mcVersion}` });
  const loaders = await fetchJson<Array<{ loader: { version: string; stable: boolean } }>>(
    `https://meta.fabricmc.net/v2/versions/loader/${encodeURIComponent(mcVersion)}`,
  );
  const chosenLoader = loaders.find((l) => l.loader.stable) ?? loaders[0];
  if (!chosenLoader) throw new Error(`No Fabric loader found for Minecraft ${mcVersion}`);

  const installers = await fetchJson<Array<{ version: string; stable: boolean }>>(
    'https://meta.fabricmc.net/v2/versions/installer',
  );
  const chosenInstaller = installers.find((i) => i.stable) ?? installers[0];
  if (!chosenInstaller) throw new Error('No Fabric installer found');

  const url = `https://meta.fabricmc.net/v2/versions/loader/${encodeURIComponent(mcVersion)}/${encodeURIComponent(chosenLoader.loader.version)}/${encodeURIComponent(chosenInstaller.version)}/server/jar`;
  const jarPath = path.join(serverDir, 'server.jar');

  onProgress?.({ phase: 'downloading', message: `Downloading Fabric ${chosenLoader.loader.version}`, percent: 0 });
  await downloadFile(url, jarPath, {
    onProgress: (percent) => onProgress?.({ phase: 'downloading', message: `Downloading Fabric server jar`, percent }),
  });
  return { loader: 'fabric', mcVersion, loaderVersion: chosenLoader.loader.version, jarPath };
}

async function installForge(
  serverDir: string,
  mcVersion: string,
  onProgress?: (ev: LoaderProgressEvent) => void,
): Promise<InstallLoaderResult> {
  onProgress?.({ phase: 'resolving', message: `Resolving Forge for ${mcVersion}` });
  const promos = await fetchJson<{ promos: Record<string, string> }>(
    'https://files.minecraftforge.net/net/minecraftforge/forge/promotions_slim.json',
  );
  const forgeVersion = promos.promos[`${mcVersion}-recommended`] ?? promos.promos[`${mcVersion}-latest`];
  if (!forgeVersion) throw new Error(`No Forge build found for Minecraft ${mcVersion}`);

  const fullVer = `${mcVersion}-${forgeVersion}`;
  const installerName = `forge-${fullVer}-installer.jar`;
  const installerPath = path.join(serverDir, installerName);
  const url = `https://maven.minecraftforge.net/net/minecraftforge/forge/${encodeURIComponent(fullVer)}/${encodeURIComponent(installerName)}`;

  onProgress?.({ phase: 'downloading', message: `Downloading Forge ${fullVer} installer`, percent: 0 });
  await downloadFile(url, installerPath, {
    onProgress: (percent) => onProgress?.({ phase: 'downloading', message: `Downloading Forge installer`, percent }),
  });

  onProgress?.({ phase: 'installing', message: `Running Forge ${fullVer} installer` });
  const javaExe = getJavaExecutable();
  await execFileAsync(javaExe, ['-jar', installerPath, '--installServer'], {
    cwd: serverDir,
    maxBuffer: 50 * 1024 * 1024,
  });
  try { fs.rmSync(installerPath, { force: true }); } catch { /* ignore */ }

  return { loader: 'forge', mcVersion, loaderVersion: forgeVersion };
}

async function installNeoForge(
  serverDir: string,
  mcVersion: string,
  onProgress?: (ev: LoaderProgressEvent) => void,
): Promise<InstallLoaderResult> {
  onProgress?.({ phase: 'resolving', message: `Resolving NeoForge for ${mcVersion}` });
  const parts = mcVersion.split('.');
  const prefix = parts.length >= 2 && parts[0] === '1'
    ? `${parts[1]}.${parts[2] ?? '0'}.`
    : `${mcVersion}.`;

  const data = await fetchJson<{ versions: string[] }>(
    'https://maven.neoforged.net/api/maven/versions/releases/net/neoforged/neoforge',
  );
  const matching = data.versions.filter((v) => v.startsWith(prefix));
  if (matching.length === 0) {
    throw new Error(`No NeoForge release found for Minecraft ${mcVersion} (prefix ${prefix})`);
  }
  const nfVersion = matching[matching.length - 1];
  const installerName = `neoforge-${nfVersion}-installer.jar`;
  const installerPath = path.join(serverDir, installerName);
  const url = `https://maven.neoforged.net/releases/net/neoforged/neoforge/${encodeURIComponent(nfVersion)}/${encodeURIComponent(installerName)}`;

  onProgress?.({ phase: 'downloading', message: `Downloading NeoForge ${nfVersion} installer`, percent: 0 });
  await downloadFile(url, installerPath, {
    onProgress: (percent) => onProgress?.({ phase: 'downloading', message: `Downloading NeoForge installer`, percent }),
  });

  onProgress?.({ phase: 'installing', message: `Running NeoForge ${nfVersion} installer` });
  const javaExe = getJavaExecutable();
  await execFileAsync(javaExe, ['-jar', installerPath, '--installServer'], {
    cwd: serverDir,
    maxBuffer: 50 * 1024 * 1024,
  });
  try { fs.rmSync(installerPath, { force: true }); } catch { /* ignore */ }

  return { loader: 'neoforge', mcVersion, loaderVersion: nfVersion };
}

export interface LoaderVersionsResult {
  loader: SupportedLoader;
  versions: string[];
  latest: string | null;
  cachedAt: string;
}

const LOADER_VERSIONS_TTL_MS = 15 * 60_000;
const loaderVersionsCache = new Map<string, { expiresAt: number; result: LoaderVersionsResult }>();

function compareMcVersionsDesc(a: string, b: string): number {
  const pa = a.split(/[^0-9]+/).filter(Boolean).map(Number);
  const pb = b.split(/[^0-9]+/).filter(Boolean).map(Number);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const diff = (pb[i] ?? 0) - (pa[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return b.localeCompare(a);
}

export async function listLoaderVersions(
  loader: SupportedLoader,
  opts?: { includeSnapshots?: boolean },
): Promise<LoaderVersionsResult> {
  const includeSnapshots = Boolean(opts?.includeSnapshots);
  const cacheKey = `${loader}:${includeSnapshots ? 'all' : 'release'}`;
  const cached = loaderVersionsCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.result;
  }

  let versions: string[] = [];
  switch (loader) {
    case 'vanilla': {
      const manifest = await fetchJson<{
        versions: Array<{ id: string; type: string }>;
      }>('https://piston-meta.mojang.com/mc/game/version_manifest_v2.json');
      versions = manifest.versions
        .filter((v) => includeSnapshots || v.type === 'release')
        .map((v) => v.id);
      break;
    }
    case 'paper': {
      const project = await fetchJson<{ versions: string[] | Record<string, string[]> }>(
        'https://fill.papermc.io/v3/projects/paper',
      );
      const raw = Array.isArray(project.versions)
        ? project.versions
        : Object.values(project.versions ?? {}).flat();
      versions = [...new Set(raw)].sort(compareMcVersionsDesc);
      break;
    }
    case 'fabric': {
      const gameVersions = await fetchJson<Array<{ version: string; stable: boolean }>>(
        'https://meta.fabricmc.net/v2/versions/game',
      );
      versions = gameVersions
        .filter((v) => includeSnapshots || v.stable)
        .map((v) => v.version);
      break;
    }
    case 'forge': {
      const promos = await fetchJson<{ promos: Record<string, string> }>(
        'https://files.minecraftforge.net/net/minecraftforge/forge/promotions_slim.json',
      );
      const mcSet = new Set<string>();
      for (const key of Object.keys(promos.promos ?? {})) {
        const mc = key.replace(/-(recommended|latest)$/, '');
        if (mc) mcSet.add(mc);
      }
      versions = [...mcSet].sort(compareMcVersionsDesc);
      break;
    }
    case 'neoforge': {
      const data = await fetchJson<{ versions: string[] }>(
        'https://maven.neoforged.net/api/maven/versions/releases/net/neoforged/neoforge',
      );
      const mcSet = new Set<string>();
      for (const nfVer of data.versions ?? []) {
        if (!includeSnapshots && /beta|alpha|snapshot/i.test(nfVer)) continue;
        const parts = nfVer.split('.');
        if (parts.length >= 2 && /^\d+$/.test(parts[0]) && /^\d+$/.test(parts[1])) {
          const major = Number(parts[0]);
          const minor = Number(parts[1]);
          if (major >= 20) {
            mcSet.add(minor === 0 ? `1.${major}` : `1.${major}.${minor}`);
          }
        }
      }
      versions = [...mcSet].sort(compareMcVersionsDesc);
      break;
    }
  }

  const result: LoaderVersionsResult = {
    loader,
    versions,
    latest: versions[0] ?? null,
    cachedAt: new Date().toISOString(),
  };
  loaderVersionsCache.set(cacheKey, { expiresAt: Date.now() + LOADER_VERSIONS_TTL_MS, result });
  return result;
}

export async function installServerLoader(
  loader: SupportedLoader,
  mcVersion: string,
  serverDir: string,
  onProgress?: (ev: LoaderProgressEvent) => void,
): Promise<InstallLoaderResult> {
  fs.mkdirSync(serverDir, { recursive: true });
  try {
    let result: InstallLoaderResult;
    switch (loader) {
      case 'vanilla':
        result = await installVanilla(serverDir, mcVersion, onProgress);
        break;
      case 'paper':
        result = await installPaper(serverDir, mcVersion, onProgress);
        break;
      case 'fabric':
        result = await installFabric(serverDir, mcVersion, onProgress);
        break;
      case 'forge':
        result = await installForge(serverDir, mcVersion, onProgress);
        break;
      case 'neoforge':
        result = await installNeoForge(serverDir, mcVersion, onProgress);
        break;
    }
    onProgress?.({ phase: 'done', message: `Installed ${loader} ${mcVersion}`, percent: 100 });
    return result;
  } catch (err) {
    onProgress?.({
      phase: 'error',
      message: err instanceof Error ? err.message : String(err),
    });
    throw err;
  }
}
