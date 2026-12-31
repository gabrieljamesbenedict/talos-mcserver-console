import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import type { CoreConfig } from './config.js';

export const DEFAULT_UPDATE_REPO = 'gabrieljamesbenedict/talos-mcserver-console';
const DEFAULT_CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutes
const REQUEST_TIMEOUT_MS = 12_000;
const DOWNLOAD_TIMEOUT_MS = 120_000;
const USER_AGENT = 'talos-console-updater';

export type UpdateStatus = 'up-to-date' | 'update-available' | 'no-releases' | 'error';

export interface UpdateAsset {
  name: string;
  url: string;
  size: number;
  contentType?: string;
  kind?: 'core' | 'desktop' | 'checksums' | 'other';
}

export interface UpdateInfo {
  status: UpdateStatus;
  currentVersion: string;
  latestVersion?: string;
  releaseName?: string;
  releaseUrl?: string;
  notes?: string;
  publishedAt?: string;
  assets: UpdateAsset[];
  matchedCoreAsset?: UpdateAsset | null;
  matchedDesktopAsset?: UpdateAsset | null;
  checksumAsset?: UpdateAsset | null;
  isDevMode: boolean;
  checkedAt: string;
  error?: string;
}

export interface UpdateApplyResult {
  ok: boolean;
  status: 'restarting' | 'up-to-date' | 'no-releases' | 'refused';
  message: string;
  targetVersion?: string;
  stagedFile?: string;
  sha256Verified?: boolean;
  scriptPath?: string;
}

export interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
}

interface GitHubReleaseAsset {
  name: string;
  browser_download_url: string;
  size: number;
  content_type?: string;
}

interface GitHubReleaseResponse {
  tag_name?: string;
  name?: string;
  html_url?: string;
  body?: string;
  published_at?: string;
  assets?: GitHubReleaseAsset[];
}

export function resolveCurrentVersion(fallback = '0.1.0'): string {
  const envVersion = process.env.TALOS_VERSION?.trim();
  if (envVersion) return envVersion.replace(/^v/i, '');
  try {
    const pkgPath = path.resolve(import.meta.dirname, '..', 'package.json');
    if (fs.existsSync(pkgPath)) {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { version?: string };
      if (pkg.version?.trim()) return pkg.version.trim().replace(/^v/i, '');
    }
  } catch {
    // Ignore and fall back
  }
  return fallback;
}

export function resolveUpdateRepo(config?: Partial<CoreConfig>): string {
  const envRepo = process.env.TALOS_UPDATE_REPO?.trim();
  if (envRepo) return envRepo;
  const cfgRepo = config?.updateRepo?.trim();
  if (cfgRepo) return cfgRepo;
  return DEFAULT_UPDATE_REPO;
}

export function parseSemver(raw: string): ParsedSemver | null {
  const cleaned = raw.trim().replace(/^v/i, '').split('+')[0];
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(cleaned);
  if (!match) return null;
  const prerelease = match[4] ? match[4].split('.').filter(Boolean) : [];
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease,
  };
}

/**
 * Returns -1 if a < b, 0 if a === b, 1 if a > b.
 * Follows SemVer 2.0.0 precedence including prerelease identifiers.
 */
export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) {
    return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
  }
  if (pa.major !== pb.major) return pa.major > pb.major ? 1 : -1;
  if (pa.minor !== pb.minor) return pa.minor > pb.minor ? 1 : -1;
  if (pa.patch !== pb.patch) return pa.patch > pb.patch ? 1 : -1;

  // Release without prerelease has higher precedence than prerelease
  if (pa.prerelease.length === 0 && pb.prerelease.length === 0) return 0;
  if (pa.prerelease.length === 0) return 1;
  if (pb.prerelease.length === 0) return -1;

  const len = Math.max(pa.prerelease.length, pb.prerelease.length);
  for (let i = 0; i < len; i++) {
    const idA = pa.prerelease[i];
    const idB = pb.prerelease[i];
    if (idA === undefined) return -1;
    if (idB === undefined) return 1;
    if (idA === idB) continue;
    const numA = /^\d+$/.test(idA);
    const numB = /^\d+$/.test(idB);
    if (numA && numB) {
      return Number(idA) > Number(idB) ? 1 : -1;
    }
    if (numA && !numB) return -1;
    if (!numA && numB) return 1;
    return idA > idB ? 1 : -1;
  }
  return 0;
}

export function isNewerVersion(candidate: string, current: string): boolean {
  return compareSemver(candidate, current) > 0;
}

export function isPackagedBinary(execPath: string = process.execPath): boolean {
  const base = path.basename(execPath).toLowerCase();
  if (base === 'node' || base === 'node.exe' || base === 'nodejs' || base === 'nodejs.exe') {
    return false;
  }
  return true;
}

export function classifyPlatformTokens(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): { osTokens: string[]; archTokens: string[] } {
  const osTokens =
    platform === 'win32'
      ? ['win', 'windows']
      : platform === 'darwin'
        ? ['darwin', 'mac', 'macos', 'osx']
        : ['linux'];

  const archTokens =
    arch === 'x64'
      ? ['x64', 'amd64', 'x86_64']
      : arch === 'arm64'
        ? ['arm64', 'aarch64']
        : [arch.toLowerCase()];

  return { osTokens, archTokens };
}

export function matchReleaseAssets(
  assets: UpdateAsset[],
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): {
  assets: UpdateAsset[];
  coreAsset: UpdateAsset | null;
  desktopAsset: UpdateAsset | null;
  checksumAsset: UpdateAsset | null;
} {
  const { osTokens, archTokens } = classifyPlatformTokens(platform, arch);

  const isChecksum = (name: string) => {
    const n = name.toLowerCase();
    return n === 'sha256sums.txt' || n === 'sha256sums' || n.endsWith('.sha256') || n.endsWith('.sha256sum');
  };

  const matchesOs = (name: string) => {
    const n = name.toLowerCase();
    if (platform === 'win32' && (n.endsWith('.exe') || n.endsWith('.msi'))) return true;
    if (platform === 'darwin' && (n.endsWith('.dmg') || n.endsWith('.pkg'))) return true;
    if (platform === 'linux' && (n.endsWith('.appimage') || n.endsWith('.deb') || n.endsWith('.rpm'))) return true;
    return osTokens.some((t) => n.includes(t));
  };

  const matchesArch = (name: string) => {
    const n = name.toLowerCase();
    const mentionsAnyArch = ['x64', 'amd64', 'x86_64', 'arm64', 'aarch64', 'ia32', 'x86'].some((a) =>
      n.includes(a),
    );
    if (!mentionsAnyArch) return true; // Universal / single-arch asset
    return archTokens.some((t) => n.includes(t));
  };

  const classified: UpdateAsset[] = assets.map((asset) => {
    const n = asset.name.toLowerCase();
    let kind: UpdateAsset['kind'] = 'other';
    if (isChecksum(n)) {
      kind = 'checksums';
    } else if (n.includes('talos-core') || n.includes('core-')) {
      kind = 'core';
    } else if (n.includes('desktop') || n.includes('setup') || n.includes('talos-console')) {
      kind = 'desktop';
    }
    return { ...asset, kind };
  });

  const checksumAsset = classified.find((a) => a.kind === 'checksums') ?? null;

  const coreCandidates = classified.filter(
    (a) => a.kind === 'core' && matchesOs(a.name) && matchesArch(a.name),
  );
  // Prefer zip bundle (includes web/dist) over bare executable when both exist
  const coreAsset =
    coreCandidates.find((a) => a.name.toLowerCase().endsWith('.zip')) ??
    coreCandidates.find((a) => a.name.toLowerCase().endsWith('.tar.gz')) ??
    coreCandidates[0] ??
    null;

  const desktopCandidates = classified.filter(
    (a) => a.kind === 'desktop' && matchesOs(a.name) && matchesArch(a.name),
  );
  const desktopAsset =
    desktopCandidates.find((a) =>
      platform === 'win32'
        ? a.name.toLowerCase().endsWith('.exe')
        : platform === 'darwin'
          ? a.name.toLowerCase().endsWith('.dmg')
          : a.name.toLowerCase().endsWith('.appimage'),
    ) ??
    desktopCandidates[0] ??
    null;

  return { assets: classified, coreAsset, desktopAsset, checksumAsset };
}

export function parseSha256Sums(content: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    // Matches "<64-hex>  <filename>" or "<64-hex> *<filename>"
    const match = /^([0-9a-fA-F]{64})\s+\*?(.+)$/.exec(line);
    if (!match) continue;
    const hash = match[1].toLowerCase();
    const filename = path.basename(match[2].trim());
    map.set(filename, hash);
  }
  return map;
}

export function computeFileSha256(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex').toLowerCase()));
  });
}

function httpGetBuffer(url: string, timeoutMs = REQUEST_TIMEOUT_MS, redirectsLeft = 5): Promise<{ status: number; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const lib = url.startsWith('http://') ? http : https;
    const req = lib.get(
      url,
      {
        headers: {
          'User-Agent': USER_AGENT,
          Accept: 'application/vnd.github+json',
        },
        timeout: timeoutMs,
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400 && res.headers.location && redirectsLeft > 0) {
          res.resume();
          const nextUrl = new URL(res.headers.location, url).toString();
          resolve(httpGetBuffer(nextUrl, timeoutMs, redirectsLeft - 1));
          return;
        }
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => resolve({ status, body: Buffer.concat(chunks) }));
        res.on('error', reject);
      },
    );
    req.on('timeout', () => {
      req.destroy(new Error(`Request timed out after ${timeoutMs}ms`));
    });
    req.on('error', reject);
  });
}

function streamDownloadToFile(
  url: string,
  destPath: string,
  timeoutMs = DOWNLOAD_TIMEOUT_MS,
  redirectsLeft = 5,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const lib = url.startsWith('http://') ? http : https;
    const req = lib.get(
      url,
      {
        headers: {
          'User-Agent': USER_AGENT,
          Accept: 'application/octet-stream',
        },
        timeout: timeoutMs,
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400 && res.headers.location && redirectsLeft > 0) {
          res.resume();
          const nextUrl = new URL(res.headers.location, url).toString();
          resolve(streamDownloadToFile(nextUrl, destPath, timeoutMs, redirectsLeft - 1));
          return;
        }
        if (status < 200 || status >= 300) {
          res.resume();
          reject(new Error(`Download failed with HTTP ${status}`));
          return;
        }
        const tmpPath = `${destPath}.part`;
        const out = fs.createWriteStream(tmpPath);
        res.pipe(out);
        out.on('finish', () => {
          out.close((err) => {
            if (err) return reject(err);
            fs.renameSync(tmpPath, destPath);
            resolve();
          });
        });
        out.on('error', (err) => {
          out.close();
          try { fs.unlinkSync(tmpPath); } catch { /* ignore */ }
          reject(err);
        });
      },
    );
    req.on('timeout', () => {
      req.destroy(new Error(`Download timed out after ${timeoutMs}ms`));
    });
    req.on('error', reject);
  });
}

let cachedUpdate: { key: string; expiresAt: number; info: UpdateInfo } | null = null;

export function clearUpdateCache(): void {
  cachedUpdate = null;
}

export async function checkForUpdates(opts?: {
  currentVersion?: string;
  repo?: string;
  force?: boolean;
  cacheTtlMs?: number;
  platform?: NodeJS.Platform;
  arch?: string;
}): Promise<UpdateInfo> {
  const currentVersion = opts?.currentVersion ?? resolveCurrentVersion();
  const repo = opts?.repo ?? resolveUpdateRepo();
  const cacheTtlMs = opts?.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
  const platform = opts?.platform ?? process.platform;
  const arch = opts?.arch ?? process.arch;
  const isDevMode = !isPackagedBinary();
  const cacheKey = `${repo}@${currentVersion}:${platform}-${arch}`;

  if (!opts?.force && cachedUpdate && cachedUpdate.key === cacheKey && Date.now() < cachedUpdate.expiresAt) {
    return cachedUpdate.info;
  }

  const checkedAt = new Date().toISOString();
  const url = `https://api.github.com/repos/${repo}/releases/latest`;

  try {
    const res = await httpGetBuffer(url);
    if (res.status === 404) {
      const info: UpdateInfo = {
        status: 'no-releases',
        currentVersion,
        assets: [],
        matchedCoreAsset: null,
        matchedDesktopAsset: null,
        checksumAsset: null,
        isDevMode,
        checkedAt,
      };
      cachedUpdate = { key: cacheKey, expiresAt: Date.now() + cacheTtlMs, info };
      return info;
    }

    if (res.status < 200 || res.status >= 300) {
      const info: UpdateInfo = {
        status: 'error',
        currentVersion,
        assets: [],
        isDevMode,
        checkedAt,
        error: `GitHub API returned HTTP ${res.status}`,
      };
      return info;
    }

    const release = JSON.parse(res.body.toString('utf8')) as GitHubReleaseResponse;
    const rawTag = release.tag_name?.trim() ?? '';
    const latestVersion = rawTag.replace(/^v/i, '');
    const rawAssets: UpdateAsset[] = (release.assets ?? []).map((a) => ({
      name: a.name,
      url: a.browser_download_url,
      size: a.size,
      contentType: a.content_type,
    }));

    const matched = matchReleaseAssets(rawAssets, platform, arch);
    const hasUpdate = latestVersion ? isNewerVersion(latestVersion, currentVersion) : false;

    const info: UpdateInfo = {
      status: hasUpdate ? 'update-available' : 'up-to-date',
      currentVersion,
      latestVersion: latestVersion || undefined,
      releaseName: release.name ?? (rawTag || undefined),
      releaseUrl: release.html_url,
      notes: release.body ?? '',
      publishedAt: release.published_at,
      assets: matched.assets,
      matchedCoreAsset: matched.coreAsset,
      matchedDesktopAsset: matched.desktopAsset,
      checksumAsset: matched.checksumAsset,
      isDevMode,
      checkedAt,
    };

    cachedUpdate = { key: cacheKey, expiresAt: Date.now() + cacheTtlMs, info };
    return info;
  } catch (err) {
    return {
      status: 'error',
      currentVersion,
      assets: [],
      isDevMode,
      checkedAt,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function downloadAndVerifyAsset(
  assetUrl: string,
  expectedSha256: string | undefined,
  stagingDir: string,
  fileName?: string,
): Promise<{ filePath: string; sha256: string; verified: boolean }> {
  fs.mkdirSync(stagingDir, { recursive: true });
  const targetName = fileName ?? path.basename(new URL(assetUrl).pathname);
  const filePath = path.join(stagingDir, targetName);

  await streamDownloadToFile(assetUrl, filePath);

  const actualSha256 = await computeFileSha256(filePath);
  if (expectedSha256) {
    const normalizedExpected = expectedSha256.trim().toLowerCase();
    if (actualSha256 !== normalizedExpected) {
      try { fs.unlinkSync(filePath); } catch { /* ignore */ }
      throw new Error(
        `SHA-256 verification failed for ${targetName}: expected ${normalizedExpected}, got ${actualSha256}`,
      );
    }
    return { filePath, sha256: actualSha256, verified: true };
  }

  return { filePath, sha256: actualSha256, verified: false };
}

export async function stageCoreUpdate(opts: {
  dataDir: string;
  updateInfo: UpdateInfo;
}): Promise<{ filePath: string; sha256: string; verified: boolean; asset: UpdateAsset }> {
  const asset = opts.updateInfo.matchedCoreAsset;
  if (!asset) {
    throw new Error(`No matching core release asset found for ${process.platform}-${process.arch}`);
  }
  const version = opts.updateInfo.latestVersion ?? 'latest';
  const stagingDir = path.join(opts.dataDir, 'updates', version);

  let expectedSha256: string | undefined;
  if (opts.updateInfo.checksumAsset) {
    const res = await httpGetBuffer(opts.updateInfo.checksumAsset.url);
    if (res.status >= 200 && res.status < 300) {
      const sums = parseSha256Sums(res.body.toString('utf8'));
      expectedSha256 = sums.get(asset.name);
    }
  }

  const downloaded = await downloadAndVerifyAsset(asset.url, expectedSha256, stagingDir, asset.name);
  return { ...downloaded, asset };
}

export function generateApplyScript(opts: {
  platform: NodeJS.Platform;
  pid: number;
  stagedFile: string;
  targetExecPath: string;
  args?: string[];
  updatesRoot: string;
}): { scriptPath: string; content: string } {
  const isZip = opts.stagedFile.toLowerCase().endsWith('.zip');
  const args = opts.args ?? [];

  if (opts.platform === 'win32') {
    const scriptPath = path.join(opts.updatesRoot, 'apply-update.ps1');
    const esc = (s: string) => s.replace(/'/g, "''");
    const psArgs = args.map((a) => `'${esc(a)}'`).join(', ');
    const installDir = path.dirname(opts.targetExecPath);
    const lines = [
      `$ErrorActionPreference = 'Stop'`,
      `$targetPid = ${opts.pid}`,
      `while (Get-Process -Id $targetPid -ErrorAction SilentlyContinue) { Start-Sleep -Milliseconds 300 }`,
      `Start-Sleep -Milliseconds 400`,
      `$targetExe = '${esc(opts.targetExecPath)}'`,
      `$backupExe = "$targetExe.bak"`,
      `$staged = '${esc(opts.stagedFile)}'`,
      `$installDir = '${esc(installDir)}'`,
      `if (Test-Path $backupExe) { Remove-Item -Force $backupExe }`,
      `if (Test-Path $targetExe) { Move-Item -Force $targetExe $backupExe }`,
    ];
    if (isZip) {
      lines.push(
        `$extractDir = Join-Path '${esc(opts.updatesRoot)}' 'extracted'`,
        `if (Test-Path $extractDir) { Remove-Item -Recurse -Force $extractDir }`,
        `Expand-Archive -Path $staged -DestinationPath $extractDir -Force`,
        `$newExe = Get-ChildItem -Path $extractDir -Filter 'talos-core.exe' -Recurse | Select-Object -First 1`,
        `if (-not $newExe) { throw 'talos-core.exe not found in update archive' }`,
        `Move-Item -Force $newExe.FullName $targetExe`,
        `$newWeb = Get-ChildItem -Path $extractDir -Directory -Filter 'dist' -Recurse | Where-Object { $_.Parent.Name -eq 'web' } | Select-Object -First 1`,
        `if ($newWeb) {`,
        `  $destWeb = Join-Path $installDir 'web\\dist'`,
        `  if (Test-Path $destWeb) { Remove-Item -Recurse -Force $destWeb }`,
        `  New-Item -ItemType Directory -Force -Path (Split-Path $destWeb) | Out-Null`,
        `  Move-Item -Force $newWeb.FullName $destWeb`,
        `}`,
      );
    } else {
      lines.push(`Move-Item -Force $staged $targetExe`);
    }
    lines.push(
      `Start-Process -FilePath $targetExe${psArgs ? ` -ArgumentList @(${psArgs})` : ''}`,
    );
    return { scriptPath, content: lines.join('\r\n') + '\r\n' };
  }

  const scriptPath = path.join(opts.updatesRoot, 'apply-update.sh');
  const shQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
  const shArgs = args.map(shQuote).join(' ');
  const installDir = path.dirname(opts.targetExecPath);
  const lines = [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    `TARGET_PID=${opts.pid}`,
    'while kill -0 "$TARGET_PID" 2>/dev/null; do sleep 0.3; done',
    'sleep 0.4',
    `TARGET_BIN=${shQuote(opts.targetExecPath)}`,
    `BACKUP_BIN="${opts.targetExecPath}.bak"`,
    `STAGED=${shQuote(opts.stagedFile)}`,
    `INSTALL_DIR=${shQuote(installDir)}`,
    'rm -f "$BACKUP_BIN"',
    'if [ -f "$TARGET_BIN" ]; then mv -f "$TARGET_BIN" "$BACKUP_BIN"; fi',
  ];
  if (isZip) {
    lines.push(
      `EXTRACT_DIR=${shQuote(path.join(opts.updatesRoot, 'extracted'))}`,
      'rm -rf "$EXTRACT_DIR" && mkdir -p "$EXTRACT_DIR"',
      'unzip -o "$STAGED" -d "$EXTRACT_DIR"',
      'NEW_BIN="$(find "$EXTRACT_DIR" -type f -name "talos-core*" | head -n 1)"',
      'if [ -z "$NEW_BIN" ]; then echo "talos-core binary not found in archive" >&2; exit 1; fi',
      'chmod +x "$NEW_BIN"',
      'mv -f "$NEW_BIN" "$TARGET_BIN"',
      'if [ -d "$EXTRACT_DIR/web/dist" ]; then rm -rf "$INSTALL_DIR/web/dist" && mkdir -p "$INSTALL_DIR/web" && mv -f "$EXTRACT_DIR/web/dist" "$INSTALL_DIR/web/dist"; fi',
    );
  } else {
    lines.push('chmod +x "$STAGED"', 'mv -f "$STAGED" "$TARGET_BIN"');
  }
  lines.push(`exec "$TARGET_BIN"${shArgs ? ` ${shArgs}` : ''} &`);
  return { scriptPath, content: lines.join('\n') + '\n' };
}

export async function applyCoreUpdate(opts: {
  dataDir: string;
  config: CoreConfig;
  currentVersion?: string;
  onTriggerExit?: () => void;
}): Promise<UpdateApplyResult> {
  if (!isPackagedBinary()) {
    return {
      ok: false,
      status: 'refused',
      message: 'Self-update is disabled in dev mode (running via Node.js). Pull the latest changes and rebuild instead.',
    };
  }

  const info = await checkForUpdates({
    currentVersion: opts.currentVersion,
    repo: resolveUpdateRepo(opts.config),
    force: true,
  });

  if (info.status === 'no-releases') {
    return { ok: false, status: 'no-releases', message: 'No published releases found on GitHub yet.' };
  }
  if (info.status === 'error') {
    throw new Error(info.error ?? 'Failed to check for updates');
  }
  if (info.status === 'up-to-date') {
    return {
      ok: true,
      status: 'up-to-date',
      message: `Already running the latest version (${info.currentVersion}).`,
      targetVersion: info.currentVersion,
    };
  }

  const staged = await stageCoreUpdate({ dataDir: opts.dataDir, updateInfo: info });
  const updatesRoot = path.join(opts.dataDir, 'updates');
  fs.mkdirSync(updatesRoot, { recursive: true });

  const { scriptPath, content } = generateApplyScript({
    platform: process.platform,
    pid: process.pid,
    stagedFile: staged.filePath,
    targetExecPath: process.execPath,
    args: process.argv.slice(1),
    updatesRoot,
  });
  fs.writeFileSync(scriptPath, content, { encoding: 'utf8', mode: 0o755 });

  if (process.platform === 'win32') {
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath],
      { detached: true, stdio: 'ignore' },
    );
    child.unref();
  } else {
    const child = spawn('/bin/sh', [scriptPath], { detached: true, stdio: 'ignore' });
    child.unref();
  }

  if (opts.onTriggerExit) {
    setTimeout(() => opts.onTriggerExit!(), 500);
  }

  return {
    ok: true,
    status: 'restarting',
    message: `Downloaded v${info.latestVersion}. Restarting Talos Core to apply update...`,
    targetVersion: info.latestVersion,
    stagedFile: staged.filePath,
    sha256Verified: staged.verified,
    scriptPath,
  };
}
