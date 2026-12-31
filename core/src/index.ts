import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import Fastify from 'fastify';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ensureDataDirectories,
  getDefaultSocketPath,
  loadConfig,
  resolveDataDir,
  type CoreConfig,
} from './config.js';
import { initDatabase, reconcileServerStates } from './db.js';
import { discoverJavaRuntimes, type JavaRuntime } from './java.js';
import { ProcessManager, type ServerRow } from './processManager.js';
import { addPlayerEntry, getPlayerLists, removePlayerEntry, type PlayerListName } from './players.js';
import { readServerProperties, writeServerProperties, type PropertyValue } from './properties.js';
import { getTelemetrySnapshot, startTelemetrySampler } from './telemetry.js';
import {
  authenticateToken,
  claimPairingPin,
  createPairingSession,
  listDevices,
  revokeDevice,
  updateDeviceRole,
} from './auth.js';
import { getRequiredRole, hasRole, isPublicRoute, type AuthContext } from './rbac.js';
import { saveConfig } from './config.js';
import {
  deleteJailedPath,
  listJailedDirectory,
  readJailedTextFile,
  resolveJailedPath,
  writeJailedTextFile,
} from './fileJail.js';
import { WsHub, type Role } from './wsHub.js';
import { installServerLoader, isSupportedLoader, listLoaderVersions, SUPPORTED_LOADERS } from './loaders.js';
import { createBackup, deleteBackup, restoreBackup, type BackupRow } from './backups.js';
import {
  CURATED_GAMERULES,
  createNewWorldConfig,
  deleteDatapackEntry,
  extractWorldZip,
  getWorldInfo,
  isValidDimensionId,
  resetDimensionFolder,
  uploadDatapackZip,
  validateGameruleInput,
  zipDimensionBuffer,
} from './worlds.js';
import {
  deleteInstalledMod,
  getProjectVersions,
  installModrinthVersion,
  listInstalledMods,
  searchModrinth,
  toggleInstalledMod,
} from './modrinth.js';
import { CronScheduler, type ScheduleAction } from './scheduler.js';
import { WakeOnJoinManager } from './wakeProxy.js';
import { startDiscoveryResponder, type DiscoveryResponder } from './discovery.js';
import {
  applyCoreUpdate,
  checkForUpdates,
  resolveCurrentVersion,
  resolveUpdateRepo,
} from './updater.js';

export const CORE_VERSION = resolveCurrentVersion('0.1.0');
export const API_VERSION = 'v1';

interface CoreContext {
  dataDir: string;
  serversDir: string;
  backupsDir: string;
  config: CoreConfig;
  javaRuntimes: JavaRuntime[];
  db: ReturnType<typeof initDatabase>;
  pm: ProcessManager;
  wsHub: WsHub;
  wakeProxy: WakeOnJoinManager;
  onRequestShutdown?: () => void;
}

function sendError(
  reply: { code: (status: number) => { send: (body: unknown) => unknown } },
  status: number,
  code: string,
  message: string,
  details?: Record<string, unknown>,
) {
  return reply.code(status).send({
    error: { code, message, ...(details ? { details } : {}) },
  });
}

function formatServerSummary(row: ServerRow) {
  return {
    id: row.id,
    name: row.name,
    loader: row.loader,
    mcVersion: row.mc_version,
    port: row.port,
    state: row.state,
    ramMinMb: row.ram_min_mb,
    ramMaxMb: row.ram_max_mb,
  };
}

function formatServerDetail(row: ServerRow) {
  return {
    ...formatServerSummary(row),
    directory: row.directory,
    javaPath: row.java_path,
    jvmPreset: row.jvm_preset,
    autoStart: row.auto_start === 1,
    autoRestart: row.auto_restart === 1,
    idleSleepMinutes: row.idle_sleep_minutes,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function buildServer(ctx: CoreContext, options: { isLocal: boolean }) {
  const app = Fastify({ logger: true });

  app.addHook('onRequest', async (req, reply) => {
    const origin = req.headers.origin;
    if (origin) {
      reply.header('Access-Control-Allow-Origin', origin);
      reply.header('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
      reply.header('Access-Control-Allow-Headers', 'Content-Type,Authorization');
      reply.header('Vary', 'Origin');
    }
    if (req.method === 'OPTIONS') {
      return reply.code(204).send();
    }
  });

  app.addHook('preHandler', async (req, reply) => {
    const cleanPath = (req.url ?? '/').split('?')[0];
    if (options.isLocal) {
      (req as unknown as { auth: AuthContext }).auth = {
        isLocal: true,
        deviceId: 'local',
        role: 'admin',
      };
      return;
    }

    if (isPublicRoute(req.method, cleanPath)) {
      return;
    }

    if (
      ctx.config.serveWebUi &&
      (req.method === 'GET' || req.method === 'HEAD') &&
      !cleanPath.startsWith('/api/') &&
      cleanPath !== '/ws'
    ) {
      return;
    }

    const authHeader = req.headers.authorization;
    const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const verified = token ? authenticateToken(ctx.db, token, req.ip) : null;
    if (!verified) {
      return sendError(reply, 401, 'UNAUTHORIZED', 'Valid Bearer token required');
    }

    const required = getRequiredRole(req.method, cleanPath);
    if (!hasRole(verified.role, required)) {
      return sendError(reply, 403, 'FORBIDDEN', `Role '${required}' required for this endpoint`);
    }

    (req as unknown as { auth: AuthContext }).auth = {
      isLocal: false,
      deviceId: verified.deviceId,
      role: verified.role,
    };
  });

  app.get('/api/v1/info', async () => ({
    name: 'talos',
    coreVersion: CORE_VERSION,
    apiVersion: API_VERSION,
    isLocal: true,
    lanEnabled: ctx.config.lanEnabled,
    dataDir: ctx.dataDir,
    javaCount: ctx.javaRuntimes.length,
  }));

  app.get('/api/v1/system/java', async () => ({
    runtimes: ctx.javaRuntimes,
  }));

  app.get('/api/v1/system/config', async () => {
    return ctx.config;
  });

  app.patch('/api/v1/system/config', async (req) => {
    const body = (req.body ?? {}) as Partial<CoreConfig>;
    const prevPort = ctx.config.lanPort;
    const prevLanEnabled = ctx.config.lanEnabled;
    if (typeof body.lanEnabled === 'boolean') ctx.config.lanEnabled = body.lanEnabled;
    if (typeof body.lanPort === 'number' && body.lanPort > 0 && body.lanPort < 65536) {
      ctx.config.lanPort = body.lanPort;
    }
    if (typeof body.serveWebUi === 'boolean') ctx.config.serveWebUi = body.serveWebUi;
    if (typeof body.upnpEnabled === 'boolean') ctx.config.upnpEnabled = body.upnpEnabled;
    if (typeof body.autoCheckUpdates === 'boolean') ctx.config.autoCheckUpdates = body.autoCheckUpdates;
    saveConfig(ctx.dataDir, ctx.config);
    return {
      ...ctx.config,
      restartRequired: ctx.config.lanPort !== prevPort || ctx.config.lanEnabled !== prevLanEnabled,
    };
  });

  app.get('/api/v1/system/update', async (req) => {
    const query = (req.query ?? {}) as { force?: string };
    const force = query.force === '1' || query.force === 'true';
    return checkForUpdates({
      currentVersion: CORE_VERSION,
      repo: resolveUpdateRepo(ctx.config),
      force,
    });
  });

  app.post('/api/v1/system/update/check', async () => {
    return checkForUpdates({
      currentVersion: CORE_VERSION,
      repo: resolveUpdateRepo(ctx.config),
      force: true,
    });
  });

  app.post('/api/v1/system/update/apply', async (req, reply) => {
    const auth = (req as unknown as { auth?: AuthContext }).auth;
    if (auth && !hasRole(auth.role, 'admin')) {
      return sendError(reply, 403, 'FORBIDDEN', 'Admin role required to apply updates');
    }
    try {
      const result = await applyCoreUpdate({
        dataDir: ctx.dataDir,
        config: ctx.config,
        currentVersion: CORE_VERSION,
        onTriggerExit: ctx.onRequestShutdown,
      });
      if (result.status === 'refused') {
        return sendError(reply, 409, 'DEV_MODE_REFUSED', result.message);
      }
      return result;
    } catch (err) {
      return sendError(reply, 502, 'UPDATE_FAILED', err instanceof Error ? err.message : String(err));
    }
  });

  app.get('/api/v1/loaders/:loader/versions', async (req, reply) => {
    const { loader } = req.params as { loader: string };
    if (!isSupportedLoader(loader)) {
      return sendError(reply, 400, 'INVALID_LOADER', `Unsupported loader: ${loader}`);
    }
    const { includeSnapshots } = (req.query ?? {}) as { includeSnapshots?: string };
    try {
      return await listLoaderVersions(loader, { includeSnapshots: includeSnapshots === 'true' || includeSnapshots === '1' });
    } catch (err) {
      return sendError(reply, 502, 'UPSTREAM_ERROR', err instanceof Error ? err.message : String(err));
    }
  });

  app.get('/api/v1/system/directories', async (req, reply) => {
    const { path: requestedPath } = (req.query ?? {}) as { path?: string };
    const raw = (requestedPath ?? '').trim();

    if (!raw && process.platform === 'win32') {
      const drives: Array<{ name: string; path: string }> = [];
      for (let code = 65; code <= 90; code++) {
        const drive = `${String.fromCharCode(code)}:\\`;
        if (fs.existsSync(drive)) {
          drives.push({ name: drive.slice(0, 2), path: drive });
        }
      }
      return { currentPath: '', parentPath: null, directories: drives };
    }

    const target = raw ? path.resolve(raw) : os.homedir();
    if (!fs.existsSync(target)) {
      return sendError(reply, 404, 'NOT_FOUND', `Directory not found: ${target}`);
    }
    let stat: fs.Stats;
    try {
      stat = fs.statSync(target);
    } catch (err) {
      return sendError(reply, 403, 'ACCESS_DENIED', err instanceof Error ? err.message : String(err));
    }
    if (!stat.isDirectory()) {
      return sendError(reply, 400, 'NOT_A_DIRECTORY', `Not a directory: ${target}`);
    }

    const directories: Array<{ name: string; path: string }> = [];
    try {
      const items = fs.readdirSync(target, { withFileTypes: true });
      for (const item of items) {
        if (!item.isDirectory()) continue;
        directories.push({ name: item.name, path: path.join(target, item.name) });
      }
      directories.sort((a, b) => a.name.localeCompare(b.name));
    } catch (err) {
      return sendError(reply, 403, 'ACCESS_DENIED', err instanceof Error ? err.message : String(err));
    }

    const parsed = path.parse(target);
    const parentPath = target === parsed.root
      ? (process.platform === 'win32' ? '' : null)
      : path.dirname(target);

    return { currentPath: target, parentPath, directories };
  });

  app.post('/api/v1/system/open-folder', async (req, reply) => {
    const ip = req.ip ?? '';
    const isLoopback =
      options.isLocal ||
      ip === '127.0.0.1' ||
      ip === '::1' ||
      ip === '::ffff:127.0.0.1';
    if (!isLoopback) {
      return sendError(reply, 403, 'FORBIDDEN', 'Open Folder is only available from localhost');
    }

    const body = (req.body ?? {}) as { path?: string };
    const requested = (body.path ?? '').trim();
    if (!requested) {
      return sendError(reply, 400, 'INVALID_INPUT', 'path is required');
    }

    const resolvedTarget = path.resolve(requested);
    const allowedRoots = [path.resolve(ctx.dataDir), path.resolve(ctx.serversDir)];
    const serverRows = ctx.db.prepare('SELECT directory FROM servers').all() as Array<{ directory: string }>;
    for (const r of serverRows) {
      allowedRoots.push(path.resolve(r.directory));
    }
    const isAllowed = allowedRoots.some((root) => resolvedTarget === root || resolvedTarget.startsWith(root + path.sep));
    if (!isAllowed) {
      return sendError(reply, 403, 'FORBIDDEN', 'Path is outside allowed Talos directories');
    }
    if (!fs.existsSync(resolvedTarget)) {
      return sendError(reply, 404, 'NOT_FOUND', `Directory not found: ${resolvedTarget}`);
    }

    if (process.platform === 'win32') {
      execFile('explorer.exe', [resolvedTarget]);
    } else if (process.platform === 'darwin') {
      execFile('open', [resolvedTarget]);
    } else {
      execFile('xdg-open', [resolvedTarget]);
    }
    return { ok: true, path: resolvedTarget };
  });

  app.get('/api/v1/webhooks', async () => {
    const webhooks = ctx.db.prepare('SELECT * FROM webhooks ORDER BY created_at DESC').all();
    return { webhooks };
  });

  app.post('/api/v1/webhooks', async (req, reply) => {
    const body = (req.body ?? {}) as { serverId?: string | null; kind?: 'discord' | 'http'; url?: string; events?: string[] };
    if (!body.url || !body.kind || !['discord', 'http'].includes(body.kind)) {
      return sendError(reply, 400, 'INVALID_INPUT', 'kind (discord|http) and url are required');
    }
    const id = `wh_${crypto.randomBytes(6).toString('hex')}`;
    const now = new Date().toISOString();
    ctx.db
      .prepare(
        `INSERT INTO webhooks (id, server_id, kind, url, events_json, enabled, created_at)
         VALUES (?, ?, ?, ?, ?, 1, ?)`,
      )
      .run(id, body.serverId ?? null, body.kind, body.url, JSON.stringify(body.events ?? ['*']), now);
    return reply.code(201).send({ id, serverId: body.serverId ?? null, kind: body.kind, url: body.url, events: body.events ?? ['*'], enabled: true });
  });

  app.delete('/api/v1/webhooks/:webhookId', async (req, reply) => {
    const { webhookId } = req.params as { webhookId: string };
    const res = ctx.db.prepare('DELETE FROM webhooks WHERE id = ?').run(webhookId);
    if (Number(res.changes) === 0) return sendError(reply, 404, 'WEBHOOK_NOT_FOUND', 'Webhook not found');
    return reply.code(204).send();
  });

  // --- Servers CRUD ---
  app.get('/api/v1/servers', async () => {
    const rows = ctx.db
      .prepare('SELECT * FROM servers ORDER BY created_at DESC')
      .all() as unknown as ServerRow[];
    return { servers: rows.map(formatServerSummary) };
  });

  app.post('/api/v1/servers', async (req, reply) => {
    const body = (req.body ?? {}) as {
      name?: string;
      loader?: string;
      mcVersion?: string;
      port?: number;
      ramMinMb?: number;
      ramMaxMb?: number;
      acceptEula?: boolean;
    };
    if (!body.name || !body.name.trim()) {
      return sendError(reply, 400, 'INVALID_INPUT', 'Server name is required');
    }
    const id = `srv_${crypto.randomBytes(6).toString('hex')}`;
    const loader = body.loader ?? 'vanilla';
    if (!isSupportedLoader(loader)) {
      return sendError(reply, 400, 'INVALID_INPUT', `Unsupported loader: ${loader}. Supported: ${SUPPORTED_LOADERS.join(', ')}`);
    }
    const mcVersion = body.mcVersion ?? '1.21.4';
    const port = typeof body.port === 'number' ? body.port : 25565;
    const ramMinMb = typeof body.ramMinMb === 'number' ? body.ramMinMb : 1024;
    const ramMaxMb = typeof body.ramMaxMb === 'number' ? body.ramMaxMb : 2048;
    const directory = path.join(ctx.serversDir, id);
    const now = new Date().toISOString();

    fs.mkdirSync(directory, { recursive: true });
    if (body.acceptEula) {
      fs.writeFileSync(path.join(directory, 'eula.txt'), 'eula=true\n', 'utf8');
    }

    ctx.db
      .prepare(
        `INSERT INTO servers (id, name, loader, mc_version, directory, port, ram_min_mb, ram_max_mb, state, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'downloading', ?, ?)`,
      )
      .run(id, body.name.trim(), loader, mcVersion, directory, port, ramMinMb, ramMaxMb, now, now);

    // Download & install loader asynchronously; emit progress over WebSocket.
    void installServerLoader(loader, mcVersion, directory, (ev) => {
      ctx.wsHub.broadcast(id, 'console', 'server.install', {
        serverId: id,
        loader,
        mcVersion,
        ...ev,
      });
    })
      .then(() => {
        ctx.db.prepare("UPDATE servers SET state = 'stopped', updated_at = ? WHERE id = ?").run(new Date().toISOString(), id);
        ctx.wsHub.broadcast(id, 'state', 'server.state', { previousState: 'downloading', state: 'stopped', reason: 'install_complete' });
      })
      .catch((err) => {
        console.error(`[talos-core] loader install failed for ${id}:`, err);
        ctx.db.prepare("UPDATE servers SET state = 'crashed', updated_at = ? WHERE id = ?").run(new Date().toISOString(), id);
        ctx.wsHub.broadcast(id, 'state', 'server.state', { previousState: 'downloading', state: 'crashed', reason: 'install_failed' });
      });

    const row = ctx.pm.getServer(id)!;
    return reply.code(202).send(formatServerDetail(row));
  });

  app.post('/api/v1/servers/:id/install', async (req, reply) => {
    const { id } = req.params as { id: string };
    const row = ctx.pm.getServer(id);
    if (!row) return sendError(reply, 404, 'SERVER_NOT_FOUND', `Server ${id} not found`);
    if (!isSupportedLoader(row.loader)) {
      return sendError(reply, 400, 'INVALID_INPUT', `Unsupported loader: ${row.loader}`);
    }
    ctx.db.prepare("UPDATE servers SET state = 'downloading', updated_at = ? WHERE id = ?").run(new Date().toISOString(), id);
    ctx.wsHub.broadcast(id, 'state', 'server.state', { previousState: row.state, state: 'downloading', reason: 'reinstall' });
    void installServerLoader(row.loader, row.mc_version, row.directory, (ev) => {
      ctx.wsHub.broadcast(id, 'console', 'server.install', {
        serverId: id,
        loader: row.loader,
        mcVersion: row.mc_version,
        ...ev,
      });
    })
      .then(() => {
        ctx.db.prepare("UPDATE servers SET state = 'stopped', updated_at = ? WHERE id = ?").run(new Date().toISOString(), id);
        ctx.wsHub.broadcast(id, 'state', 'server.state', { previousState: 'downloading', state: 'stopped', reason: 'install_complete' });
      })
      .catch((err) => {
        console.error(`[talos-core] loader reinstall failed for ${id}:`, err);
        ctx.db.prepare("UPDATE servers SET state = 'crashed', updated_at = ? WHERE id = ?").run(new Date().toISOString(), id);
        ctx.wsHub.broadcast(id, 'state', 'server.state', { previousState: 'downloading', state: 'crashed', reason: 'install_failed' });
      });
    return reply.code(202).send({ serverId: id, status: 'installing', loader: row.loader, mcVersion: row.mc_version });
  });

  app.post('/api/v1/servers/import', async (req, reply) => {
    const body = (req.body ?? {}) as {
      name?: string;
      directory?: string;
      loader?: string;
      mcVersion?: string;
      port?: number;
    };
    if (!body.name?.trim() || !body.directory?.trim()) {
      return sendError(reply, 400, 'INVALID_INPUT', 'name and directory are required');
    }
    const resolvedDir = path.resolve(body.directory);
    if (!fs.existsSync(resolvedDir) || !fs.statSync(resolvedDir).isDirectory()) {
      return sendError(reply, 400, 'INVALID_DIRECTORY', `Directory does not exist: ${resolvedDir}`);
    }
    const existing = ctx.db.prepare('SELECT id FROM servers WHERE directory = ?').get(resolvedDir);
    if (existing) {
      return sendError(reply, 409, 'SERVER_EXISTS', 'A server using this directory is already registered');
    }
    const id = `srv_${crypto.randomBytes(6).toString('hex')}`;
    const now = new Date().toISOString();
    ctx.db
      .prepare(
        `INSERT INTO servers (id, name, loader, mc_version, directory, port, state, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'stopped', ?, ?)`,
      )
      .run(id, body.name.trim(), body.loader ?? 'custom', body.mcVersion ?? 'unknown', resolvedDir, body.port ?? 25565, now, now);
    return reply.code(201).send(formatServerDetail(ctx.pm.getServer(id)!));
  });

  app.get('/api/v1/servers/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const row = ctx.pm.getServer(id);
    if (!row) return sendError(reply, 404, 'SERVER_NOT_FOUND', 'Server not found');
    return formatServerDetail(row);
  });

  app.patch('/api/v1/servers/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const row = ctx.pm.getServer(id);
    if (!row) return sendError(reply, 404, 'SERVER_NOT_FOUND', 'Server not found');
    const body = (req.body ?? {}) as {
      name?: string;
      port?: number;
      ramMinMb?: number;
      ramMaxMb?: number;
      javaPath?: string | null;
      jvmPreset?: string;
      autoStart?: boolean;
      autoRestart?: boolean;
      idleSleepMinutes?: number;
    };
    const now = new Date().toISOString();
    ctx.db
      .prepare(
        `UPDATE servers SET
          name = ?, port = ?, ram_min_mb = ?, ram_max_mb = ?, java_path = ?,
          jvm_preset = ?, auto_start = ?, auto_restart = ?, idle_sleep_minutes = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        body.name ?? row.name,
        body.port ?? row.port,
        body.ramMinMb ?? row.ram_min_mb,
        body.ramMaxMb ?? row.ram_max_mb,
        body.javaPath !== undefined ? body.javaPath : row.java_path,
        body.jvmPreset ?? row.jvm_preset,
        body.autoStart !== undefined ? (body.autoStart ? 1 : 0) : row.auto_start,
        body.autoRestart !== undefined ? (body.autoRestart ? 1 : 0) : row.auto_restart,
        body.idleSleepMinutes ?? row.idle_sleep_minutes,
        now,
        id,
      );
    return formatServerDetail(ctx.pm.getServer(id)!);
  });

  app.delete('/api/v1/servers/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const { deleteFiles } = (req.query ?? {}) as { deleteFiles?: string };
    const row = ctx.pm.getServer(id);
    if (!row) return sendError(reply, 404, 'SERVER_NOT_FOUND', 'Server not found');
    if (row.state === 'running' || row.state === 'starting' || row.state === 'stopping') {
      return sendError(reply, 409, 'SERVER_RUNNING', 'Stop the server before deleting it');
    }
    ctx.db.prepare('DELETE FROM servers WHERE id = ?').run(id);
    if (deleteFiles === 'true' && fs.existsSync(row.directory)) {
      fs.rmSync(row.directory, { recursive: true, force: true });
    }
    return reply.code(204).send();
  });

  app.post('/api/v1/servers/:id/power', async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as { action?: 'start' | 'stop' | 'restart' | 'kill' | 'wake' };
    if (!body.action || !['start', 'stop', 'restart', 'kill', 'wake'].includes(body.action)) {
      return sendError(reply, 400, 'INVALID_ACTION', 'action must be one of start, stop, restart, kill, wake');
    }
    const result = await ctx.pm.power(id, body.action);
    if (!result.ok) {
      return sendError(reply, result.status, result.code, result.message);
    }
    return reply.code(202).send({ serverId: id, state: result.state });
  });

  app.post('/api/v1/servers/:id/command', async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as { command?: string };
    if (!body.command || !body.command.trim()) {
      return sendError(reply, 400, 'INVALID_COMMAND', 'command is required');
    }
    const result = ctx.pm.sendCommand(id, body.command);
    if (!result.ok) {
      return sendError(reply, 409, 'SERVER_NOT_RUNNING', result.error ?? 'Server not running');
    }
    return reply.code(202).send({ ok: true });
  });

  app.get('/api/v1/servers/:id/logs', async (req, reply) => {
    const { id } = req.params as { id: string };
    const row = ctx.pm.getServer(id);
    if (!row) return sendError(reply, 404, 'SERVER_NOT_FOUND', 'Server not found');
    const query = (req.query ?? {}) as { lines?: string };
    const limit = Math.min(Math.max(Number(query.lines ?? 200) || 200, 1), 2000);
    return { lines: ctx.pm.getConsoleHistory(id, limit) };
  });

  // --- Properties ---
  app.get('/api/v1/servers/:id/properties', async (req, reply) => {
    const { id } = req.params as { id: string };
    const row = ctx.pm.getServer(id);
    if (!row) return sendError(reply, 404, 'SERVER_NOT_FOUND', 'Server not found');
    return { properties: readServerProperties(row.directory) };
  });

  app.put('/api/v1/servers/:id/properties', async (req, reply) => {
    const { id } = req.params as { id: string };
    const row = ctx.pm.getServer(id);
    if (!row) return sendError(reply, 404, 'SERVER_NOT_FOUND', 'Server not found');
    const body = (req.body ?? {}) as { properties?: Record<string, PropertyValue> };
    if (!body.properties || typeof body.properties !== 'object') {
      return sendError(reply, 400, 'INVALID_INPUT', 'properties object is required');
    }
    return writeServerProperties(row.directory, body.properties);
  });

  // --- Players ---
  app.get('/api/v1/servers/:id/players', async (req, reply) => {
    const { id } = req.params as { id: string };
    const row = ctx.pm.getServer(id);
    if (!row) return sendError(reply, 404, 'SERVER_NOT_FOUND', 'Server not found');
    return getPlayerLists(row.directory, ctx.pm.getPlayersOnline(id));
  });

  app.post('/api/v1/servers/:id/players/:list', async (req, reply) => {
    const { id, list } = req.params as { id: string; list: string };
    if (!['whitelist', 'ops', 'banned-players', 'banned-ips'].includes(list)) {
      return sendError(reply, 400, 'INVALID_LIST', 'Invalid player list');
    }
    const row = ctx.pm.getServer(id);
    if (!row) return sendError(reply, 404, 'SERVER_NOT_FOUND', 'Server not found');
    const body = (req.body ?? {}) as { name?: string; ip?: string; reason?: string; level?: number };
    const entries = addPlayerEntry(row.directory, list as PlayerListName, body);
    return { list, entries };
  });

  app.delete('/api/v1/servers/:id/players/:list/:identifier', async (req, reply) => {
    const { id, list, identifier } = req.params as { id: string; list: string; identifier: string };
    if (!['whitelist', 'ops', 'banned-players', 'banned-ips'].includes(list)) {
      return sendError(reply, 400, 'INVALID_LIST', 'Invalid player list');
    }
    const row = ctx.pm.getServer(id);
    if (!row) return sendError(reply, 404, 'SERVER_NOT_FOUND', 'Server not found');
    const entries = removePlayerEntry(row.directory, list as PlayerListName, decodeURIComponent(identifier));
    return { list, entries };
  });

  app.post('/api/v1/servers/:id/players/kick', async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as { player?: string; reason?: string };
    if (!body.player) return sendError(reply, 400, 'INVALID_INPUT', 'player is required');
    const cmd = body.reason ? `kick ${body.player} ${body.reason}` : `kick ${body.player}`;
    const result = ctx.pm.sendCommand(id, cmd);
    if (!result.ok) return sendError(reply, 409, 'SERVER_NOT_RUNNING', result.error ?? 'Server not running');
    return reply.code(202).send({ ok: true });
  });

  // --- Files (Jailed) ---
  app.get('/api/v1/servers/:id/files', async (req, reply) => {
    const { id } = req.params as { id: string };
    const { path: relPath } = (req.query ?? {}) as { path?: string };
    const row = ctx.pm.getServer(id);
    if (!row) return sendError(reply, 404, 'SERVER_NOT_FOUND', 'Server not found');
    const result = listJailedDirectory(row.directory, relPath ?? '/');
    if (!result.ok) return sendError(reply, result.status, result.code, result.message);
    return { path: result.path, entries: result.entries };
  });

  app.get('/api/v1/servers/:id/file', async (req, reply) => {
    const { id } = req.params as { id: string };
    const { path: relPath } = (req.query ?? {}) as { path?: string };
    if (!relPath) return sendError(reply, 400, 'INVALID_INPUT', 'path query param is required');
    const row = ctx.pm.getServer(id);
    if (!row) return sendError(reply, 404, 'SERVER_NOT_FOUND', 'Server not found');
    const result = readJailedTextFile(row.directory, relPath);
    if (!result.ok) return sendError(reply, result.status, result.code, result.message);
    return { path: result.path, content: result.content, encoding: result.encoding };
  });

  app.get('/api/v1/servers/:id/file/download', async (req, reply) => {
    const { id } = req.params as { id: string };
    const { path: relPath } = (req.query ?? {}) as { path?: string };
    if (!relPath) return sendError(reply, 400, 'INVALID_INPUT', 'path query param is required');
    const row = ctx.pm.getServer(id);
    if (!row) return sendError(reply, 404, 'SERVER_NOT_FOUND', 'Server not found');
    const resolved = resolveJailedPath(row.directory, relPath);
    if (!resolved) return sendError(reply, 403, 'PATH_TRAVERSAL_DENIED', 'Path escapes server directory');
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
      return sendError(reply, 404, 'NOT_FOUND', 'File not found');
    }
    const filename = path.basename(resolved).replace(/"/g, '_');
    reply.header('Content-Type', 'application/octet-stream');
    reply.header('Content-Disposition', `attachment; filename="${filename}"`);
    return reply.send(fs.createReadStream(resolved));
  });

  app.get('/api/v1/servers/:id/activity', async (req, reply) => {
    const { id } = req.params as { id: string };
    const row = ctx.pm.getServer(id);
    if (!row) return sendError(reply, 404, 'SERVER_NOT_FOUND', 'Server not found');
    return { events: ctx.pm.getActivity(id, 100) };
  });

  app.get('/api/v1/servers/:id/telemetry', async (req, reply) => {
    const { id } = req.params as { id: string };
    const row = ctx.pm.getServer(id);
    if (!row) return sendError(reply, 404, 'SERVER_NOT_FOUND', 'Server not found');
    const snap = await getTelemetrySnapshot(id, row, ctx.pm);
    if ((req as unknown as { auth?: AuthContext }).auth?.role === 'player') {
      return {
        latest: snap.latest
          ? {
              cpuPercent: null,
              ramUsedMb: null,
              ramMaxMb: null,
              gpuPercent: null,
              diskMb: null,
              uptimeSec: null,
              playersOnline: snap.latest.playersOnline,
              playersMax: snap.latest.playersMax,
              tps: null,
              mspt: null,
              pid: null,
              storage: null,
              host: snap.host,
            }
          : null,
        history: [],
        host: snap.host,
        pid: null,
        storage: null,
      };
    }
    return snap;
  });

  app.put('/api/v1/servers/:id/file', async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as { path?: string; content?: string };
    const relPath = ((req.query ?? {}) as { path?: string }).path ?? body.path;
    if (!relPath) return sendError(reply, 400, 'INVALID_INPUT', 'path query param is required');
    const row = ctx.pm.getServer(id);
    if (!row) return sendError(reply, 404, 'SERVER_NOT_FOUND', 'Server not found');
    if (typeof body.content !== 'string') {
      return sendError(reply, 400, 'INVALID_INPUT', 'content string is required');
    }
    const result = writeJailedTextFile(row.directory, relPath, body.content);
    if (!result.ok) return sendError(reply, result.status, result.code, result.message);
    return { path: result.path, ok: true };
  });

  app.delete('/api/v1/servers/:id/file', async (req, reply) => {
    const { id } = req.params as { id: string };
    const { path: relPath } = (req.query ?? {}) as { path?: string };
    if (!relPath) return sendError(reply, 400, 'INVALID_INPUT', 'path query param is required');
    const row = ctx.pm.getServer(id);
    if (!row) return sendError(reply, 404, 'SERVER_NOT_FOUND', 'Server not found');
    const result = deleteJailedPath(row.directory, relPath);
    if (!result.ok) return sendError(reply, result.status, result.code, result.message);
    return reply.code(204).send();
  });

  // --- World Management ---
  app.get('/api/v1/servers/:id/world', async (req, reply) => {
    const { id } = req.params as { id: string };
    const row = ctx.pm.getServer(id);
    if (!row) return sendError(reply, 404, 'SERVER_NOT_FOUND', 'Server not found');
    try {
      return getWorldInfo(row.directory, row.loader);
    } catch (err) {
      return sendError(reply, 500, 'WORLD_READ_FAILED', err instanceof Error ? err.message : String(err));
    }
  });

  app.post('/api/v1/servers/:id/world/dimensions/:dim/reset', async (req, reply) => {
    const { id, dim } = req.params as { id: string; dim: string };
    if (!isValidDimensionId(dim)) {
      return sendError(reply, 400, 'INVALID_DIMENSION', 'Dimension must be overworld, nether, or end');
    }
    const row = ctx.pm.getServer(id);
    if (!row) return sendError(reply, 404, 'SERVER_NOT_FOUND', 'Server not found');
    if (row.state !== 'stopped' && row.state !== 'crashed') {
      return sendError(reply, 409, 'SERVER_RUNNING', 'Stop the server before resetting a dimension');
    }
    const body = (req.body ?? {}) as { backup?: boolean };
    const shouldBackup = body.backup !== false;
    let backupId: string | null = null;
    try {
      if (shouldBackup) {
        const bak = await createBackup(ctx.db, ctx.pm, ctx.backupsDir, id, { label: `pre-reset-${dim}` });
        backupId = bak.id;
      }
      const res = resetDimensionFolder(row.directory, row.loader, dim);
      return { ok: true, dim, deletedPath: res.deletedPath, backupId };
    } catch (err) {
      return sendError(reply, 500, 'DIMENSION_RESET_FAILED', err instanceof Error ? err.message : String(err));
    }
  });

  app.get('/api/v1/servers/:id/world/dimensions/:dim/download', async (req, reply) => {
    const { id, dim } = req.params as { id: string; dim: string };
    if (!isValidDimensionId(dim)) {
      return sendError(reply, 400, 'INVALID_DIMENSION', 'Dimension must be overworld, nether, or end');
    }
    const row = ctx.pm.getServer(id);
    if (!row) return sendError(reply, 404, 'SERVER_NOT_FOUND', 'Server not found');
    try {
      const { filename, buffer } = zipDimensionBuffer(row.directory, row.loader, dim);
      reply.header('Content-Type', 'application/zip');
      reply.header('Content-Disposition', `attachment; filename="${filename}"`);
      return reply.send(buffer);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('does not exist')) return sendError(reply, 404, 'DIMENSION_NOT_FOUND', msg);
      return sendError(reply, 500, 'DIMENSION_DOWNLOAD_FAILED', msg);
    }
  });

  app.post('/api/v1/servers/:id/world/new', async (req, reply) => {
    const { id } = req.params as { id: string };
    const row = ctx.pm.getServer(id);
    if (!row) return sendError(reply, 404, 'SERVER_NOT_FOUND', 'Server not found');
    if (row.state !== 'stopped' && row.state !== 'crashed') {
      return sendError(reply, 409, 'SERVER_RUNNING', 'Stop the server before creating a new world');
    }
    const body = (req.body ?? {}) as {
      levelName?: string;
      seed?: string;
      worldType?: string;
      wipeExisting?: boolean;
      backup?: boolean;
    };
    if (!body.levelName || !body.levelName.trim()) {
      return sendError(reply, 400, 'INVALID_INPUT', 'levelName is required');
    }
    let backupId: string | null = null;
    try {
      if (body.wipeExisting && body.backup !== false) {
        const bak = await createBackup(ctx.db, ctx.pm, ctx.backupsDir, id, { label: `pre-new-world-${body.levelName.trim()}` });
        backupId = bak.id;
      }
      const res = createNewWorldConfig(row.directory, row.loader, {
        levelName: body.levelName,
        seed: body.seed,
        worldType: body.worldType,
        wipeExisting: Boolean(body.wipeExisting),
      });
      return { ok: true, ...res, backupId };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('Invalid world')) return sendError(reply, 400, 'INVALID_INPUT', msg);
      return sendError(reply, 500, 'NEW_WORLD_FAILED', msg);
    }
  });

  app.post('/api/v1/servers/:id/world/upload', { bodyLimit: 100 * 1024 * 1024 }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const row = ctx.pm.getServer(id);
    if (!row) return sendError(reply, 404, 'SERVER_NOT_FOUND', 'Server not found');
    if (row.state !== 'stopped' && row.state !== 'crashed') {
      return sendError(reply, 409, 'SERVER_RUNNING', 'Stop the server before uploading a world archive');
    }
    const body = (req.body ?? {}) as {
      filename?: string;
      contentBase64?: string;
      replaceExisting?: boolean;
    };
    if (!body.filename || !body.contentBase64) {
      return sendError(reply, 400, 'INVALID_INPUT', 'filename and contentBase64 are required');
    }
    try {
      const result = extractWorldZip(
        row.directory,
        row.loader,
        body.filename,
        body.contentBase64,
        Boolean(body.replaceExisting),
      );
      return reply.code(201).send({ ok: true, ...result });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('already exists')) return sendError(reply, 409, 'WORLD_EXISTS', msg);
      if (msg.includes('Zip-slip') || msg.includes('level.dat') || msg.includes('.zip') || msg.includes('Invalid')) {
        return sendError(reply, 400, 'INVALID_ARCHIVE', msg);
      }
      return sendError(reply, 500, 'WORLD_UPLOAD_FAILED', msg);
    }
  });

  app.get('/api/v1/servers/:id/world/gamerules', async (req, reply) => {
    const { id } = req.params as { id: string };
    const row = ctx.pm.getServer(id);
    if (!row) return sendError(reply, 404, 'SERVER_NOT_FOUND', 'Server not found');
    return {
      running: row.state === 'running',
      gamerules: CURATED_GAMERULES,
    };
  });

  app.post('/api/v1/servers/:id/world/gamerules', async (req, reply) => {
    const { id } = req.params as { id: string };
    const row = ctx.pm.getServer(id);
    if (!row) return sendError(reply, 404, 'SERVER_NOT_FOUND', 'Server not found');
    if (row.state !== 'running') {
      return sendError(reply, 409, 'SERVER_NOT_RUNNING', 'Server must be running to apply gamerules');
    }
    const body = (req.body ?? {}) as { name?: string; value?: unknown };
    const check = validateGameruleInput(body.name ?? '', body.value);
    if (!check.ok) {
      return sendError(reply, 400, 'INVALID_GAMERULE', check.message);
    }
    const res = ctx.pm.sendCommand(id, `gamerule ${check.name} ${check.formattedValue}`);
    if (!res.ok) {
      return sendError(reply, 409, 'SERVER_NOT_RUNNING', res.error ?? 'Server not running');
    }
    return { ok: true, name: check.name, value: check.formattedValue };
  });

  app.post('/api/v1/servers/:id/world/datapacks', { bodyLimit: 32 * 1024 * 1024 }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const row = ctx.pm.getServer(id);
    if (!row) return sendError(reply, 404, 'SERVER_NOT_FOUND', 'Server not found');
    const body = (req.body ?? {}) as { filename?: string; contentBase64?: string };
    if (!body.filename || !body.contentBase64) {
      return sendError(reply, 400, 'INVALID_INPUT', 'filename and contentBase64 are required');
    }
    try {
      const entry = uploadDatapackZip(row.directory, body.filename, body.contentBase64);
      return reply.code(201).send(entry);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('Zip-slip') || msg.includes('Datapack') || msg.includes('Invalid') || msg.includes('empty')) {
        return sendError(reply, 400, 'INVALID_DATAPACK', msg);
      }
      return sendError(reply, 500, 'DATAPACK_UPLOAD_FAILED', msg);
    }
  });

  app.delete('/api/v1/servers/:id/world/datapacks/:name', async (req, reply) => {
    const { id, name } = req.params as { id: string; name: string };
    const row = ctx.pm.getServer(id);
    if (!row) return sendError(reply, 404, 'SERVER_NOT_FOUND', 'Server not found');
    try {
      const deleted = deleteDatapackEntry(row.directory, decodeURIComponent(name));
      if (!deleted) return sendError(reply, 404, 'DATAPACK_NOT_FOUND', 'Datapack not found');
      return reply.code(204).send();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('Invalid') || msg.includes('Unsafe')) {
        return sendError(reply, 400, 'INVALID_INPUT', msg);
      }
      return sendError(reply, 500, 'DATAPACK_DELETE_FAILED', msg);
    }
  });

  app.post('/api/v1/servers/:id/world/datapacks/reload', async (req, reply) => {
    const { id } = req.params as { id: string };
    const row = ctx.pm.getServer(id);
    if (!row) return sendError(reply, 404, 'SERVER_NOT_FOUND', 'Server not found');
    if (row.state !== 'running') {
      return sendError(reply, 409, 'SERVER_NOT_RUNNING', 'Server must be running to reload datapacks');
    }
    const res = ctx.pm.sendCommand(id, 'reload');
    if (!res.ok) {
      return sendError(reply, 409, 'SERVER_NOT_RUNNING', res.error ?? 'Server not running');
    }
    return reply.code(202).send({ ok: true });
  });

  // --- Backups ---
  app.get('/api/v1/servers/:id/backups', async (req, reply) => {
    const { id } = req.params as { id: string };
    const row = ctx.pm.getServer(id);
    if (!row) return sendError(reply, 404, 'SERVER_NOT_FOUND', 'Server not found');
    const backups = ctx.db.prepare('SELECT * FROM backups WHERE server_id = ? ORDER BY created_at DESC').all(id);
    return { backups };
  });

  app.post('/api/v1/servers/:id/backups', async (req, reply) => {
    const { id } = req.params as { id: string };
    const row = ctx.pm.getServer(id);
    if (!row) return sendError(reply, 404, 'SERVER_NOT_FOUND', 'Server not found');
    const body = (req.body ?? {}) as { label?: string; maxBackups?: number };
    try {
      const backup = await createBackup(ctx.db, ctx.pm, ctx.backupsDir, id, {
        label: body.label,
        maxBackups: body.maxBackups,
      });
      return reply.code(201).send(backup);
    } catch (err) {
      return sendError(reply, 500, 'BACKUP_FAILED', err instanceof Error ? err.message : String(err));
    }
  });

  app.post('/api/v1/servers/:id/backups/:backupId/restore', async (req, reply) => {
    const { id, backupId } = req.params as { id: string; backupId: string };
    try {
      const result = restoreBackup(ctx.db, ctx.pm, id, backupId);
      return result;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('running')) return sendError(reply, 409, 'SERVER_RUNNING', msg);
      if (msg.includes('not found')) return sendError(reply, 404, 'BACKUP_NOT_FOUND', msg);
      if (msg.includes('Zip-slip')) return sendError(reply, 400, 'UNSAFE_ARCHIVE', msg);
      return sendError(reply, 500, 'RESTORE_FAILED', msg);
    }
  });

  app.delete('/api/v1/servers/:id/backups/:backupId', async (req, reply) => {
    const { id, backupId } = req.params as { id: string; backupId: string };
    const ok = deleteBackup(ctx.db, id, backupId);
    if (!ok) return sendError(reply, 404, 'BACKUP_NOT_FOUND', 'Backup not found');
    return reply.code(204).send();
  });

  app.get('/api/v1/servers/:id/backups/:backupId/download', async (req, reply) => {
    const { id, backupId } = req.params as { id: string; backupId: string };
    const backup = ctx.db
      .prepare('SELECT * FROM backups WHERE id = ? AND server_id = ?')
      .get(backupId, id) as unknown as BackupRow | undefined;
    if (!backup || !fs.existsSync(backup.file_path)) {
      return sendError(reply, 404, 'BACKUP_NOT_FOUND', 'Backup not found');
    }
    reply.header('Content-Type', 'application/zip');
    reply.header('Content-Disposition', `attachment; filename="${path.basename(backup.file_path)}"`);
    return reply.send(fs.createReadStream(backup.file_path));
  });

  // --- Modrinth Proxy & Installed Mods/Plugins ---
  app.get('/api/v1/modrinth/search', async (req, reply) => {
    const q = (req.query ?? {}) as { q?: string; loader?: string; mcVersion?: string; limit?: string; offset?: string };
    try {
      return await searchModrinth(q.q ?? '', {
        loader: q.loader,
        mcVersion: q.mcVersion,
        limit: q.limit ? Number(q.limit) : undefined,
        offset: q.offset ? Number(q.offset) : undefined,
      });
    } catch (err) {
      return sendError(reply, 502, 'MODRINTH_ERROR', err instanceof Error ? err.message : String(err));
    }
  });

  app.get('/api/v1/modrinth/projects/:projectId/versions', async (req, reply) => {
    const { projectId } = req.params as { projectId: string };
    const q = (req.query ?? {}) as { loader?: string; mcVersion?: string };
    try {
      const versions = await getProjectVersions(projectId, { loader: q.loader, mcVersion: q.mcVersion });
      return { versions };
    } catch (err) {
      return sendError(reply, 502, 'MODRINTH_ERROR', err instanceof Error ? err.message : String(err));
    }
  });

  app.get('/api/v1/servers/:id/mods', async (req, reply) => {
    const { id } = req.params as { id: string };
    const row = ctx.pm.getServer(id);
    if (!row) return sendError(reply, 404, 'SERVER_NOT_FOUND', 'Server not found');
    return { mods: listInstalledMods(row.directory, row.loader) };
  });

  app.post('/api/v1/servers/:id/mods/install', async (req, reply) => {
    const { id } = req.params as { id: string };
    const row = ctx.pm.getServer(id);
    if (!row) return sendError(reply, 404, 'SERVER_NOT_FOUND', 'Server not found');
    const body = (req.body ?? {}) as { versionId?: string };
    if (!body.versionId) return sendError(reply, 400, 'INVALID_INPUT', 'versionId is required');
    try {
      const installed = await installModrinthVersion(row.directory, row.loader, body.versionId);
      return reply.code(201).send(installed);
    } catch (err) {
      return sendError(reply, 502, 'MOD_INSTALL_FAILED', err instanceof Error ? err.message : String(err));
    }
  });

  app.post('/api/v1/servers/:id/mods/:filename/toggle', async (req, reply) => {
    const { id, filename } = req.params as { id: string; filename: string };
    const row = ctx.pm.getServer(id);
    if (!row) return sendError(reply, 404, 'SERVER_NOT_FOUND', 'Server not found');
    try {
      return toggleInstalledMod(row.directory, row.loader, decodeURIComponent(filename));
    } catch (err) {
      return sendError(reply, 400, 'MOD_TOGGLE_FAILED', err instanceof Error ? err.message : String(err));
    }
  });

  app.delete('/api/v1/servers/:id/mods/:filename', async (req, reply) => {
    const { id, filename } = req.params as { id: string; filename: string };
    const row = ctx.pm.getServer(id);
    if (!row) return sendError(reply, 404, 'SERVER_NOT_FOUND', 'Server not found');
    const ok = deleteInstalledMod(row.directory, row.loader, decodeURIComponent(filename));
    if (!ok) return sendError(reply, 404, 'MOD_NOT_FOUND', 'Mod/plugin not found');
    return reply.code(204).send();
  });

  // --- Schedules ---
  app.get('/api/v1/servers/:id/schedules', async (req, reply) => {
    const { id } = req.params as { id: string };
    const row = ctx.pm.getServer(id);
    if (!row) return sendError(reply, 404, 'SERVER_NOT_FOUND', 'Server not found');
    const schedules = ctx.db.prepare('SELECT * FROM schedules WHERE server_id = ? ORDER BY created_at DESC').all(id);
    return { schedules };
  });

  app.post('/api/v1/servers/:id/schedules', async (req, reply) => {
    const { id } = req.params as { id: string };
    const row = ctx.pm.getServer(id);
    if (!row) return sendError(reply, 404, 'SERVER_NOT_FOUND', 'Server not found');
    const body = (req.body ?? {}) as { cron?: string; action?: ScheduleAction; payload?: string | null; enabled?: boolean };
    const validActions = ['start', 'stop', 'restart', 'backup', 'command', 'sequence'];
    if (!body.cron || !body.action || !validActions.includes(body.action)) {
      return sendError(reply, 400, 'INVALID_INPUT', `cron and valid action (${validActions.join('|')}) are required`);
    }
    if (body.action === 'sequence') {
      try {
        const parsed = JSON.parse(body.payload ?? '[]');
        if (!Array.isArray(parsed) || parsed.length === 0) {
          return sendError(reply, 400, 'INVALID_INPUT', 'sequence payload must be a non-empty JSON array of steps');
        }
      } catch {
        return sendError(reply, 400, 'INVALID_INPUT', 'sequence payload must be valid JSON');
      }
    }
    const schedId = `sch_${crypto.randomBytes(6).toString('hex')}`;
    const now = new Date().toISOString();
    ctx.db
      .prepare(
        `INSERT INTO schedules (id, server_id, cron, action, payload, enabled, last_run_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, NULL, ?)`,
      )
      .run(schedId, id, body.cron.trim(), body.action, body.payload ?? null, body.enabled === false ? 0 : 1, now);
    return reply.code(201).send({
      id: schedId,
      server_id: id,
      cron: body.cron.trim(),
      action: body.action,
      payload: body.payload ?? null,
      enabled: body.enabled === false ? 0 : 1,
      last_run_at: null,
      created_at: now,
    });
  });

  app.patch('/api/v1/servers/:id/schedules/:scheduleId', async (req, reply) => {
    const { id, scheduleId } = req.params as { id: string; scheduleId: string };
    const existing = ctx.db
      .prepare('SELECT * FROM schedules WHERE id = ? AND server_id = ?')
      .get(scheduleId, id) as Record<string, unknown> | undefined;
    if (!existing) return sendError(reply, 404, 'SCHEDULE_NOT_FOUND', 'Schedule not found');
    const body = (req.body ?? {}) as { cron?: string; action?: ScheduleAction; payload?: string | null; enabled?: boolean };
    const nextCron = typeof body.cron === 'string' && body.cron.trim() ? body.cron.trim() : String(existing.cron);
    const nextAction = body.action && ['start', 'stop', 'restart', 'backup', 'command', 'sequence'].includes(body.action)
      ? body.action
      : (existing.action as ScheduleAction);
    const nextPayload = body.payload !== undefined ? body.payload : (existing.payload as string | null);
    const nextEnabled = typeof body.enabled === 'boolean' ? (body.enabled ? 1 : 0) : Number(existing.enabled);

    ctx.db
      .prepare('UPDATE schedules SET cron = ?, action = ?, payload = ?, enabled = ? WHERE id = ? AND server_id = ?')
      .run(nextCron, nextAction, nextPayload, nextEnabled, scheduleId, id);

    return ctx.db.prepare('SELECT * FROM schedules WHERE id = ? AND server_id = ?').get(scheduleId, id);
  });

  app.delete('/api/v1/servers/:id/schedules/:scheduleId', async (req, reply) => {
    const { id, scheduleId } = req.params as { id: string; scheduleId: string };
    const res = ctx.db.prepare('DELETE FROM schedules WHERE id = ? AND server_id = ?').run(scheduleId, id);
    if (Number(res.changes) === 0) return sendError(reply, 404, 'SCHEDULE_NOT_FOUND', 'Schedule not found');
    return reply.code(204).send();
  });

  // --- Wake-on-Join TCP Proxy ---
  app.post('/api/v1/servers/:id/wake-proxy', async (req, reply) => {
    const { id } = req.params as { id: string };
    const row = ctx.pm.getServer(id);
    if (!row) return sendError(reply, 404, 'SERVER_NOT_FOUND', 'Server not found');
    const body = (req.body ?? {}) as { enabled?: boolean };
    if (body.enabled) {
      if (row.state === 'running') {
        return sendError(reply, 409, 'SERVER_RUNNING', 'Cannot enable wake proxy while server is running');
      }
      ctx.wakeProxy.enable(id, row.port);
    } else {
      ctx.wakeProxy.disable(id);
    }
    return { serverId: id, enabled: ctx.wakeProxy.isListening(id), port: row.port };
  });

  app.post('/api/v1/pair/start', async (req, reply) => {
    const body = (req.body ?? {}) as { role?: Role; ttlSeconds?: number };
    const role = body.role ?? 'player';
    if (!['admin', 'moderator', 'player'].includes(role)) {
      return sendError(reply, 400, 'INVALID_ROLE', 'role must be admin, moderator, or player');
    }
    const session = createPairingSession(ctx.db, role, body.ttlSeconds ?? 300);
    return reply.code(201).send(session);
  });

  app.post('/api/v1/pair/claim', async (req, reply) => {
    const body = (req.body ?? {}) as { pin?: string; deviceName?: string };
    if (!body.pin || !/^[0-9]{6}$/.test(body.pin) || !body.deviceName?.trim()) {
      return sendError(reply, 400, 'INVALID_INPUT', '6-digit pin and deviceName are required');
    }
    const result = claimPairingPin(ctx.db, body.pin, body.deviceName, req.ip);
    if (!result.ok) {
      return sendError(reply, result.status, result.code, result.message);
    }
    return { deviceId: result.deviceId, role: result.role, token: result.token };
  });

  app.get('/api/v1/devices', async () => ({
    devices: listDevices(ctx.db),
  }));

  app.patch('/api/v1/devices/:deviceId', async (req, reply) => {
    const { deviceId } = req.params as { deviceId: string };
    const body = (req.body ?? {}) as { role?: Role };
    if (!body.role || !['admin', 'moderator', 'player'].includes(body.role)) {
      return sendError(reply, 400, 'INVALID_ROLE', 'role must be admin, moderator, or player');
    }
    const ok = updateDeviceRole(ctx.db, deviceId, body.role);
    if (!ok) return sendError(reply, 404, 'DEVICE_NOT_FOUND', 'Device not found');
    return { deviceId, role: body.role };
  });

  app.delete('/api/v1/devices/:deviceId', async (req, reply) => {
    const { deviceId } = req.params as { deviceId: string };
    const ok = revokeDevice(ctx.db, deviceId);
    if (!ok) return sendError(reply, 404, 'DEVICE_NOT_FOUND', 'Device not found');
    ctx.wsHub.revokeDevice(deviceId);
    return reply.code(204).send();
  });

  // --- Optional Static Web UI Serving (SPA fallback) ---
  const MIME_TYPES: Record<string, string> = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.ico': 'image/x-icon',
    '.woff2': 'font/woff2',
  };
  const webDistDir = path.resolve(process.cwd(), 'apps', 'web', 'dist');

  app.setNotFoundHandler((req, reply) => {
    const cleanPath = (req.url ?? '/').split('?')[0];
    if (
      !ctx.config.serveWebUi ||
      (req.method !== 'GET' && req.method !== 'HEAD') ||
      cleanPath.startsWith('/api/') ||
      cleanPath === '/ws'
    ) {
      return sendError(reply, 404, 'NOT_FOUND', `Route not found: ${cleanPath}`);
    }

    const indexPath = path.join(webDistDir, 'index.html');
    if (!fs.existsSync(indexPath)) {
      return sendError(reply, 404, 'WEB_UI_NOT_BUILT', 'Web UI dist/index.html not found');
    }

    const requestedRel = cleanPath === '/' ? 'index.html' : cleanPath.replace(/^\/+/, '');
    const candidate = path.resolve(webDistDir, requestedRel);
    const rootWithSep = webDistDir.endsWith(path.sep) ? webDistDir : `${webDistDir}${path.sep}`;
    const targetFile =
      candidate.startsWith(rootWithSep) && fs.existsSync(candidate) && fs.statSync(candidate).isFile()
        ? candidate
        : indexPath;

    const ext = path.extname(targetFile).toLowerCase();
    reply.header('Content-Type', MIME_TYPES[ext] ?? 'application/octet-stream');
    return reply.send(fs.createReadStream(targetFile));
  });

  return app;
}

async function main() {
  const { dataDir, serversDir, backupsDir } = ensureDataDirectories(resolveDataDir());
  const config = loadConfig(dataDir);
  const db = initDatabase(dataDir);
  const reconciled = reconcileServerStates(db);
  const javaRuntimes = discoverJavaRuntimes();

  let wsHub!: WsHub;
  const pm = new ProcessManager(db, {
    emitState: (serverId, previousState, state, reason, exitCode) => {
      wsHub.broadcast(serverId, 'state', 'server.state', { previousState, state, reason, exitCode });
    },
    emitLine: (serverId, line) => {
      wsHub.broadcast(serverId, 'console', 'console.line', line);
    },
    emitPlayer: (serverId, action, player, playersOnline) => {
      wsHub.broadcast(serverId, 'players', 'player.event', { action, player, uuid: null, playersOnline });
    },
    emitActivity: (serverId, event) => {
      wsHub.broadcast(serverId, 'players', 'activity.event', event);
    },
    emitCrash: (serverId, exitCode, autoRestarting, attempt, diagnosis) => {
      wsHub.broadcast(serverId, 'alerts', 'crash.detected', { exitCode, autoRestarting, attempt, diagnosis });
    },
  });

  wsHub = new WsHub({
    authenticateToken: (token) => authenticateToken(db, token),
    getConsoleHistory: (serverId) => pm.getConsoleHistory(serverId, 200),
    onConsoleInput: (serverId, command) => pm.sendCommand(serverId, command),
  });

  const wakeProxy = new WakeOnJoinManager(pm);
  const scheduler = new CronScheduler(db, pm, backupsDir);
  scheduler.start();

  let shutdownFn: (() => Promise<void>) | null = null;
  const ctx: CoreContext = {
    dataDir,
    serversDir,
    backupsDir,
    config,
    javaRuntimes,
    db,
    pm,
    wsHub,
    wakeProxy,
    onRequestShutdown: () => {
      if (shutdownFn) void shutdownFn();
    },
  };
  const localApp = buildServer(ctx, { isLocal: true });
  const socketPath = getDefaultSocketPath(dataDir);

  if (process.platform !== 'win32' && fs.existsSync(socketPath)) {
    fs.unlinkSync(socketPath);
  }

  wsHub.attachToServer(localApp.server, true);
  await localApp.listen({ path: socketPath });
  if (process.platform !== 'win32') {
    fs.chmodSync(socketPath, 0o600);
  }

  let lanApp: ReturnType<typeof buildServer> | null = null;
  let discovery: DiscoveryResponder | null = null;
  const httpHost = config.lanEnabled ? '0.0.0.0' : '127.0.0.1';
  lanApp = buildServer(ctx, { isLocal: false });
  wsHub.attachToServer(lanApp.server, false);
  await lanApp.listen({ host: httpHost, port: config.lanPort });
  if (config.lanEnabled) {
    discovery = startDiscoveryResponder({ lanPort: config.lanPort, version: CORE_VERSION });
    lanApp.log.info({ host: httpHost, port: config.lanPort }, 'talos-core LAN TCP listener enabled');
  } else {
    lanApp.log.info({ host: httpHost, port: config.lanPort }, 'talos-core loopback TCP listener enabled (LAN off)');
  }

  localApp.log.info(
    {
      dataDir,
      socketPath,
      lanEnabled: config.lanEnabled,
      lanPort: config.lanPort,
      reconciledServers: reconciled,
      javaRuntimes: javaRuntimes.length,
    },
    'talos-core bootstrap complete',
  );

  const telemetryTimer = startTelemetrySampler(db, pm, wsHub, 1000);

  const shutdown = async () => {
    localApp.log.info('Shutting down talos-core...');
    clearInterval(telemetryTimer);
    discovery?.close();
    await pm.stopAll();
    wsHub.closeAll();
    if (lanApp) await lanApp.close();
    await localApp.close();
    db.close();
    if (process.platform !== 'win32' && fs.existsSync(socketPath)) {
      fs.unlinkSync(socketPath);
    }
    process.exit(0);
  };
  shutdownFn = shutdown;
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
