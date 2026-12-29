import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

function getDefaultSocketPath(): string {
  if (process.env.TALOS_SOCKET) {
    return process.env.TALOS_SOCKET;
  }
  if (process.platform === 'win32') {
    return '\\\\.\\pipe\\talos-core';
  }
  return path.join(os.tmpdir(), 'talos-core.sock');
}

function getJson(socketPath: string, urlPath: string): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        socketPath,
        path: urlPath,
        method: 'GET',
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const body = Buffer.concat(chunks).toString('utf8');
          if ((res.statusCode ?? 500) >= 400) {
            reject(new Error(`HTTP ${res.statusCode}: ${body}`));
            return;
          }
          try {
            resolve(JSON.parse(body));
          } catch (err) {
            reject(err);
          }
        });
      },
    );
    req.on('error', reject);
    req.end();
  });
}

async function main() {
  const command = process.argv[2] ?? 'info';
  const socketPath = getDefaultSocketPath();

  if (command === 'info') {
    const info = await getJson(socketPath, '/api/v1/info');
    console.log(JSON.stringify(info, null, 2));
    return;
  }

  console.error(`Unknown command: ${command}. Available: info`);
  process.exit(1);
}

main().catch((err) => {
  console.error(`talos-cli error: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
