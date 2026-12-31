import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import readline from 'node:readline';
import type { DatabaseSync } from 'node:sqlite';
import type { ConsoleLineItem } from './wsHub.js';

export type ServerState =
  | 'installing'
  | 'stopped'
  | 'starting'
  | 'running'
  | 'stopping'
  | 'sleeping'
  | 'backing_up'
  | 'crashed';

export interface ServerRow {
  id: string;
  name: string;
  loader: string;
  mc_version: string;
  directory: string;
  port: number;
  ram_min_mb: number;
  ram_max_mb: number;
  java_path: string | null;
  jvm_preset: string;
  auto_start: number;
  auto_restart: number;
  idle_sleep_minutes: number;
  state: ServerState;
  created_at: string;
  updated_at: string;
}

export interface CrashDiagnosis {
  code:
    | 'EULA_NOT_ACCEPTED'
    | 'PORT_IN_USE'
    | 'JAVA_VERSION_MISMATCH'
    | 'OUT_OF_MEMORY'
    | 'MISSING_MOD_DEPENDENCY'
    | 'UNKNOWN';
  suggestion: string;
}

export interface ActivityEvent {
  id: string;
  ts: string;
  time: string;
  kind: 'join' | 'leave' | 'death' | 'advancement';
  message: string;
  player?: string;
}

interface ServerRuntime {
  proc: ChildProcessWithoutNullStreams | null;
  ringBuffer: ConsoleLineItem[];
  activity: ActivityEvent[];
  nextSeq: number;
  locked: boolean;
  stoppingIntentionally: boolean;
  startedAt: number | null;
  playersOnline: Set<string>;
  tps: number | null;
  mspt: number | null;
  restartTimestamps: number[];
  saveWaiters: Array<() => void>;
}

const RING_BUFFER_MAX = 1500;
const ACTIVITY_MAX = 120;
const ANSI_ESCAPE_RE = /\x1b\[[0-9;]*[a-zA-Z]/g;

function stripAnsi(text: string): string {
  return text.replace(ANSI_ESCAPE_RE, '');
}

const DEATH_MESSAGE_RE =
  /^([A-Za-z0-9_]{1,16}) (?:was slain by|was shot by|was blown up by|was killed by|was pummeled by|was squished|was impaled|was struck by lightning|was poked to death|was burnt to a crisp|was fireballed|was frozen|was obliterated|was stung|was squashed|was pricked|went up in flames|burned to death|tried to swim in lava|fell from a high place|fell off|fell out of the world|fell while|hit the ground too hard|drowned|starved to death|suffocated in a wall|withered away|experienced kinetic energy|discovered the floor was lava|walked into fire|died|blew up|didn't want to live|left the confines of this world)\b/;

function tagSeverity(line: string): ConsoleLineItem['level'] {
  if (/\/FATAL\]|\bFATAL\b/i.test(line)) return 'FATAL';
  if (/\/ERROR\]|\bERROR\b|Exception/i.test(line)) return 'ERROR';
  if (/\/WARN\]|\bWARN\b/i.test(line)) return 'WARN';
  if (/\/INFO\]|\bINFO\b/i.test(line)) return 'INFO';
  return 'RAW';
}

export function diagnoseCrash(lines: ConsoleLineItem[]): CrashDiagnosis {
  const text = lines.slice(-80).map((l) => l.text).join('\n');
  if (/eula\.txt|agree to the EULA/i.test(text)) {
    return {
      code: 'EULA_NOT_ACCEPTED',
      suggestion: 'Accept the Minecraft EULA by setting eula=true in eula.txt.',
    };
  }
  if (/FAILED TO BIND TO PORT|Address already in use/i.test(text)) {
    return {
      code: 'PORT_IN_USE',
      suggestion: 'Another process is already using this server port. Change server-port or stop the conflicting process.',
    };
  }
  if (/UnsupportedClassVersionError|compiled by a more recent version of the Java Runtime/i.test(text)) {
    return {
      code: 'JAVA_VERSION_MISMATCH',
      suggestion: 'Install or select a newer Java runtime matching this Minecraft version.',
    };
  }
  if (/OutOfMemoryError/i.test(text)) {
    return {
      code: 'OUT_OF_MEMORY',
      suggestion: 'Increase the allocated RAM (ramMaxMb) for this server.',
    };
  }
  if (/Missing or unsupported mandatory dependencies|ModResolutionException/i.test(text)) {
    return {
      code: 'MISSING_MOD_DEPENDENCY',
      suggestion: 'Check the log for the missing mod dependency and install it or remove the incompatible mod.',
    };
  }
  return {
    code: 'UNKNOWN',
    suggestion: 'Inspect the latest crash log lines for the root cause.',
  };
}

function checkPortFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const tester = net
      .createServer()
      .once('error', () => resolve(false))
      .once('listening', () => {
        tester.close(() => resolve(true));
      })
      .listen(port, '0.0.0.0');
  });
}

export class ProcessManager {
  private db: DatabaseSync;
  private runtimes = new Map<string, ServerRuntime>();
  private emitState: (serverId: string, previousState: ServerState, state: ServerState, reason?: string | null, exitCode?: number | null) => void;
  private emitLine: (serverId: string, line: ConsoleLineItem) => void;
  private emitPlayer: (serverId: string, action: 'join' | 'leave', player: string, playersOnline: number) => void;
  private emitActivity?: (serverId: string, event: ActivityEvent) => void;
  private emitCrash: (serverId: string, exitCode: number, autoRestarting: boolean, attempt: number, diagnosis: CrashDiagnosis) => void;

  constructor(
    db: DatabaseSync,
    callbacks: {
      emitState: (serverId: string, previousState: ServerState, state: ServerState, reason?: string | null, exitCode?: number | null) => void;
      emitLine: (serverId: string, line: ConsoleLineItem) => void;
      emitPlayer: (serverId: string, action: 'join' | 'leave', player: string, playersOnline: number) => void;
      emitActivity?: (serverId: string, event: ActivityEvent) => void;
      emitCrash: (serverId: string, exitCode: number, autoRestarting: boolean, attempt: number, diagnosis: CrashDiagnosis) => void;
    },
  ) {
    this.db = db;
    this.emitState = callbacks.emitState;
    this.emitLine = callbacks.emitLine;
    this.emitPlayer = callbacks.emitPlayer;
    this.emitActivity = callbacks.emitActivity;
    this.emitCrash = callbacks.emitCrash;
  }

  private getRuntime(serverId: string): ServerRuntime {
    let rt = this.runtimes.get(serverId);
    if (!rt) {
      rt = {
        proc: null,
        ringBuffer: [],
        activity: [],
        nextSeq: 1,
        locked: false,
        stoppingIntentionally: false,
        startedAt: null,
        playersOnline: new Set(),
        tps: null,
        mspt: null,
        restartTimestamps: [],
        saveWaiters: [],
      };
      this.runtimes.set(serverId, rt);
    }
    return rt;
  }

  getActivity(serverId: string, limit = 80): ActivityEvent[] {
    return this.getRuntime(serverId).activity.slice(-limit);
  }

  private pushActivity(serverId: string, kind: ActivityEvent['kind'], message: string, player?: string): void {
    const rt = this.getRuntime(serverId);
    const now = new Date();
    const time = now.toTimeString().slice(0, 8);
    const ev: ActivityEvent = {
      id: `act_${rt.nextSeq}_${Date.now().toString(36)}`,
      ts: now.toISOString(),
      time,
      kind,
      message,
      player,
    };
    rt.activity.push(ev);
    if (rt.activity.length > ACTIVITY_MAX) {
      rt.activity.shift();
    }
    this.emitActivity?.(serverId, ev);
  }

  getServer(serverId: string): ServerRow | undefined {
    return this.db.prepare('SELECT * FROM servers WHERE id = ?').get(serverId) as ServerRow | undefined;
  }

  getConsoleHistory(serverId: string, limit = 200): ConsoleLineItem[] {
    const rt = this.getRuntime(serverId);
    return rt.ringBuffer.slice(-limit);
  }

  getPid(serverId: string): number | null {
    return this.getRuntime(serverId).proc?.pid ?? null;
  }

  getUptimeSec(serverId: string): number | null {
    const startedAt = this.getRuntime(serverId).startedAt;
    if (!startedAt) return null;
    return Math.floor((Date.now() - startedAt) / 1000);
  }

  getPlayersOnline(serverId: string): string[] {
    return Array.from(this.getRuntime(serverId).playersOnline);
  }

  getTps(serverId: string): number | null {
    return this.getRuntime(serverId).tps;
  }

  getMspt(serverId: string): number | null {
    return this.getRuntime(serverId).mspt;
  }

  private setState(serverId: string, nextState: ServerState, reason?: string | null, exitCode?: number | null): void {
    const row = this.getServer(serverId);
    if (!row) return;
    const prev = row.state;
    this.db.prepare('UPDATE servers SET state = ?, updated_at = ? WHERE id = ?').run(
      nextState,
      new Date().toISOString(),
      serverId,
    );
    this.emitState(serverId, prev, nextState, reason ?? null, exitCode ?? null);
  }

  private appendLine(serverId: string, text: string): void {
    const rt = this.getRuntime(serverId);
    const cleanText = stripAnsi(text);
    const item: ConsoleLineItem = {
      seq: rt.nextSeq++,
      level: tagSeverity(cleanText),
      text: cleanText,
      ts: new Date().toISOString(),
    };
    rt.ringBuffer.push(item);
    if (rt.ringBuffer.length > RING_BUFFER_MAX) {
      rt.ringBuffer.shift();
    }
    this.emitLine(serverId, item);

    // Lightweight log matchers (run on ANSI-stripped text)
    if (/Done \([\d.]+s\)!/.test(cleanText)) {
      const row = this.getServer(serverId);
      if (row && row.state === 'starting') {
        this.setState(serverId, 'running', 'ready_log_matched');
      }
    }

    const bodyMatch = cleanText.match(/\]:\s*(.+)$/);
    const body = bodyMatch ? bodyMatch[1].trim() : '';

    // Passive TPS / MSPT log matchers (zero console spam)
    if (body) {
      const paperTpsMatch = body.match(/TPS from last 1m, 5m, 15m:\s*\*?([\d.]+)/i);
      if (paperTpsMatch) {
        const val = Number(paperTpsMatch[1]);
        if (Number.isFinite(val)) rt.tps = Math.min(20, Math.max(0, Math.round(val * 10) / 10));
      }
      const msptMatch = body.match(/(?:Average tick time|Tick time|MSPT)[^0-9]*([\d.]+)\s*ms/i);
      if (msptMatch) {
        const val = Number(msptMatch[1]);
        if (Number.isFinite(val) && val >= 0) rt.mspt = Math.round(val * 10) / 10;
      }
    }

    const joinMatch = body.match(/^([A-Za-z0-9_]{1,16}) joined the game$/);
    if (joinMatch) {
      rt.playersOnline.add(joinMatch[1]);
      this.emitPlayer(serverId, 'join', joinMatch[1], rt.playersOnline.size);
      this.pushActivity(serverId, 'join', `${joinMatch[1]} joined the game`, joinMatch[1]);
    }

    const leaveMatch = body.match(/^([A-Za-z0-9_]{1,16}) left the game$/);
    if (leaveMatch) {
      rt.playersOnline.delete(leaveMatch[1]);
      this.emitPlayer(serverId, 'leave', leaveMatch[1], rt.playersOnline.size);
      this.pushActivity(serverId, 'leave', `${leaveMatch[1]} left the game`, leaveMatch[1]);
    }

    if (body && !joinMatch && !leaveMatch) {
      const advMatch = body.match(/^([A-Za-z0-9_]{1,16}) (?:has made the advancement|has completed the challenge|has reached the goal) \[(.+)\]$/);
      if (advMatch) {
        this.pushActivity(serverId, 'advancement', body, advMatch[1]);
      } else {
        const deathMatch = body.match(DEATH_MESSAGE_RE);
        if (deathMatch) {
          this.pushActivity(serverId, 'death', body, deathMatch[1]);
        }
      }
    }

    if (/Saved the game/i.test(cleanText) && rt.saveWaiters.length > 0) {
      const waiters = rt.saveWaiters.splice(0, rt.saveWaiters.length);
      for (const resolve of waiters) resolve();
    }
  }

  sendCommand(serverId: string, command: string): { ok: boolean; error?: string } {
    const rt = this.getRuntime(serverId);
    if (!rt.proc || !rt.proc.stdin.writable) {
      return { ok: false, error: 'Server process is not running' };
    }
    rt.proc.stdin.write(`${command.trim()}\n`);
    return { ok: true };
  }

  waitForSave(serverId: string, timeoutMs = 10_000): Promise<boolean> {
    const rt = this.getRuntime(serverId);
    return new Promise((resolve) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          resolve(false);
        }
      }, timeoutMs);
      rt.saveWaiters.push(() => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(true);
        }
      });
    });
  }

  private findServerJar(dir: string): string | null {
    if (!fs.existsSync(dir)) return null;
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.jar'));
    const preferred = files.find((f) => /server|paper|purpur|fabric|forge|neoforge/i.test(f));
    return preferred ?? files[0] ?? null;
  }

  private findModLoaderArgFile(dir: string): string | null {
    const argFileName = process.platform === 'win32' ? 'win_args.txt' : 'unix_args.txt';
    const baseDirs = [
      path.join('libraries', 'net', 'neoforged', 'neoforge'),
      path.join('libraries', 'net', 'minecraftforge', 'forge'),
    ];
    for (const relBase of baseDirs) {
      const fullBase = path.join(dir, relBase);
      if (!fs.existsSync(fullBase)) continue;
      let versions: string[];
      try {
        versions = fs.readdirSync(fullBase).sort().reverse();
      } catch {
        continue;
      }
      for (const ver of versions) {
        const candidate = path.join(relBase, ver, argFileName);
        if (fs.existsSync(path.join(dir, candidate))) {
          return candidate.replace(/\\/g, '/');
        }
      }
    }
    return null;
  }

  async power(
    serverId: string,
    action: 'start' | 'stop' | 'restart' | 'kill' | 'wake',
  ): Promise<{ ok: true; state: ServerState } | { ok: false; status: number; code: string; message: string }> {
    const row = this.getServer(serverId);
    if (!row) {
      return { ok: false, status: 404, code: 'SERVER_NOT_FOUND', message: 'Server not found' };
    }
    const rt = this.getRuntime(serverId);
    if (rt.locked) {
      return { ok: false, status: 409, code: 'INVALID_STATE_TRANSITION', message: 'Server transition already in progress' };
    }

    rt.locked = true;
    try {
      if (action === 'start' || action === 'wake') {
        if (row.state !== 'stopped' && row.state !== 'crashed' && row.state !== 'sleeping') {
          return { ok: false, status: 409, code: 'INVALID_STATE_TRANSITION', message: `Cannot start server in state ${row.state}` };
        }
        // Pre-flight EULA check
        const eulaPath = path.join(row.directory, 'eula.txt');
        if (fs.existsSync(eulaPath)) {
          const eula = fs.readFileSync(eulaPath, 'utf8');
          if (!/^\s*eula\s*=\s*true\s*$/im.test(eula)) {
            return { ok: false, status: 412, code: 'EULA_NOT_ACCEPTED', message: 'eula.txt must contain eula=true before starting' };
          }
        }
        // Pre-flight port check
        const free = await checkPortFree(row.port);
        if (!free) {
          return { ok: false, status: 409, code: 'PORT_IN_USE', message: `Port ${row.port} is already in use` };
        }

        const argFile = this.findModLoaderArgFile(row.directory);
        const jar = argFile ? null : this.findServerJar(row.directory);
        if (!argFile && !jar) {
          return { ok: false, status: 409, code: 'MISSING_SERVER_JAR', message: `No server JAR or Forge/NeoForge argfile found in ${row.directory}` };
        }

        const javaExe = row.java_path || (process.platform === 'win32' ? 'java.exe' : 'java');
        const hasUserJvmArgs = fs.existsSync(path.join(row.directory, 'user_jvm_args.txt'));
        const args = argFile
          ? [
              `-Xms${row.ram_min_mb}M`,
              `-Xmx${row.ram_max_mb}M`,
              ...(hasUserJvmArgs ? ['@user_jvm_args.txt'] : []),
              `@${argFile}`,
              'nogui',
            ]
          : [`-Xms${row.ram_min_mb}M`, `-Xmx${row.ram_max_mb}M`, '-jar', jar!, 'nogui'];

        rt.stoppingIntentionally = false;
        rt.playersOnline.clear();
        rt.tps = null;
        rt.mspt = null;
        rt.startedAt = Date.now();
        this.setState(serverId, 'starting', 'power_start');

        const proc = spawn(javaExe, args, {
          cwd: row.directory,
          stdio: ['pipe', 'pipe', 'pipe'],
          detached: process.platform !== 'win32',
        });
        rt.proc = proc;

        const outRl = readline.createInterface({ input: proc.stdout });
        outRl.on('line', (line) => this.appendLine(serverId, line));
        const errRl = readline.createInterface({ input: proc.stderr });
        errRl.on('line', (line) => this.appendLine(serverId, line));

        proc.on('exit', (code) => {
          rt.proc = null;
          rt.startedAt = null;
          rt.playersOnline.clear();
        rt.tps = null;
        rt.mspt = null;
          const exitCode = code ?? 0;

          if (rt.stoppingIntentionally || exitCode === 0) {
            this.setState(serverId, 'stopped', 'process_exited', exitCode);
            return;
          }

          const diagnosis = diagnoseCrash(rt.ringBuffer);
          const now = Date.now();
          rt.restartTimestamps = rt.restartTimestamps.filter((t) => now - t < 5 * 60_000);
          const shouldRestart = row.auto_restart === 1 && rt.restartTimestamps.length < 3;
          if (shouldRestart) {
            rt.restartTimestamps.push(now);
          }
          this.setState(serverId, 'crashed', diagnosis.code, exitCode);
          this.emitCrash(serverId, exitCode, shouldRestart, rt.restartTimestamps.length, diagnosis);

          if (shouldRestart) {
            setTimeout(() => {
              void this.power(serverId, 'start');
            }, 3000 * rt.restartTimestamps.length);
          }
        });

        return { ok: true, state: 'starting' };
      }

      if (action === 'stop') {
        if (!rt.proc) {
          this.setState(serverId, 'stopped', 'already_stopped');
          return { ok: true, state: 'stopped' };
        }
        rt.stoppingIntentionally = true;
        this.setState(serverId, 'stopping', 'power_stop');
        rt.proc.stdin.write('stop\n');
        const procRef = rt.proc;
        setTimeout(() => {
          if (rt.proc === procRef) {
            procRef.kill('SIGKILL');
          }
        }, 30_000).unref();
        return { ok: true, state: 'stopping' };
      }

      if (action === 'kill') {
        if (rt.proc) {
          rt.stoppingIntentionally = true;
          rt.proc.kill('SIGKILL');
        }
        this.setState(serverId, 'stopped', 'power_kill');
        return { ok: true, state: 'stopped' };
      }

      if (action === 'restart') {
        if (rt.proc) {
          rt.stoppingIntentionally = true;
          this.setState(serverId, 'stopping', 'power_restart');
          rt.proc.stdin.write('stop\n');
          const procRef = rt.proc;
          await new Promise<void>((resolve) => {
            procRef.once('exit', () => resolve());
            setTimeout(() => {
              if (rt.proc === procRef) procRef.kill('SIGKILL');
              resolve();
            }, 30_000).unref();
          });
        }
        rt.locked = false;
        return this.power(serverId, 'start');
      }

      return { ok: false, status: 400, code: 'BAD_ACTION', message: `Unsupported action: ${action}` };
    } finally {
      rt.locked = false;
    }
  }

  async stopAll(): Promise<void> {
    const runningIds: string[] = [];
    for (const [id, rt] of this.runtimes.entries()) {
      if (rt.proc) runningIds.push(id);
    }
    await Promise.all(runningIds.map((id) => this.power(id, 'stop')));
  }
}
