import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import readline from 'node:readline';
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
    return path.join(appData, 'Talos-Console');
  }
  return path.join(os.homedir(), '.talos-console');
}

function getDefaultSocketPath(): string {
  if (process.env.TALOS_SOCKET) return process.env.TALOS_SOCKET;
  if (process.platform === 'win32') return '\\\\.\\pipe\\talos-core';
  return path.join(getDefaultDataDir(), 'core.sock');
}

function getFlag(args: string[], name: string): string | undefined {
  const idx = args.indexOf(name);
  return idx !== -1 ? args[idx + 1] : undefined;
}

function resolveHost(args: string[]): HostTarget {
  const envHost = getFlag(args, '--host') ?? process.env.MCPANEL_HOST ?? process.env.TALOS_HOST;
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

function requestJson(
  target: HostTarget,
  method: string,
  urlPath: string,
  body?: unknown,
): Promise<{ status: number; body: unknown }> {
  return new Promise((resolve, reject) => {
    const payload = body !== undefined ? JSON.stringify(body) : undefined;
    const headers: Record<string, string> = {};
    if (target.token) headers.Authorization = `Bearer ${target.token}`;
    if (payload) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = String(Buffer.byteLength(payload));
    }

    const opts: http.RequestOptions =
      target.type === 'ipc'
        ? { socketPath: target.socketPath, path: urlPath, method, headers }
        : (() => {
            const u = new URL(urlPath, target.baseUrl);
            return { hostname: u.hostname, port: u.port, path: u.pathname + u.search, method, headers };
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
    if (payload) req.write(payload);
    req.end();
  });
}

function handleResponse(res: { status: number; body: unknown }, jsonMode: boolean): void {
  if (res.status === 401 || res.status === 403) {
    console.error(JSON.stringify(res.body, null, 2));
    process.exit(3);
  }
  if (res.status >= 400) {
    console.error(JSON.stringify(res.body, null, 2));
    process.exit(1);
  }
  console.log(jsonMode ? JSON.stringify(res.body) : JSON.stringify(res.body, null, 2));
}

async function main() {
  const args = process.argv.slice(2);
  const jsonMode = args.includes('--json');
  const positional = args.filter((a, i) => {
    if (a.startsWith('--')) return false;
    const prev = args[i - 1];
    if (prev && ['--host', '--loader', '--version', '--ram', '--name', '--lines', '--port', '--data-dir', '--token', '--role'].includes(prev)) {
      return false;
    }
    return true;
  });
  const command = positional[0] ?? 'info';
  const subcommand = positional[1];

  if (command === 'host') {
    const hostsFile = path.join(getDefaultDataDir(), 'cli-hosts.json');
    const loadHosts = (): { active?: string; hosts: Record<string, { url: string; token?: string }> } => {
      if (!fs.existsSync(hostsFile)) return { active: 'local', hosts: {} };
      try {
        const parsed = JSON.parse(fs.readFileSync(hostsFile, 'utf8')) as {
          active?: string;
          hosts?: Record<string, { url: string; token?: string }>;
        };
        return { active: parsed.active ?? 'local', hosts: parsed.hosts ?? {} };
      } catch {
        return { active: 'local', hosts: {} };
      }
    };
    const saveHosts = (data: { active?: string; hosts: Record<string, { url: string; token?: string }> }) => {
      fs.mkdirSync(path.dirname(hostsFile), { recursive: true });
      fs.writeFileSync(hostsFile, JSON.stringify(data, null, 2) + '\n', 'utf8');
    };

    if (subcommand === 'list') {
      const cfg = loadHosts();
      if (jsonMode) {
        console.log(JSON.stringify(cfg));
      } else {
        const active = cfg.active ?? 'local';
        console.log(`${active === 'local' ? '* ' : '  '}local (IPC: ${getDefaultSocketPath()})`);
        for (const [name, entry] of Object.entries(cfg.hosts)) {
          console.log(`${active === name ? '* ' : '  '}${name} (${entry.url})${entry.token ? ' [token]' : ''}`);
        }
      }
      return;
    }
    if (subcommand === 'add') {
      const name = positional[2];
      const url = positional[3];
      if (!name || !url) {
        console.error('Usage: talos host add <name> <url> [--token <token>]');
        process.exit(1);
      }
      const cfg = loadHosts();
      cfg.hosts[name] = { url: url.replace(/\/$/, ''), token: getFlag(args, '--token') };
      saveHosts(cfg);
      console.log(`Added host "${name}" -> ${cfg.hosts[name].url}`);
      return;
    }
    if (subcommand === 'use') {
      const name = positional[2];
      if (!name) {
        console.error('Usage: talos host use <name|local>');
        process.exit(1);
      }
      const cfg = loadHosts();
      if (name !== 'local' && !cfg.hosts[name]) {
        console.error(`Unknown host "${name}". Add it first with: talos host add ${name} <url>`);
        process.exit(1);
      }
      cfg.active = name;
      saveHosts(cfg);
      console.log(`Active host set to "${name}"`);
      return;
    }
    console.error('Usage: talos host list | add <name> <url> [--token <tok>] | use <name|local>');
    process.exit(1);
  }

  if (command === 'daemon' && subcommand === 'run') {
    const coreEntry = path.resolve(import.meta.dirname, '..', '..', '..', 'core', 'dist', 'index.js');
    const child = spawn(process.execPath, [coreEntry, ...args.filter((a) => a !== 'daemon' && a !== 'run')], {
      stdio: 'inherit',
    });
    child.on('exit', (code) => process.exit(code ?? 0));
    return;
  }

  if (command === 'daemon' && (subcommand === 'install' || subcommand === 'uninstall')) {
    if (process.platform === 'win32') {
      const appData = process.env.APPDATA ?? path.join(os.homedir(), 'AppData', 'Roaming');
      const startupCmd = path.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'talos-core.cmd');
      if (subcommand === 'install') {
        const coreExe = path.resolve(path.dirname(process.execPath), 'talos-core.exe');
        fs.writeFileSync(startupCmd, `@echo off\r\nstart "" /b "${coreExe}"\r\n`, 'utf8');
        console.log(`Installed Windows startup script: ${startupCmd}`);
      } else {
        fs.rmSync(startupCmd, { force: true });
        console.log(`Removed Windows startup script: ${startupCmd}`);
      }
      return;
    }
    console.log(`Daemon ${subcommand} automated registration is currently Windows-only. Run "talos daemon run" under systemd/launchd.`);
    return;
  }

  const target = resolveHost(args);

  try {
    if (command === 'daemon' && subcommand === 'lan') {
      const mode = positional[2];
      if (!mode || !['on', 'off'].includes(mode)) {
        console.error('Usage: talos daemon lan <on|off> [--port <port>]');
        process.exit(1);
      }
      const patch: Record<string, unknown> = { lanEnabled: mode === 'on' };
      const portFlag = getFlag(args, '--port');
      if (portFlag) patch.lanPort = Number(portFlag);
      const res = await requestJson(target, 'PATCH', '/api/v1/system/config', patch);
      handleResponse(res, jsonMode);
      return;
    }

    if (command === 'console') {
      const id = positional[1];
      if (!id) {
        console.error('Usage: talos console <id>');
        process.exit(1);
      }
      if (target.type !== 'http' || !target.baseUrl) {
        console.error('Interactive WebSocket console requires a LAN/HTTP host (--host http://127.0.0.1:<port> or talos host use <name>).');
        process.exit(1);
      }
      const wsUrl = target.baseUrl.replace(/^http/, 'ws') + '/ws';
      const ws = new WebSocket(wsUrl);
      const rl = readline.createInterface({ input: process.stdin, output: process.stdout });

      const cleanup = () => {
        rl.close();
        try { ws.close(); } catch { /* ignore */ }
      };
      process.on('SIGINT', () => {
        cleanup();
        process.exit(0);
      });

      ws.addEventListener('open', () => {
        if (target.token) {
          ws.send(JSON.stringify({ type: 'auth', token: target.token }));
        }
        ws.send(JSON.stringify({ type: 'subscribe', serverId: id, channels: ['console'] }));
      });
      ws.addEventListener('message', (event) => {
        try {
          const msg = JSON.parse(String(event.data)) as { type?: string; lines?: string[]; line?: string };
          if (msg.type === 'console.history' && Array.isArray(msg.lines)) {
            for (const line of msg.lines) console.log(line);
          } else if (msg.type === 'console.line' && msg.line !== undefined) {
            console.log(msg.line);
          }
        } catch {
          console.log(String(event.data));
        }
      });
      ws.addEventListener('close', () => {
        cleanup();
        process.exit(0);
      });
      rl.on('line', (line) => {
        if (line.trim() && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'console.input', serverId: id, command: line }));
        }
      });
      return;
    }
    if (command === 'info') {
      const res = await requestJson(target, 'GET', '/api/v1/info');
      handleResponse(res, jsonMode);
      return;
    }

    if (command === 'server') {
      if (subcommand === 'list') {
        const res = await requestJson(target, 'GET', '/api/v1/servers');
        handleResponse(res, jsonMode);
        return;
      }
      if (subcommand === 'create') {
        const name = positional[2];
        if (!name) {
          console.error('Usage: talos server create <name> [--loader vanilla] [--version 1.21.4] [--port 25565] [--eula]');
          process.exit(1);
        }
        const res = await requestJson(target, 'POST', '/api/v1/servers', {
          name,
          loader: getFlag(args, '--loader') ?? 'vanilla',
          mcVersion: getFlag(args, '--version') ?? '1.21.4',
          port: Number(getFlag(args, '--port') ?? 25565),
          acceptEula: args.includes('--eula'),
        });
        handleResponse(res, jsonMode);
        return;
      }
      if (subcommand === 'import') {
        const dir = positional[2];
        const name = getFlag(args, '--name');
        if (!dir || !name) {
          console.error('Usage: talos server import <path> --name <name>');
          process.exit(1);
        }
        const res = await requestJson(target, 'POST', '/api/v1/servers/import', {
          name,
          directory: dir,
        });
        handleResponse(res, jsonMode);
        return;
      }
      if (['start', 'stop', 'restart', 'kill', 'wake'].includes(subcommand ?? '')) {
        const id = positional[2];
        if (!id) {
          console.error(`Usage: talos server ${subcommand} <id>`);
          process.exit(1);
        }
        const res = await requestJson(target, 'POST', `/api/v1/servers/${encodeURIComponent(id)}/power`, {
          action: subcommand,
        });
        handleResponse(res, jsonMode);
        return;
      }
      if (subcommand === 'delete') {
        const id = positional[2];
        if (!id) {
          console.error('Usage: talos server delete <id> [--delete-files]');
          process.exit(1);
        }
        const qs = args.includes('--delete-files') ? '?deleteFiles=true' : '';
        const res = await requestJson(target, 'DELETE', `/api/v1/servers/${encodeURIComponent(id)}${qs}`);
        handleResponse(res, jsonMode);
        return;
      }
    }

    if (command === 'logs') {
      const id = positional[1];
      if (!id) {
        console.error('Usage: talos logs <id> [--lines 100]');
        process.exit(1);
      }
      const lines = Number(getFlag(args, '--lines') ?? 100);
      const res = await requestJson(target, 'GET', `/api/v1/servers/${encodeURIComponent(id)}/logs?lines=${lines}`);
      handleResponse(res, jsonMode);
      return;
    }

    if (command === 'status') {
      const id = positional[1];
      const res = await requestJson(target, 'GET', id ? `/api/v1/servers/${encodeURIComponent(id)}` : '/api/v1/servers');
      handleResponse(res, jsonMode);
      return;
    }

    if (command === 'config') {
      const id = positional[1];
      const action = positional[2];
      if (!id || !['get', 'set'].includes(action ?? '')) {
        console.error('Usage: talos config <id> get [key] | set <key> <value>');
        process.exit(1);
      }
      if (action === 'get') {
        const res = await requestJson(target, 'GET', `/api/v1/servers/${encodeURIComponent(id)}/properties`);
        if (res.status >= 400) {
          handleResponse(res, jsonMode);
          return;
        }
        const key = positional[3];
        const props = (res.body as { properties?: Record<string, unknown> })?.properties ?? {};
        handleResponse({ status: 200, body: key ? { [key]: props[key] } : { properties: props } }, jsonMode);
        return;
      }
      const key = positional[3];
      const rawVal = positional[4];
      if (!key || rawVal === undefined) {
        console.error('Usage: talos config <id> set <key> <value>');
        process.exit(1);
      }
      const val = rawVal === 'true' ? true : rawVal === 'false' ? false : /^-?\d+$/.test(rawVal) ? Number(rawVal) : rawVal;
      const res = await requestJson(target, 'PUT', `/api/v1/servers/${encodeURIComponent(id)}/properties`, {
        properties: { [key]: val },
      });
      handleResponse(res, jsonMode);
      return;
    }

    if (command === 'players') {
      const id = positional[1];
      const action = positional[2] ?? 'list';
      if (!id) {
        console.error('Usage: talos players <id> list | whitelist add|rm <name> | op|deop <name>');
        process.exit(1);
      }
      if (action === 'list') {
        const res = await requestJson(target, 'GET', `/api/v1/servers/${encodeURIComponent(id)}/players`);
        handleResponse(res, jsonMode);
        return;
      }
      if (action === 'whitelist' && (positional[3] === 'add' || positional[3] === 'rm') && positional[4]) {
        const res =
          positional[3] === 'add'
            ? await requestJson(target, 'POST', `/api/v1/servers/${encodeURIComponent(id)}/players/whitelist`, { name: positional[4] })
            : await requestJson(target, 'DELETE', `/api/v1/servers/${encodeURIComponent(id)}/players/whitelist/${encodeURIComponent(positional[4])}`);
        handleResponse(res, jsonMode);
        return;
      }
      if ((action === 'op' || action === 'deop') && positional[3]) {
        const res =
          action === 'op'
            ? await requestJson(target, 'POST', `/api/v1/servers/${encodeURIComponent(id)}/players/ops`, { name: positional[3], level: 4 })
            : await requestJson(target, 'DELETE', `/api/v1/servers/${encodeURIComponent(id)}/players/ops/${encodeURIComponent(positional[3])}`);
        handleResponse(res, jsonMode);
        return;
      }
    }

    if (command === 'pair') {
      if (subcommand === 'list') {
        const res = await requestJson(target, 'GET', '/api/v1/devices');
        handleResponse(res, jsonMode);
        return;
      }
      if (subcommand === 'revoke' && positional[2]) {
        const res = await requestJson(target, 'DELETE', `/api/v1/devices/${encodeURIComponent(positional[2])}`);
        handleResponse(res, jsonMode);
        return;
      }
      const role = getFlag(args, '--role') ?? 'player';
      const res = await requestJson(target, 'POST', '/api/v1/pair/start', { role });
      handleResponse(res, jsonMode);
      return;
    }

    console.error(`Unknown command: ${command}. Available: info, host, daemon, status, server, logs, console, config, players, pair`);
    process.exit(1);
  } catch (err) {
    console.error(`talos-cli: Core daemon unreachable (${err instanceof Error ? err.message : String(err)})`);
    process.exit(2);
  }
}

main().catch((err) => {
  console.error(`talos-cli error: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
