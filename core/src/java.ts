import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export interface JavaRuntime {
  path: string;
  version: string;
  major: number;
  vendor: string;
}

function parseJavaVersion(output: string): { version: string; major: number; vendor: string } | null {
  const versionMatch = output.match(/version "([^"]+)"/);
  if (!versionMatch) return null;
  const version = versionMatch[1];
  const parts = version.split('.');
  const major = parts[0] === '1' ? Number(parts[1] ?? 0) : Number(parts[0] ?? 0);
  if (!Number.isFinite(major) || major <= 0) return null;

  let vendor = 'Unknown';
  if (/temurin|adoptium/i.test(output)) vendor = 'Eclipse Temurin';
  else if (/corretto/i.test(output)) vendor = 'Amazon Corretto';
  else if (/zulu/i.test(output)) vendor = 'Azul Zulu';
  else if (/graalvm/i.test(output)) vendor = 'GraalVM';
  else if (/openjdk/i.test(output)) vendor = 'OpenJDK';
  else if (/oracle|hotspot/i.test(output)) vendor = 'Oracle';

  return { version, major, vendor };
}

function probeJavaBinary(javaExe: string): JavaRuntime | null {
  try {
    const out = execFileSync(javaExe, ['-version'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 3000,
    });
    const parsed = parseJavaVersion(out);
    if (!parsed) return null;
    return { path: javaExe, ...parsed };
  } catch (err: unknown) {
    // java -version writes to stderr; execFileSync captures it on stdout/stderr only when exit != 0
    if (err && typeof err === 'object' && 'stderr' in err) {
      const stderr = String((err as { stderr?: unknown }).stderr ?? '');
      const parsed = parseJavaVersion(stderr);
      if (parsed) return { path: javaExe, ...parsed };
    }
    return null;
  }
}

export function discoverJavaRuntimes(): JavaRuntime[] {
  const candidates = new Set<string>();
  const exe = process.platform === 'win32' ? 'java.exe' : 'java';

  if (process.env.JAVA_HOME) {
    candidates.add(path.join(process.env.JAVA_HOME, 'bin', exe));
  }

  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    if (dir) candidates.add(path.join(dir, exe));
  }

  const scanRoots =
    process.platform === 'win32'
      ? ['C:\\Program Files\\Java', 'C:\\Program Files\\Eclipse Adoptium', 'C:\\Program Files\\Amazon Corretto']
      : ['/usr/lib/jvm', '/Library/Java/JavaVirtualMachines'];

  for (const root of scanRoots) {
    if (!fs.existsSync(root)) continue;
    try {
      for (const entry of fs.readdirSync(root)) {
        candidates.add(path.join(root, entry, 'bin', exe));
        candidates.add(path.join(root, entry, 'Contents', 'Home', 'bin', exe));
      }
    } catch {
      // Ignore unreadable JDK directories
    }
  }

  const seen = new Set<string>();
  const runtimes: JavaRuntime[] = [];
  for (const candidate of candidates) {
    if (!fs.existsSync(candidate)) continue;
    const real = fs.realpathSync(candidate);
    if (seen.has(real)) continue;
    seen.add(real);
    const info = probeJavaBinary(real);
    if (info) runtimes.push(info);
  }

  return runtimes.sort((a, b) => b.major - a.major);
}
