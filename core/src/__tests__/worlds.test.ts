import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { zipSync, strToU8 } from 'fflate';
import {
  detectDimensionPaths,
  extractWorldZip,
  getWorldInfo,
  validateGameruleInput,
} from '../worlds.js';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe('world dimension layout detection', () => {
  it('detects Paper/Spigot/Bukkit split dimension layout', () => {
    const dir = makeTempDir('talos-world-paper-');
    try {
      fs.mkdirSync(path.join(dir, 'smp'));
      fs.mkdirSync(path.join(dir, 'smp_nether'));
      fs.mkdirSync(path.join(dir, 'smp_the_end'));

      const dims = detectDimensionPaths(dir, 'paper', 'smp');
      assert.equal(dims.overworld.relPath, 'smp');
      assert.equal(dims.nether.relPath, 'smp_nether');
      assert.equal(dims.end.relPath, 'smp_the_end');

      const spigotDims = detectDimensionPaths(dir, 'spigot', 'smp');
      assert.equal(spigotDims.nether.relPath, 'smp_nether');
      assert.equal(spigotDims.end.relPath, 'smp_the_end');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('detects Vanilla/Fabric/Forge/NeoForge nested DIM layout and avoids double-counting size', () => {
    const dir = makeTempDir('talos-world-vanilla-');
    try {
      fs.writeFileSync(path.join(dir, 'server.properties'), 'level-name=myworld\nlevel-seed=12345\n', 'utf8');
      fs.mkdirSync(path.join(dir, 'myworld', 'DIM-1'), { recursive: true });
      fs.mkdirSync(path.join(dir, 'myworld', 'DIM1'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'myworld', 'level.dat'), 'abcd'); // 4 bytes
      fs.writeFileSync(path.join(dir, 'myworld', 'DIM-1', 'data.bin'), '123456'); // 6 bytes
      fs.writeFileSync(path.join(dir, 'myworld', 'DIM1', 'data.bin'), '1234'); // 4 bytes

      for (const loader of ['vanilla', 'fabric', 'forge', 'neoforge']) {
        const dims = detectDimensionPaths(dir, loader, 'myworld');
        assert.equal(dims.overworld.relPath, 'myworld');
        assert.equal(dims.nether.relPath, 'myworld/DIM-1');
        assert.equal(dims.end.relPath, 'myworld/DIM1');
      }

      const info = getWorldInfo(dir, 'fabric');
      assert.equal(info.levelName, 'myworld');
      assert.equal(info.seed, '12345');
      assert.equal(info.totalSizeBytes, 14);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('detects dimensions/minecraft/the_nether fallback when present', () => {
    const dir = makeTempDir('talos-world-dims-');
    try {
      fs.mkdirSync(path.join(dir, 'world', 'dimensions', 'minecraft', 'the_nether'), { recursive: true });
      fs.mkdirSync(path.join(dir, 'world', 'dimensions', 'minecraft', 'the_end'), { recursive: true });

      const dims = detectDimensionPaths(dir, 'vanilla', 'world');
      assert.equal(dims.nether.relPath, 'world/dimensions/minecraft/the_nether');
      assert.equal(dims.end.relPath, 'world/dimensions/minecraft/the_end');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('gamerule validation and sanitization', () => {
  it('accepts valid boolean and integer gamerules', () => {
    assert.deepEqual(validateGameruleInput('keepInventory', true), {
      ok: true,
      name: 'keepInventory',
      formattedValue: 'true',
    });
    assert.deepEqual(validateGameruleInput('keepInventory', 'false'), {
      ok: true,
      name: 'keepInventory',
      formattedValue: 'false',
    });
    assert.deepEqual(validateGameruleInput('randomTickSpeed', 6), {
      ok: true,
      name: 'randomTickSpeed',
      formattedValue: '6',
    });
    assert.deepEqual(validateGameruleInput('playersSleepingPercentage', '50'), {
      ok: true,
      name: 'playersSleepingPercentage',
      formattedValue: '50',
    });
  });

  it('rejects command injection and mismatched value types', () => {
    assert.equal(validateGameruleInput('keepInventory; op evil', true).ok, false);
    assert.equal(validateGameruleInput('keepInventory\nstop', true).ok, false);
    assert.equal(validateGameruleInput('123bad', true).ok, false);
    assert.equal(validateGameruleInput('keepInventory', 123).ok, false);
    assert.equal(validateGameruleInput('randomTickSpeed', 'not-a-number').ok, false);
    assert.equal(validateGameruleInput('randomTickSpeed', true).ok, false);
  });
});

describe('world archive upload safety', () => {
  it('rejects zip-slip entries and archives missing level.dat', () => {
    const dir = makeTempDir('talos-world-zip-');
    try {
      const noLevelDat = Buffer.from(zipSync({ 'readme.txt': strToU8('hi') })).toString('base64');
      assert.throws(() => extractWorldZip(dir, 'vanilla', 'bad.zip', noLevelDat, true), /level\.dat/);

      const traversalZip = Buffer.from(
        zipSync({
          'level.dat': strToU8('ok'),
          '../evil.txt': strToU8('pwned'),
        }),
      ).toString('base64');
      assert.throws(() => extractWorldZip(dir, 'vanilla', 'evil.zip', traversalZip, true), /Zip-slip/);

      const validNested = Buffer.from(
        zipSync({
          'uploaded_world/level.dat': strToU8('world-data'),
          'uploaded_world/region/r.0.0.mca': strToU8('chunk'),
        }),
      ).toString('base64');
      const res = extractWorldZip(dir, 'vanilla', 'good.zip', validNested, true);
      assert.equal(res.levelName, 'world');
      assert.equal(res.extractedFiles, 2);
      assert.equal(fs.existsSync(path.join(dir, 'world', 'level.dat')), true);
      assert.equal(fs.existsSync(path.join(dir, 'world', 'region', 'r.0.0.mca')), true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
