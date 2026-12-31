import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  compareSemver,
  downloadAndVerifyAsset,
  generateApplyScript,
  isNewerVersion,
  isPackagedBinary,
  matchReleaseAssets,
  parseSemver,
  parseSha256Sums,
  type UpdateAsset,
} from '../updater.js';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe('updater semver parsing and comparison', () => {
  it('parses versions with optional v prefix, prerelease, and build metadata', () => {
    assert.deepEqual(parseSemver('v0.1.0'), { major: 0, minor: 1, patch: 0, prerelease: [] });
    assert.deepEqual(parseSemver('1.2.3-beta.2+build.45'), {
      major: 1,
      minor: 2,
      patch: 3,
      prerelease: ['beta', '2'],
    });
    assert.equal(parseSemver('not-a-version'), null);
  });

  it('compares major, minor, patch, and prerelease precedence accurately', () => {
    assert.equal(compareSemver('v0.1.0', '0.1.0'), 0);
    assert.equal(compareSemver('0.2.0', '0.1.9'), 1);
    assert.equal(compareSemver('0.1.0', '0.2.0'), -1);
    assert.equal(compareSemver('1.0.0-alpha.1', '1.0.0-alpha.2'), -1);
    assert.equal(compareSemver('1.0.0-alpha.1', '1.0.0-beta.1'), -1);
    assert.equal(compareSemver('1.0.0-rc.1', '1.0.0'), -1);
    assert.equal(compareSemver('1.0.0', '1.0.0-rc.1'), 1);
    assert.equal(isNewerVersion('v0.2.0', '0.1.0'), true);
    assert.equal(isNewerVersion('0.1.0-beta.1', '0.1.0'), false);
  });
});

describe('updater asset matching', () => {
  const sampleAssets: UpdateAsset[] = [
    { name: 'talos-core-win-x64.zip', url: 'https://example.com/core-win.zip', size: 100 },
    { name: 'talos-core-win-x64.exe', url: 'https://example.com/core-win.exe', size: 90 },
    { name: 'talos-core-linux-x64', url: 'https://example.com/core-linux', size: 95 },
    { name: 'talos-core-darwin-arm64.zip', url: 'https://example.com/core-mac.zip', size: 98 },
    { name: 'Talos-Console-Setup-0.2.0.exe', url: 'https://example.com/setup.exe', size: 200 },
    { name: 'Talos-Console-0.2.0-arm64.dmg', url: 'https://example.com/setup.dmg', size: 210 },
    { name: 'talos-desktop-0.2.0-x86_64.AppImage', url: 'https://example.com/setup.AppImage', size: 220 },
    { name: 'SHA256SUMS.txt', url: 'https://example.com/SHA256SUMS.txt', size: 10 },
  ];

  it('matches Windows x64 core zip, desktop setup exe, and checksums', () => {
    const res = matchReleaseAssets(sampleAssets, 'win32', 'x64');
    assert.equal(res.coreAsset?.name, 'talos-core-win-x64.zip');
    assert.equal(res.desktopAsset?.name, 'Talos-Console-Setup-0.2.0.exe');
    assert.equal(res.checksumAsset?.name, 'SHA256SUMS.txt');
  });

  it('matches Linux x64 core binary and AppImage', () => {
    const res = matchReleaseAssets(sampleAssets, 'linux', 'x64');
    assert.equal(res.coreAsset?.name, 'talos-core-linux-x64');
    assert.equal(res.desktopAsset?.name, 'talos-desktop-0.2.0-x86_64.AppImage');
    assert.equal(res.checksumAsset?.name, 'SHA256SUMS.txt');
  });

  it('matches macOS arm64 core zip and dmg', () => {
    const res = matchReleaseAssets(sampleAssets, 'darwin', 'arm64');
    assert.equal(res.coreAsset?.name, 'talos-core-darwin-arm64.zip');
    assert.equal(res.desktopAsset?.name, 'Talos-Console-0.2.0-arm64.dmg');
    assert.equal(res.checksumAsset?.name, 'SHA256SUMS.txt');
  });
});

describe('updater SHA-256 parsing and verification', () => {
  it('parses standard SHA256SUMS.txt format', () => {
    const hashA = 'a'.repeat(64);
    const hashB = 'B'.repeat(64);
    const map = parseSha256Sums([
      '# comment line',
      `${hashA}  talos-core-win-x64.zip`,
      `${hashB} *dist/Talos-Console-Setup-0.2.0.exe`,
      'invalid line',
    ].join('\n'));

    assert.equal(map.get('talos-core-win-x64.zip'), hashA);
    assert.equal(map.get('Talos-Console-Setup-0.2.0.exe'), hashB.toLowerCase());
    assert.equal(map.size, 2);
  });

  it('downloads and verifies matching SHA-256, and deletes file on mismatch', async () => {
    const payload = Buffer.from('talos-test-update-payload-v0.2.0');
    const goodHash = crypto.createHash('sha256').update(payload).digest('hex');
    const badHash = '0'.repeat(64);

    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      res.end(payload);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const url = `http://127.0.0.1:${port}/talos-core-test.bin`;

    const dir = makeTempDir('talos-updater-');
    try {
      const ok = await downloadAndVerifyAsset(url, goodHash, dir, 'talos-core-test.bin');
      assert.equal(ok.verified, true);
      assert.equal(ok.sha256, goodHash);
      assert.equal(fs.existsSync(ok.filePath), true);

      await assert.rejects(
        () => downloadAndVerifyAsset(url, badHash, dir, 'talos-core-bad.bin'),
        /SHA-256 verification failed/,
      );
      assert.equal(fs.existsSync(path.join(dir, 'talos-core-bad.bin')), false);
    } finally {
      server.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('updater packaged mode detection and script generation', () => {
  it('detects dev mode node binary vs packaged talos-core binary', () => {
    assert.equal(isPackagedBinary('C:\\Program Files\\nodejs\\node.exe'), false);
    assert.equal(isPackagedBinary('/usr/local/bin/node'), false);
    assert.equal(isPackagedBinary('C:\\Talos\\talos-core.exe'), true);
    assert.equal(isPackagedBinary('/opt/talos/talos-core'), true);
  });

  it('generates Windows PowerShell and POSIX shell apply scripts', () => {
    const win = generateApplyScript({
      platform: 'win32',
      pid: 1234,
      stagedFile: 'C:\\data\\updates\\0.2.0\\talos-core-win-x64.zip',
      targetExecPath: 'C:\\Talos\\talos-core.exe',
      updatesRoot: 'C:\\data\\updates',
    });
    assert.match(win.scriptPath, /apply-update\.ps1$/);
    assert.match(win.content, /\$targetPid = 1234/);
    assert.match(win.content, /Expand-Archive/);
    assert.match(win.content, /Start-Process/);

    const nix = generateApplyScript({
      platform: 'linux',
      pid: 5678,
      stagedFile: '/data/updates/0.2.0/talos-core-linux-x64',
      targetExecPath: '/opt/talos/talos-core',
      updatesRoot: '/data/updates',
    });
    assert.match(nix.scriptPath, /apply-update\.sh$/);
    assert.match(nix.content, /TARGET_PID=5678/);
    assert.match(nix.content, /chmod \+x/);
    assert.match(nix.content, /exec "\$TARGET_BIN"/);
  });
});
