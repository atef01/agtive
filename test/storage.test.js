import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  appendRecord,
  capHookErrorsLog,
  readIndex,
  writeFileAtomic,
} from '../src/storage.js';

test('storage writes index records safely and ignores corrupt lines', async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'agtive-storage-'));
  const home = path.join(base, 'home');
  try {
    await fs.mkdir(home, { recursive: true });
    const indexPath = path.join(home, 'index.jsonl');
    await fs.writeFile(
      indexPath,
      '{"id":"one"}\nnot-json\n[1,2]\n{"id":"partial"',
      'utf8',
    );

    await appendRecord({ id: 'two' }, home);
    const records = await readIndex(home);
    assert.deepEqual(
      records.map((record) => record.id),
      ['one', 'two'],
    );
    const raw = await fs.readFile(indexPath, 'utf8');
    assert.ok(raw.endsWith('{"id":"two"}\n'));

    const reportPath = path.join(home, 'reports', 'atomic.md');
    await writeFileAtomic(reportPath, 'atomic report');
    assert.equal(await fs.readFile(reportPath, 'utf8'), 'atomic report');
    const reportFiles = await fs.readdir(path.dirname(reportPath));
    assert.deepEqual(reportFiles, ['atomic.md']);
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('storage creates directories with 0o700 and files with 0o600', async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'agtive-privacy-'));
  const home = path.join(base, 'home');
  try {
    await appendRecord({ id: 'one' }, home);
    await writeFileAtomic(path.join(home, 'reports', 'one.md'), 'report');

    const entries = await fs.readdir(base, { withFileTypes: true });
    const homeEntry = entries.find((e) => e.name === 'home');
    assert.ok(homeEntry);

    const homeStat = await fs.stat(path.join(base, 'home'));
    assert.equal((homeStat.mode & 0o777), 0o700);

    const homeEntries = await fs.readdir(home, { withFileTypes: true });
    const reportsEntry = homeEntries.find((e) => e.name === 'reports');
    assert.ok(reportsEntry);
    const reportsStat = await fs.stat(path.join(home, 'reports'));
    assert.equal((reportsStat.mode & 0o777), 0o700);

    const indexStat = await fs.stat(path.join(home, 'index.jsonl'));
    assert.equal((indexStat.mode & 0o777), 0o600);

    const reportStat = await fs.stat(path.join(home, 'reports', 'one.md'));
    assert.equal((reportStat.mode & 0o777), 0o600);
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('capHookErrorsLog truncates to the last 1 MB when past 2 MB', async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'agtive-cap-'));
  const home = path.join(base, 'home');
  await fs.mkdir(home, { recursive: true });
  try {
    const logPath = path.join(home, 'hook-errors.log');
    const chunk = 'x'.repeat(1000) + '\n';
    const content = chunk.repeat(2500); // ~2.5 MB
    await fs.writeFile(logPath, content, 'utf8');

    await capHookErrorsLog(home);

    const stats = await fs.stat(logPath);
    const keep = 1024 * 1024;
    assert.ok(stats.size <= keep + 1000);
    assert.ok(stats.size > keep - 1000);

    const raw = await fs.readFile(logPath, 'utf8');
    assert.equal(raw, content.slice(-keep));
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('capHookErrorsLog leaves small logs unchanged', async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'agtive-cap-'));
  const home = path.join(base, 'home');
  await fs.mkdir(home, { recursive: true });
  try {
    const logPath = path.join(home, 'hook-errors.log');
    const content = 'small error log\n';
    await fs.writeFile(logPath, content, 'utf8');

    await capHookErrorsLog(home);

    assert.equal(await fs.readFile(logPath, 'utf8'), content);
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});
