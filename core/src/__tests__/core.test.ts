import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { initDatabase } from '../db.js';
import { resolveJailedPath } from '../fileJail.js';
import { ProcessManager, type ActivityEvent } from '../processManager.js';
import { readServerProperties, writeServerProperties } from '../properties.js';
import { matchesCron } from '../scheduler.js';
import { normalizeCpuPercent } from '../systemStats.js';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe('server.properties escaping and parsing', () => {
  it('unescapes Java colon escapes on read and re-escapes on write', () => {
    const dir = makeTempDir('talos-props-');
    try {
      fs.writeFileSync(
        path.join(dir, 'server.properties'),
        [
          '#Minecraft server properties',
          'level-type=minecraft\\:normal',
          'online-mode=true',
          'pvp=false',
          'max-players=32',
          'motd=Hello\\:World',
        ].join('\n'),
        'utf8',
      );
      const parsed = readServerProperties(dir);
      assert.equal(parsed['level-type'], 'minecraft:normal');
      assert.equal(parsed['online-mode'], true);
      assert.equal(parsed.pvp, false);
      assert.equal(parsed['max-players'], 32);
      assert.equal(parsed.motd, 'Hello:World');

      const res = writeServerProperties(dir, { 'level-type': 'minecraft:flat', 'max-players': 50 });
      assert.equal(res.restartRequired, true);
      const raw = fs.readFileSync(path.join(dir, 'server.properties'), 'utf8');
      assert.match(raw, /level-type=minecraft\\:flat/);
      assert.match(raw, /max-players=50/);
      assert.equal(readServerProperties(dir)['level-type'], 'minecraft:flat');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('database Migration 3 (schedules & audit_log)', () => {
  it('creates schedules with action, payload, enabled, and last_run_at columns', () => {
    const dir = makeTempDir('talos-db-');
    try {
      const db = initDatabase(dir);
      const now = new Date().toISOString();
      db.prepare(
        `INSERT INTO servers (id, name, loader, mc_version, directory, port, state, created_at, updated_at)
         VALUES ('srv_test', 'Test', 'paper', '1.21.1', ?, 25565, 'stopped', ?, ?)`,
      ).run(dir, now, now);

      db.prepare(
        `INSERT INTO schedules (id, server_id, cron, action, payload, enabled, last_run_at, created_at)
         VALUES ('sch_1', 'srv_test', '0 4 * * *', 'backup', 'nightly', 1, NULL, ?)`,
      ).run(now);

      const row = db.prepare('SELECT * FROM schedules WHERE id = ?').get('sch_1') as Record<string, unknown>;
      assert.equal(row.action, 'backup');
      assert.equal(row.payload, 'nightly');
      assert.equal(row.enabled, 1);

      db.prepare(
        `INSERT INTO audit_log (device_id, action, target, details_json, created_at)
         VALUES ('scheduler', 'schedule.backup', 'srv_test', '{}', ?)`,
      ).run(now);
      const auditCount = (db.prepare('SELECT COUNT(*) AS c FROM audit_log').get() as { c: number }).c;
      assert.equal(auditCount, 1);
      db.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('cron matching', () => {
  it('matches standard 5-field expressions and rejects invalid ones', () => {
    const d = new Date(2026, 11, 31, 4, 15, 0); // 2026-12-31 04:15 (Thu = 4)
    assert.equal(matchesCron('15 4 * * *', d), true);
    assert.equal(matchesCron('*/15 4 * * 4', d), true);
    assert.equal(matchesCron('0,15,30 1-5 * * *', d), true);
    assert.equal(matchesCron('0 5 * * *', d), false);
    assert.equal(matchesCron('invalid', d), false);
  });
});

describe('ProcessManager ANSI stripping & activity events', () => {
  it('parses Paper 24-bit ANSI join, advancement, death, and leave lines', () => {
    const dir = makeTempDir('talos-pm-');
    try {
      const db = initDatabase(dir);
      const playerEvents: Array<{ action: string; player: string }> = [];
      const activityEvents: ActivityEvent[] = [];
      const pm = new ProcessManager(db, {
        emitState: () => {},
        emitLine: () => {},
        emitPlayer: (_sid, action, player) => playerEvents.push({ action, player }),
        emitActivity: (_sid, ev) => activityEvents.push(ev),
        emitCrash: () => {},
      });

      const append = (pm as unknown as { appendLine: (sid: string, text: string) => void }).appendLine.bind(pm);
      append('srv_1', '[16:38:50 INFO]: \u001b[38;2;255;255;85mPorado joined the game\u001b[0m');
      assert.deepEqual(pm.getPlayersOnline('srv_1'), ['Porado']);

      append('srv_1', '[16:39:00 INFO]: Porado has made the advancement \u001b[38;2;85;255;85m[Monster Hunter]\u001b[0m');
      append('srv_1', '[16:39:10 INFO]: Porado fell from a high place');
      append('srv_1', '[16:40:00 INFO]: \u001b[38;2;255;255;85mPorado left the game\u001b[0m');

      assert.deepEqual(pm.getPlayersOnline('srv_1'), []);
      assert.deepEqual(playerEvents, [
        { action: 'join', player: 'Porado' },
        { action: 'leave', player: 'Porado' },
      ]);
      assert.deepEqual(
        activityEvents.map((e) => e.kind),
        ['join', 'advancement', 'death', 'leave'],
      );
      db.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('CPU percentage normalization', () => {
  it('scales CPU time to total host capacity (0-100%)', () => {
    // 2.0s of CPU time across 1.0s wall time on an 8-core host = 25% total CPU
    assert.equal(normalizeCpuPercent(2.0, 1.0, 8), 25);
    // Clamps to 100% max and 0% min
    assert.equal(normalizeCpuPercent(10.0, 1.0, 8), 100);
    assert.equal(normalizeCpuPercent(-0.5, 1.0, 8), 0);
    // Guard against zero/invalid elapsed time
    assert.equal(normalizeCpuPercent(1.0, 0, 8), 0);
  });
});

describe('file jail path resolution', () => {
  it('blocks traversal outside server root and allows relative paths', () => {
    const dir = makeTempDir('talos-jail-');
    try {
      const ok = resolveJailedPath(dir, 'server.properties');
      assert.ok(ok && ok.startsWith(fs.realpathSync(dir)));
      assert.equal(resolveJailedPath(dir, '../../etc/passwd'), null);
      assert.equal(resolveJailedPath(dir, '../outside.txt'), null);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
