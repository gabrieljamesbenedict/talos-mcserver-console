import crypto from 'node:crypto';
import Fastify from 'fastify';
import fs from 'node:fs';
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
import { startTelemetrySampler } from './telemetry.js';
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
  writeJailedTextFile,
} from './fileJail.js';
import { WsHub, type Role } from './wsHub.js';
import { installServerLoader, isSupportedLoader, SUPPORTED_LOADERS } from './loaders.js';
import { createBackup, deleteBackup, restoreBackup, type BackupRow } from './backups.js';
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

export const CORE_VERSION = '0.1.0';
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
    if (typeof body.lanEnabled === 'boolean') ctx.config.lanEnabled = body.lanEnabled;
    if (typeof body.lanPort === 'number' && body.lanPort > 0 && body.lanPort < 65536) {
      ctx.config.lanPort = body.lanPort;
    }
    if (typeof body.serveWebUi === 'boolean') ctx.config.serveWebUi = body.serveWebUi;
    if (typeof body.upnpEnabled === 'boolean') ctx.config.upnpEnabled = body.upnpEnabled;
    saveConfig(ctx.dataDir, ctx.config);
    return {
      ...ctx.config,
      restartRequired: ctx.config.lanPort !== prevPort,
    };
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
    const body = (req.body ?? {}) as { cron?: string; action?: ScheduleAction; payload?: string; enabled?: boolean };
    if (!body.cron || !body.action || !['start', 'stop', 'restart', 'backup', 'command'].includes(body.action)) {
      return sendError(reply, 400, 'INVALID_INPUT', 'cron and valid action (start|stop|restart|backup|command) are required');
    }
    const schedId = `sch_${crypto.randomBytes(6).toString('hex')}`;
    const now = new Date().toISOString();
    ctx.db
      .prepare(
        `INSERT INTO schedules (id, server_id, cron, action, payload, enabled, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(schedId, id, body.cron.trim(), body.action, body.payload ?? null, body.enabled === false ? 0 : 1, now);
    return reply.code(201).send({
      id: schedId,
      serverId: id,
      cron: body.cron.trim(),
      action: body.action,
      payload: body.payload ?? null,
      enabled: body.enabled !== false,
      createdAt: now,
    });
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

  const ctx: CoreContext = { dataDir, serversDir, backupsDir, config, javaRuntimes, db, pm, wsHub, wakeProxy };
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
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
