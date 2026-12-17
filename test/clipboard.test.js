import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  copyToClipboard,
  clipboardCommands,
} from '../src/clipboard.js';

const BIN = fileURLToPath(new URL('../bin/agtive.js', import.meta.url));

function runCli(args, { cwd, env = {}, input = '' } = {}) {
  return spawnSync(process.execPath, [BIN, ...args], {
    cwd,
    env: { ...process.env, ...env },
    encoding: 'utf8',
    input,
  });
}

async function readRecords(home) {
  const raw = await fs.readFile(path.join(home, 'index.jsonl'), 'utf8');
  return raw
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

async function setup() {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'agtive-clipboard-'));
  const home = path.join(base, 'home');
  const work = path.join(base, 'work');
  await fs.mkdir(work, { recursive: true });
  await fs.mkdir(home, { recursive: true });
  return { base, home, work };
}

test('clipboardCommands selects native utilities by platform and display server', () => {
  const x11 = clipboardCommands({ PATH: '/usr/bin' });
  assert.deepEqual(x11, [
    ['xclip', '-selection', 'clipboard'],
    ['xsel', '--clipboard', '--input'],
  ]);

  const wayland = clipboardCommands({
    PATH: '/usr/bin',
    WAYLAND_DISPLAY: '1',
  });
  assert.deepEqual(wayland, [['wl-copy']]);
});

test('copyToClipboard throws when no clipboard utility is available', async () => {
  await assert.rejects(
    copyToClipboard('hello'),
    /clipboard/i,
  );
});

test('copyToClipboard writes text via a stubbed wl-copy on Wayland', async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'agtive-clipboard-stub-'));
  try {
    const binDir = path.join(base, 'bin');
    await fs.mkdir(binDir, { recursive: true });
    const outFile = path.join(base, 'clipboard.txt');
    const stub = path.join(binDir, 'wl-copy');
    await fs.writeFile(
      stub,
      `#!/bin/sh\ncat > "$CLIPBOARD_OUT"\n`,
      'utf8',
    );
    await fs.chmod(stub, 0o755);

    const env = {
      ...process.env,
      WAYLAND_DISPLAY: '1',
      PATH: `${binDir}${path.delimiter}${process.env.PATH || ''}`,
      CLIPBOARD_OUT: outFile,
    };

    await copyToClipboard('clipboard contents', { env });
    assert.equal(await fs.readFile(outFile, 'utf8'), 'clipboard contents');
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('copyToClipboard throws when the clipboard utility fails', async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'agtive-clipboard-fail-'));
  try {
    const binDir = path.join(base, 'bin');
    await fs.mkdir(binDir, { recursive: true });
    const stub = path.join(binDir, 'wl-copy');
    await fs.writeFile(
      stub,
      '#!/bin/sh\nexit 1\n',
      'utf8',
    );
    await fs.chmod(stub, 0o755);

    const env = {
      ...process.env,
      WAYLAND_DISPLAY: '1',
      PATH: `${binDir}${path.delimiter}${process.env.PATH || ''}`,
    };

    await assert.rejects(
      copyToClipboard('fails', { env }),
      /clipboard/i,
    );
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('show --copy exits non-zero with a clear message when no clipboard utility exists', async () => {
  const { base, home, work } = await setup();
  try {
    const script = path.join(base, 'mock-agent.mjs');
    await fs.writeFile(
      script,
      'process.stdout.write("report output\\n");\n',
      'utf8',
    );

    const run = runCli(
      ['run', '--agent', process.execPath, '--', script, 'clip me'],
      { cwd: work, env: { AGTIVE_HOME: home } },
    );
    assert.equal(run.status, 0);

    const result = runCli(['show', '--latest', '--copy'], {
      cwd: work,
      env: { AGTIVE_HOME: home },
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /clipboard/i);
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('export --copy exits non-zero when clipboard write fails', async () => {
  const { base, home, work } = await setup();
  try {
    const script = path.join(base, 'mock-agent.mjs');
    await fs.writeFile(
      script,
      'process.stdout.write("report output\\n");\n',
      'utf8',
    );

    const run = runCli(
      ['run', '--agent', process.execPath, '--', script, 'export me'],
      { cwd: work, env: { AGTIVE_HOME: home } },
    );
    assert.equal(run.status, 0);

    const result = runCli(['export', '--stdout', '--copy'], {
      cwd: work,
      env: { AGTIVE_HOME: home },
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /clipboard/i);
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});
