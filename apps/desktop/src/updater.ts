import { app, shell } from 'electron';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';

const DEFAULT_UPDATE_REPO = 'gabrieljamesbenedict/talos-mcserver-console';
const USER_AGENT = 'talos-desktop-updater';
const REQUEST_TIMEOUT_MS = 12_000;
const DOWNLOAD_TIMEOUT_MS = 180_000;

export type DesktopUpdateStatus = 'up-to-date' | 'update-available' | 'no-releases' | 'error';

export interface DesktopUpdateAsset {
  name: string;
  url: string;
  size: number;
}

export interface DesktopUpdateInfo {
  status: DesktopUpdateStatus;
  currentVersion: string;
  latestVersion?: string;
  releaseName?: string;
  releaseUrl?: string;
  notes?: string;
  publishedAt?: string;
  matchedAsset?: DesktopUpdateAsset | null;
  checksumAsset?: DesktopUpdateAsset | null;
  isPackaged: boolean;
  checkedAt: string;
  error?: string;
}

export interface DesktopUpdateInstallResult {
  ok: boolean;
  status: 'launched-installer' | 'opened-release-page' | 'up-to-date' | 'refused' | 'no-releases';
  message: string;
  sha256Verified?: boolean;
  filePath?: string;
}

interface GitHubReleaseAsset {
  name: string;
  browser_download_url: string;
  size: number;
}

interface GitHubReleaseResponse {
  tag_name?: string;
  name?: string;
  html_url?: string;
  body?: string;
  published_at?: string;
  assets?: GitHubReleaseAsset[];
}

function getRepo(): string {
  return process.env.TALOS_UPDATE_REPO?.trim() || DEFAULT_UPDATE_REPO;
}

function parseSemver(raw: string): { major: number; minor: number; patch: number; pre: string[] } | null {
  const cleaned = raw.trim().replace(/^v/i, '').split('+')[0];
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(cleaned);
  if (!m) return null;
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]), pre: m[4] ? m[4].split('.') : [] };
}

function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
  if (pa.major !== pb.major) return pa.major > pb.major ? 1 : -1;
  if (pa.minor !== pb.minor) return pa.minor > pb.minor ? 1 : -1;
  if (pa.patch !== pb.patch) return pa.patch > pb.patch ? 1 : -1;
  if (pa.pre.length === 0 && pb.pre.length === 0) return 0;
  if (pa.pre.length === 0) return 1;
  if (pb.pre.length === 0) return -1;
  const len = Math.max(pa.pre.length, pb.pre.length);
  for (let i = 0; i < len; i++) {
    const x = pa.pre[i];
    const y = pb.pre[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    if (x === y) continue;
    const nx = /^\d+$/.test(x);
    const ny = /^\d+$/.test(y);
    if (nx && ny) return Number(x) > Number(y) ? 1 : -1;
    if (nx && !ny) return -1;
    if (!nx && ny) return 1;
    return x > y ? 1 : -1;
  }
  return 0;
}

function matchDesktopAssets(assets: DesktopUpdateAsset[]): {
  matchedAsset: DesktopUpdateAsset | null;
  checksumAsset: DesktopUpdateAsset | null;
} {
  const platform = process.platform;
  const arch = process.arch;
  const archTokens =
    arch === 'x64' ? ['x64', 'amd64', 'x86_64'] : arch === 'arm64' ? ['arm64', 'aarch64'] : [arch.toLowerCase()];

  const isChecksum = (n: string) => {
    const l = n.toLowerCase();
    return l === 'sha256sums.txt' || l === 'sha256sums' || l.endsWith('.sha256') || l.endsWith('.sha256sum');
  };

  const isDesktop = (n: string) => {
    const l = n.toLowerCase();
    return !l.includes('talos-core') && (l.includes('desktop') || l.includes('setup') || l.includes('talos-console'));
  };

  const matchesOs = (n: string) => {
    const l = n.toLowerCase();
    if (platform === 'win32') return l.endsWith('.exe') || l.endsWith('.msi') || l.includes('win');
    if (platform === 'darwin') return l.endsWith('.dmg') || l.endsWith('.pkg') || l.includes('mac') || l.includes('darwin');
    return l.endsWith('.appimage') || l.endsWith('.deb') || l.endsWith('.rpm') || l.includes('linux');
  };

  const matchesArch = (n: string) => {
    const l = n.toLowerCase();
    const mentionsAny = ['x64', 'amd64', 'x86_64', 'arm64', 'aarch64', 'ia32', 'x86'].some((t) => l.includes(t));
    return !mentionsAny || archTokens.some((t) => l.includes(t));
  };

  const checksumAsset = assets.find((a) => isChecksum(a.name)) ?? null;
  const candidates = assets.filter((a) => isDesktop(a.name) && matchesOs(a.name) && matchesArch(a.name));
  const matchedAsset =
    candidates.find((a) =>
      platform === 'win32'
        ? a.name.toLowerCase().endsWith('.exe')
        : platform === 'darwin'
          ? a.name.toLowerCase().endsWith('.dmg')
          : a.name.toLowerCase().endsWith('.appimage'),
    ) ??
    candidates[0] ??
    null;

  return { matchedAsset, checksumAsset };
}

function parseSha256Sums(content: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const match = /^([0-9a-fA-F]{64})\s+\*?(.+)$/.exec(line);
    if (match) {
      map.set(path.basename(match[2].trim()), match[1].toLowerCase());
    }
  }
  return map;
}

function computeFileSha256(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (c) => hash.update(c));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex').toLowerCase()));
  });
}

function httpGetBuffer(url: string, timeoutMs = REQUEST_TIMEOUT_MS, redirects = 5): Promise<{ status: number; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const lib = url.startsWith('http://') ? http : https;
    const req = lib.get(
      url,
      { headers: { 'User-Agent': USER_AGENT, Accept: 'application/vnd.github+json' }, timeout: timeoutMs },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400 && res.headers.location && redirects > 0) {
          res.resume();
          resolve(httpGetBuffer(new URL(res.headers.location, url).toString(), timeoutMs, redirects - 1));
          return;
        }
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => resolve({ status, body: Buffer.concat(chunks) }));
        res.on('error', reject);
      },
    );
    req.on('timeout', () => req.destroy(new Error(`Request timed out after ${timeoutMs}ms`)));
    req.on('error', reject);
  });
}

function downloadFile(url: string, destPath: string, timeoutMs = DOWNLOAD_TIMEOUT_MS, redirects = 5): Promise<void> {
  return new Promise((resolve, reject) => {
    const lib = url.startsWith('http://') ? http : https;
    const req = lib.get(
      url,
      { headers: { 'User-Agent': USER_AGENT, Accept: 'application/octet-stream' }, timeout: timeoutMs },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400 && res.headers.location && redirects > 0) {
          res.resume();
          resolve(downloadFile(new URL(res.headers.location, url).toString(), destPath, timeoutMs, redirects - 1));
          return;
        }
        if (status < 200 || status >= 300) {
          res.resume();
          reject(new Error(`Download failed with HTTP ${status}`));
          return;
        }
        const tmp = `${destPath}.part`;
        const out = fs.createWriteStream(tmp);
        res.pipe(out);
        out.on('finish', () => {
          out.close((err) => {
            if (err) return reject(err);
            fs.renameSync(tmp, destPath);
            resolve();
          });
        });
        out.on('error', (err) => {
          out.close();
          try { fs.unlinkSync(tmp); } catch { /* ignore */ }
          reject(err);
        });
      },
    );
    req.on('timeout', () => req.destroy(new Error(`Download timed out after ${timeoutMs}ms`)));
    req.on('error', reject);
  });
}

export async function checkDesktopUpdate(): Promise<DesktopUpdateInfo> {
  const currentVersion = app.getVersion();
  const isPackaged = app.isPackaged;
  const checkedAt = new Date().toISOString();
  const repo = getRepo();
  const url = `https://api.github.com/repos/${repo}/releases/latest`;

  try {
    const res = await httpGetBuffer(url);
    if (res.status === 404) {
      return {
        status: 'no-releases',
        currentVersion,
        matchedAsset: null,
        checksumAsset: null,
        isPackaged,
        checkedAt,
      };
    }
    if (res.status < 200 || res.status >= 300) {
      return {
        status: 'error',
        currentVersion,
        isPackaged,
        checkedAt,
        error: `GitHub API returned HTTP ${res.status}`,
      };
    }

    const release = JSON.parse(res.body.toString('utf8')) as GitHubReleaseResponse;
    const rawTag = release.tag_name?.trim() ?? '';
    const latestVersion = rawTag.replace(/^v/i, '');
    const assets: DesktopUpdateAsset[] = (release.assets ?? []).map((a) => ({
      name: a.name,
      url: a.browser_download_url,
      size: a.size,
    }));
    const { matchedAsset, checksumAsset } = matchDesktopAssets(assets);
    const hasUpdate = latestVersion ? compareSemver(latestVersion, currentVersion) > 0 : false;

    return {
      status: hasUpdate ? 'update-available' : 'up-to-date',
      currentVersion,
      latestVersion: latestVersion || undefined,
      releaseName: release.name ?? (rawTag || undefined),
      releaseUrl: release.html_url,
      notes: release.body ?? '',
      publishedAt: release.published_at,
      matchedAsset,
      checksumAsset,
      isPackaged,
      checkedAt,
    };
  } catch (err) {
    return {
      status: 'error',
      currentVersion,
      isPackaged,
      checkedAt,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function installDesktopUpdate(): Promise<DesktopUpdateInstallResult> {
  if (!app.isPackaged) {
    return {
      ok: false,
      status: 'refused',
      message: 'Desktop self-update is disabled in dev mode (running via Electron binary).',
    };
  }

  const info = await checkDesktopUpdate();
  if (info.status === 'no-releases') {
    return { ok: false, status: 'no-releases', message: 'No published releases found on GitHub yet.' };
  }
  if (info.status === 'error') {
    throw new Error(info.error ?? 'Failed to check for desktop updates');
  }
  if (info.status === 'up-to-date') {
    return { ok: true, status: 'up-to-date', message: `Desktop client is already up to date (v${info.currentVersion}).` };
  }

  if (!info.matchedAsset) {
    if (info.releaseUrl) {
      await shell.openExternal(info.releaseUrl);
      return {
        ok: true,
        status: 'opened-release-page',
        message: 'No matching installer asset found for this platform. Opened the release page in your browser.',
      };
    }
    throw new Error(`No matching desktop installer asset found for ${process.platform}-${process.arch}`);
  }

  const updateDir = path.join(app.getPath('temp'), 'talos-update');
  fs.mkdirSync(updateDir, { recursive: true });
  const destPath = path.join(updateDir, info.matchedAsset.name);

  let expectedSha256: string | undefined;
  if (info.checksumAsset) {
    const res = await httpGetBuffer(info.checksumAsset.url);
    if (res.status >= 200 && res.status < 300) {
      expectedSha256 = parseSha256Sums(res.body.toString('utf8')).get(info.matchedAsset.name);
    }
  }

  await downloadFile(info.matchedAsset.url, destPath);

  let sha256Verified = false;
  if (expectedSha256) {
    const actual = await computeFileSha256(destPath);
    if (actual !== expectedSha256) {
      try { fs.unlinkSync(destPath); } catch { /* ignore */ }
      throw new Error(`SHA-256 verification failed for ${info.matchedAsset.name}: expected ${expectedSha256}, got ${actual}`);
    }
    sha256Verified = true;
  }

  const openErr = await shell.openPath(destPath);
  if (openErr) {
    throw new Error(`Failed to launch installer: ${openErr}`);
  }

  setTimeout(() => {
    app.quit();
  }, 600);

  return {
    ok: true,
    status: 'launched-installer',
    message: `Launched installer ${info.matchedAsset.name}. Talos Console will now close.`,
    sha256Verified,
    filePath: destPath,
  };
}
