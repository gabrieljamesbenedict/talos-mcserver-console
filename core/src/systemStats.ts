import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

interface CpuSample {
  cpuTimeSec: number;
  wallMs: number;
}

export interface StorageBreakdown {
  totalMb: number;
  worldMb: number;
  addonsMb: number;
  backupsMb: number;
  hostFreeMb: number | null;
}

const prevCpuSamples = new Map<number, CpuSample>();
const diskCache = new Map<string, { diskMb: number; expiresAt: number }>();
const storageCache = new Map<string, { data: StorageBreakdown; expiresAt: number }>();
const gpuCache = new Map<number, { gpuPercent: number | null; expiresAt: number }>();
const gpuInFlight = new Set<number>();

export function normalizeCpuPercent(
  deltaCpuSec: number,
  elapsedSec: number,
  coreCount = os.cpus().length,
): number {
  if (!Number.isFinite(deltaCpuSec) || !Number.isFinite(elapsedSec) || elapsedSec <= 0) {
    return 0;
  }
  const cores = Math.max(1, coreCount || 1);
  const raw = (deltaCpuSec / (elapsedSec * cores)) * 100;
  return Math.min(100, Math.max(0, Math.round(raw * 10) / 10));
}

export async function getProcessStats(pid: number): Promise<{
  ramUsedMb: number | null;
  cpuPercent: number | null;
  treePids: number[];
}> {
  try {
    let rssBytes = 0;
    let cpuTimeSec = 0;
    let treePids: number[] = [pid];

    if (process.platform === 'win32') {
      // Walk the full process tree so Oracle's `javapath\java.exe` launcher shim
      // (which reports ~2 MB and 0% CPU) includes the real child JVM process.
      const psScript = [
        `$all = Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId`,
        `$ids = [System.Collections.Generic.HashSet[int]]::new()`,
        `$queue = [System.Collections.Generic.Queue[int]]::new()`,
        `[void]$ids.Add(${pid}); $queue.Enqueue(${pid})`,
        `while ($queue.Count -gt 0) { $cur = $queue.Dequeue(); foreach ($row in $all) { if ($row.ParentProcessId -eq $cur -and $ids.Add([int]$row.ProcessId)) { $queue.Enqueue([int]$row.ProcessId) } } }`,
        `$mem = 0; $cpu = 0.0; $found = 0`,
        `foreach ($id in $ids) { $gp = Get-Process -Id $id -ErrorAction SilentlyContinue; if ($gp) { $found++; $m = if ($gp.PrivateMemorySize64 -gt 0) { $gp.PrivateMemorySize64 } else { $gp.WorkingSet64 }; $mem += [int64]$m; $cpu += $gp.TotalProcessorTime.TotalSeconds } }`,
        `if ($found -eq 0) { exit 1 }`,
        `"$mem,$cpu,$($ids -join '|')"`,
      ].join('; ');
      const { stdout } = await execFileAsync(
        'powershell.exe',
        ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', psScript],
        { timeout: 5000 },
      );
      const [memStr, cpuStr, pidsStr] = stdout.trim().split(',');
      rssBytes = Number(memStr);
      cpuTimeSec = Number(cpuStr);
      if (pidsStr) {
        const parsed = pidsStr.split('|').map((s) => Number(s)).filter((n) => Number.isInteger(n) && n > 0);
        if (parsed.length > 0) treePids = parsed;
      }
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
      const cores = Math.max(1, os.cpus().length || 1);
      const normalized = pcpu
        ? Math.min(100, Math.max(0, Math.round((Number(pcpu) / cores) * 10) / 10))
        : null;
      return {
        ramUsedMb: rssKb ? Math.round(Number(rssKb) / 1024) : null,
        cpuPercent: normalized,
        treePids,
      };
    }

    const now = Date.now();
    const prev = prevCpuSamples.get(pid);
    prevCpuSamples.set(pid, { cpuTimeSec, wallMs: now });

    let cpuPercent: number | null = null;
    if (prev && now > prev.wallMs && Number.isFinite(cpuTimeSec)) {
      const elapsedSec = (now - prev.wallMs) / 1000;
      const deltaCpu = cpuTimeSec - prev.cpuTimeSec;
      cpuPercent = normalizeCpuPercent(deltaCpu, elapsedSec);
    }

    return {
      ramUsedMb: Number.isFinite(rssBytes) && rssBytes > 0 ? Math.round(rssBytes / 1024 / 1024) : null,
      cpuPercent,
      treePids,
    };
  } catch {
    prevCpuSamples.delete(pid);
    return { ramUsedMb: null, cpuPercent: null, treePids: [pid] };
  }
}

export function getCachedProcessGpuPercent(pid: number, treePids: number[], ttlMs = 5_000): number | null {
  if (process.platform !== 'win32') return null;
  const now = Date.now();
  const cached = gpuCache.get(pid);
  if (cached && cached.expiresAt > now) {
    return cached.gpuPercent;
  }
  if (!gpuInFlight.has(pid)) {
    gpuInFlight.add(pid);
    const validPids = treePids.filter((n) => Number.isInteger(n) && n > 0);
    const whereClause = validPids.map((n) => `Name LIKE '%pid_${n}_%'`).join(' OR ');
    const psScript = whereClause
      ? `$sum = (Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine -Filter "${whereClause}" -ErrorAction SilentlyContinue | Measure-Object -Property UtilizationPercentage -Sum).Sum; if ($null -eq $sum) { '0' } else { "$sum" }`
      : `'0'`;

    void execFileAsync(
      'powershell.exe',
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', psScript],
      { timeout: 6000 },
    )
      .then(({ stdout }) => {
        const val = Number(stdout.trim());
        const gpuPercent = Number.isFinite(val)
          ? Math.min(100, Math.max(0, Math.round(val * 10) / 10))
          : null;
        gpuCache.set(pid, { gpuPercent, expiresAt: Date.now() + ttlMs });
      })
      .catch(() => {
        gpuCache.set(pid, { gpuPercent: null, expiresAt: Date.now() + ttlMs });
      })
      .finally(() => {
        gpuInFlight.delete(pid);
      });
  }
  return cached ? cached.gpuPercent : null;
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
  const breakdown = await getCachedStorageBreakdown(dir, ttlMs);
  return breakdown ? breakdown.totalMb : null;
}

export async function getCachedStorageBreakdown(dir: string, ttlMs = 30_000): Promise<StorageBreakdown | null> {
  const now = Date.now();
  const cached = storageCache.get(dir);
  if (cached && cached.expiresAt > now) {
    return cached.data;
  }
  if (!fs.existsSync(dir)) return null;

  let totalBytes = 0;
  let worldBytes = 0;
  let addonsBytes = 0;
  let backupsBytes = 0;

  try {
    const entries = await fs.promises.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        const size = await computeDirSizeBytes(full);
        totalBytes += size;
        const lower = entry.name.toLowerCase();
        if (lower === 'world' || lower.startsWith('world_')) {
          worldBytes += size;
        } else if (lower === 'plugins' || lower === 'mods') {
          addonsBytes += size;
        } else if (lower === 'backups') {
          backupsBytes += size;
        }
      } else if (entry.isFile()) {
        try {
          const st = await fs.promises.stat(full);
          totalBytes += st.size;
        } catch {
          // ignore transient files
        }
      }
    }
  } catch {
    return null;
  }

  let hostFreeMb: number | null = null;
  try {
    const sfs = await fs.promises.statfs(dir);
    const freeBytes = Number(sfs.bavail) * Number(sfs.bsize);
    if (Number.isFinite(freeBytes) && freeBytes >= 0) {
      hostFreeMb = Math.round(freeBytes / 1024 / 1024);
    }
  } catch {
    hostFreeMb = null;
  }

  const toMb = (b: number) => Math.round((b / 1024 / 1024) * 10) / 10;
  const data: StorageBreakdown = {
    totalMb: toMb(totalBytes),
    worldMb: toMb(worldBytes),
    addonsMb: toMb(addonsBytes),
    backupsMb: toMb(backupsBytes),
    hostFreeMb,
  };
  storageCache.set(dir, { data, expiresAt: now + ttlMs });
  diskCache.set(dir, { diskMb: data.totalMb, expiresAt: now + ttlMs });
  return data;
}
