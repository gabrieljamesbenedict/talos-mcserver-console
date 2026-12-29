import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { spawn } from 'node:child_process';

interface HostTarget {
  type: 'ipc' | 'http';
  socketPath?: string;
  baseUrl?: string;
  token?: string;
}

function getDefaultDataDir(): string {
  if (process.env.TALOS_DATA_DIR) return path.resolve(process.env.TALOS_DATA_DIR);
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA ?? path.join(os.homedir(), 'AppData', 'Roaming');
    return path.join(appData, 'talos');
  }
  return path.join(os.homedir(), '.talos');
}

function getDefaultSocketPath(): string {
  if (process.env.TALOS_SOCKET) return process.env.TALOS_SOCKET;
  if (process.platform === 'win32') return '\\\\.\\pipe\\talos-core';
  return path.join(getDefaultDataDir(), 'core.sock');
}

function resolveHost(args: string[]): HostTarget {
  const hostFlag = args.indexOf('--host');
  const envHost = hostFlag !== -1 ? args[hostFlag + 1] : (process.env.MCPANEL_HOST ?? process.env.TALOS_HOST);
  if (envHost) {
    return { type: 'http', baseUrl: envHost.replace(/\/$/, '') };
  }

  const hostsFile = path.join(getDefaultDataDir(), 'cli-hosts.json');
  if (fs.existsSync(hostsFile)) {
    try {
      const cfg = JSON.parse(fs.readFileSync(hostsFile, 'utf8')) as {
        active?: string;
        hosts?: Record<string, { url: string; token?: string }>;
      };
      if (cfg.active && cfg.active !== 'local' && cfg.hosts?.[cfg.active]) {
        const entry = cfg.hosts[cfg.active];
        return { type: 'http', baseUrl: entry.url.replace(/\/$/, ''), token: entry.token };
      }
    } catch {
      // Fallback to local IPC
    }
  }

  return { type: 'ipc', socketPath: getDefaultSocketPath() };
}

function requestJson(target: HostTarget, urlPath: string): Promise<{ status: number; body: unknown }> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = {};
    if (target.token) {
      headers.Authorization = `Bearer ${target.token}`;
    }

    const opts: http.RequestOptions =
      target.type === 'ipc'
        ? { socketPath: target.socketPath, path: urlPath, method: 'GET', headers }
        : (() => {
            const u = new URL(urlPath, target.baseUrl);
            return { hostname: u.hostname, port: u.port, path: u.pathname + u.search, method: 'GET', headers };
          })();

    const req = http.request(opts, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        try {
          resolve({ status: res.statusCode ?? 500, body: raw ? JSON.parse(raw) : null });
        } catch {
          resolve({ status: res.statusCode ?? 500, body: raw });
        }
      });
    });
    req.on('error', reject);
    req.end();
  });
}

async function main() {
  const args = process.argv.slice(2);
  const jsonMode = args.includes('--json');
  const positional = args.filter((a) => !a.startsWith('--'));
  const command = positional[0] ?? 'info';
  const subcommand = positional[1];

  if (command === 'daemon' && subcommand === 'run') {
    const coreEntry = path.resolve(import.meta.dirname, '..', '..', '..', 'core', 'dist', 'index.js');
    const child = spawn(process.execPath, [coreEntry, ...args.filter((a) => a !== 'daemon' && a !== 'run')], {
      stdio: 'inherit',
    });
    child.on('exit', (code) => process.exit(code ?? 0));
    return;
  }

  const target = resolveHost(args);

  if (command === 'info') {
    try {
      const res = await requestJson(target, '/api/v1/info');
      if (res.status === 401 || res.status === 403) {
        console.error(JSON.stringify(res.body, null, 2));
        process.exit(3);
      }
      if (res.status >= 400) {
        console.error(JSON.stringify(res.body, null, 2));
        process.exit(1);
      }
      if (jsonMode) {
        console.log(JSON.stringify(res.body));
      } else {
        console.log(JSON.stringify(res.body, null, 2));
      }
      return;
    } catch (err) {
      console.error(`talos-cli: Core daemon unreachable (${err instanceof Error ? err.message : String(err)})`);
      process.exit(2);
    }
  }

  console.error(`Unknown command: ${command}. Available: info, daemon run`);
  process.exit(1);
}

main().catch((err) => {
  console.error(`talos-cli error: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
