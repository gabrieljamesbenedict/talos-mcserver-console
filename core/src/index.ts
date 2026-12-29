import Fastify from 'fastify';
import fs from 'node:fs';
import {
  ensureDataDirectories,
  getDefaultSocketPath,
  loadConfig,
  resolveDataDir,
  type CoreConfig,
} from './config.js';
import { initDatabase, reconcileServerStates } from './db.js';
import { discoverJavaRuntimes, type JavaRuntime } from './java.js';

export const CORE_VERSION = '0.1.0';
export const API_VERSION = 'v1';

interface CoreContext {
  dataDir: string;
  config: CoreConfig;
  javaRuntimes: JavaRuntime[];
  db: ReturnType<typeof initDatabase>;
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

export function buildServer(ctx: CoreContext) {
  const app = Fastify({ logger: true });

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

  app.get('/api/v1/servers', async () => {
    const rows = ctx.db
      .prepare('SELECT id, name, loader, mc_version, port, state FROM servers ORDER BY created_at DESC')
      .all();
    return { servers: rows };
  });

  app.post('/api/v1/pair/start', async (_req, reply) => {
    return sendError(reply, 501, 'NOT_IMPLEMENTED', 'Pairing is implemented in Slice 4');
  });

  app.post('/api/v1/pair/claim', async (_req, reply) => {
    return sendError(reply, 501, 'NOT_IMPLEMENTED', 'Pairing is implemented in Slice 4');
  });

  return app;
}

async function main() {
  const dataDir = resolveDataDir();
  ensureDataDirectories(dataDir);
  const config = loadConfig(dataDir);
  const db = initDatabase(dataDir);
  const reconciled = reconcileServerStates(db);
  const javaRuntimes = discoverJavaRuntimes();

  const app = buildServer({ dataDir, config, javaRuntimes, db });
  const socketPath = getDefaultSocketPath(dataDir);

  if (process.platform !== 'win32' && fs.existsSync(socketPath)) {
    fs.unlinkSync(socketPath);
  }

  await app.listen({ path: socketPath });
  if (process.platform !== 'win32') {
    fs.chmodSync(socketPath, 0o600);
  }

  app.log.info(
    { dataDir, socketPath, reconciledServers: reconciled, javaRuntimes: javaRuntimes.length },
    'talos-core bootstrap complete',
  );

  const shutdown = async () => {
    app.log.info('Shutting down talos-core...');
    await app.close();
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
