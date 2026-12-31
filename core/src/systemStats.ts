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

const prevCpuSamples = new Map<number, CpuSample>();
const diskCache = new Map<string, { diskMb: number; expiresAt: number }>();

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

export async function getProcessStats(pid: number): Promise<{ ramUsedMb: number | null; cpuPercent: number | null }> {
  try {
    let rssBytes = 0;
    let cpuTimeSec = 0;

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
        `"$mem,$cpu"`,
      ].join('; ');
      const { stdout } = await execFileAsync(
        'powershell.exe',
        ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', psScript],
        { timeout: 5000 },
      );
      const [memStr, cpuStr] = stdout.trim().split(',');
      rssBytes = Number(memStr);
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
      const cores = Math.max(1, os.cpus().length || 1);
      const normalized = pcpu
        ? Math.min(100, Math.max(0, Math.round((Number(pcpu) / cores) * 10) / 10))
        : null;
      return {
        ramUsedMb: rssKb ? Math.round(Number(rssKb) / 1024) : null,
        cpuPercent: normalized,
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
