import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

interface CpuSample {
  cpuTimeSec: number;
  wallMs: number;
}

const prevCpuSamples = new Map<number, CpuSample>();
const diskCache = new Map<string, { diskMb: number; expiresAt: number }>();

export async function getProcessStats(pid: number): Promise<{ ramUsedMb: number | null; cpuPercent: number | null }> {
  try {
    let rssBytes = 0;
    let cpuTimeSec = 0;

    if (process.platform === 'win32') {
      const { stdout } = await execFileAsync(
        'powershell.exe',
        [
          '-NoLogo',
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          `$p = Get-Process -Id ${pid} -ErrorAction Stop; "$($p.PrivateMemorySize64),$($p.WorkingSet64),$($p.TotalProcessorTime.TotalSeconds)"`,
        ],
        { timeout: 4000 },
      );
      const [privStr, wsStr, cpuStr] = stdout.trim().split(',');
      const privBytes = Number(privStr);
      const wsBytes = Number(wsStr);
      rssBytes = Number.isFinite(privBytes) && privBytes > 0 ? privBytes : wsBytes;
      cpuTimeSec = Number(cpuStr);
    } else if (process.platform === 'linux') {
      const status = await fs.promises.readFile(`/proc/${pid}/status`, 'utf8');
      const rssMatch = status.match(/VmRSS:\s+(\d+)\s+kB/);
      rssBytes = rssMatch ? Number(rssMatch[1]) * 1024 : 0;

      const stat = await fs.promises.readFile(`/proc/${pid}/stat`, 'utf8');
      const parts = stat.split(' ');
      const utime = Number(parts[13] ?? 0);
      const stime = Number(parts[14] ?? 0);
      cpuTimeSec = (utime + stime) / 100;
    } else {
      const { stdout } = await execFileAsync('ps', ['-o', 'rss=,pcpu=', '-p', String(pid)], { timeout: 2500 });
      const [rssKb, pcpu] = stdout.trim().split(/\s+/);
      return {
        ramUsedMb: rssKb ? Math.round(Number(rssKb) / 1024) : null,
        cpuPercent: pcpu ? Math.round(Number(pcpu) * 10) / 10 : null,
      };
    }

    const now = Date.now();
    const prev = prevCpuSamples.get(pid);
    prevCpuSamples.set(pid, { cpuTimeSec, wallMs: now });

    let cpuPercent: number | null = null;
    if (prev && now > prev.wallMs && Number.isFinite(cpuTimeSec)) {
      const elapsedSec = (now - prev.wallMs) / 1000;
      const deltaCpu = cpuTimeSec - prev.cpuTimeSec;
      cpuPercent = Math.max(0, Math.round((deltaCpu / elapsedSec) * 1000) / 10);
    }

    return {
      ramUsedMb: Number.isFinite(rssBytes) && rssBytes > 0 ? Math.round(rssBytes / 1024 / 1024) : null,
      cpuPercent,
    };
  } catch {
    prevCpuSamples.delete(pid);
    return { ramUsedMb: null, cpuPercent: null };
  }
}

async function computeDirSizeBytes(dir: string): Promise<number> {
  let total = 0;
  try {
    const entries = await fs.promises.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        total += await computeDirSizeBytes(full);
      } else if (entry.isFile()) {
        const st = await fs.promises.stat(full);
        total += st.size;
      }
    }
  } catch {
    // Ignore transient files/permissions
  }
  return total;
}

export async function getCachedDiskMb(dir: string, ttlMs = 30_000): Promise<number | null> {
  const now = Date.now();
  const cached = diskCache.get(dir);
  if (cached && cached.expiresAt > now) {
    return cached.diskMb;
  }
  if (!fs.existsSync(dir)) return null;
  const bytes = await computeDirSizeBytes(dir);
  const diskMb = Math.round(bytes / 1024 / 1024);
  diskCache.set(dir, { diskMb, expiresAt: now + ttlMs });
  return diskMb;
}
