import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  appendRecord,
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
