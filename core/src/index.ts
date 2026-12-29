import Fastify from 'fastify';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

export const CORE_VERSION = '0.1.0';
export const API_VERSION = 'v1';

export function getDefaultSocketPath(): string {
  if (process.env.TALOS_SOCKET) {
    return process.env.TALOS_SOCKET;
  }
  if (process.platform === 'win32') {
    return '\\\\.\\pipe\\talos-core';
  }
  return path.join(os.tmpdir(), 'talos-core.sock');
}

export function buildServer() {
  const app = Fastify({ logger: true });

  app.get('/api/v1/info', async () => ({
    name: 'talos',
    core_version: CORE_VERSION,
    api_version: API_VERSION,
    is_local: true,
    lan_enabled: false,
  }));

  app.get('/api/v1/servers', async () => []);

  app.post('/api/v1/pair', async (_req, reply) => {
    return reply.code(501).send({ error: 'Not implemented in 0.1.0 skeleton' });
  });

  return app;
}

async function main() {
  const app = buildServer();
  const socketPath = getDefaultSocketPath();

  if (process.platform !== 'win32' && fs.existsSync(socketPath)) {
    fs.unlinkSync(socketPath);
  }

  await app.listen({ path: socketPath });
  app.log.info(`talos-core listening on local IPC: ${socketPath}`);

  const shutdown = async () => {
    await app.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
