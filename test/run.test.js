import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const BIN = fileURLToPath(new URL('../bin/agtive.js', import.meta.url));

const MOCK_AGENT_SOURCE = `
const args = process.argv.slice(2);
process.stdout.write("\\u001b[32mPROMPT:" + args.join("|") + "\\u001b[0m\\n");
if (process.env.MOCK_EXTRA) {
  process.stdout.write(process.env.MOCK_EXTRA + "\\n");
}
if (process.env.MOCK_STDERR) {
  process.stderr.write("\\u001b[31m" + process.env.MOCK_STDERR + "\\u001b[0m\\n");
}
process.stdout.write("\\u001b[1mDONE\\u001b[0m\\n");
process.exitCode = Number(process.env.MOCK_EXIT || "0");
`;

async function setup() {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'agtive-run-'));
  const home = path.join(base, 'home');
  const work = path.join(base, 'work');
  const script = path.join(base, 'mock-agent.mjs');
  await fs.mkdir(work, { recursive: true });
  await fs.writeFile(script, MOCK_AGENT_SOURCE, 'utf8');
  return { base, home, work, script };
}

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

test('run streams output, saves stripped report, and appends metadata', async () => {
  const { base, home, work, script } = await setup();
  try {
    const result = runCli(
      ['run', '--agent', process.execPath, '--', script, 'hello ansi'],
      {
        cwd: work,
        env: { AGTIVE_HOME: home, MOCK_STDERR: 'warning text' },
      },
    );

    assert.equal(result.status, 0);
    assert.match(result.stdout, /\u001b\[32mPROMPT:hello ansi\u001b\[0m/);
    assert.match(result.stdout, /\u001b\[1mDONE\u001b\[0m/);
    assert.match(result.stderr, /Saved run \d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z_[0-9a-f]{6}/);

    const records = await readRecords(home);
    assert.equal(records.length, 1);
    const record = records[0];

    assert.match(record.id, /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z_[0-9a-f]{6}$/);
    assert.equal(new Date(record.timestamp).toISOString(), record.timestamp);
    assert.equal(record.agent, process.execPath);
    assert.deepEqual(record.args, [script]);
    assert.equal(record.cwd, work);
    assert.ok(record.gitBranch === null || typeof record.gitBranch === 'string');
    assert.equal(record.exitCode, 0);
    assert.equal(typeof record.durationMs, 'number');
    assert.ok(record.durationMs >= 0);
    assert.equal(record.prompt, 'hello ansi');
    assert.equal(record.reportFile, `reports/${record.id}.md`);

    const report = await fs.readFile(path.join(home, record.reportFile), 'utf8');
    assert.ok(!report.includes('\u001b'));
    assert.match(report, /PROMPT:hello ansi/);
    assert.match(report, /warning text/);
    assert.match(report, /DONE/);
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('run propagates exit code, reads piped stdin, and passes extra flags before prompt', async () => {
  const { base, home, work, script } = await setup();
  try {
    const stdinResult = runCli(
      ['run', '--agent', process.execPath, '--', script],
      {
        cwd: work,
        env: {
          AGTIVE_HOME: home,
          MOCK_EXIT: '7',
          MOCK_STDERR: 'stderr-err',
        },
        input: 'prompt from stdin\n',
      },
    );

    assert.equal(stdinResult.status, 7);
    assert.match(stdinResult.stderr, /stderr-err/);

    const flagResult = runCli(
      [
        'run',
        '--agent',
        process.execPath,
        '--',
        script,
        '--flag',
        'value',
        'flags and prompt',
      ],
      { cwd: work, env: { AGTIVE_HOME: home } },
    );

    assert.equal(flagResult.status, 0);

    const records = await readRecords(home);
    assert.equal(records.length, 2);

    assert.equal(records[0].prompt, 'prompt from stdin');
    assert.equal(records[0].exitCode, 7);
    assert.deepEqual(records[0].args, [script]);

    assert.equal(records[1].prompt, 'flags and prompt');
    assert.deepEqual(records[1].args, [script, '--flag', 'value']);
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('run falls back to AGTIVE_DEFAULT_AGENT and reports missing configuration', async () => {
  const { base, home, work, script } = await setup();
  try {
    const success = runCli(['run', '--', script, 'default agent prompt'], {
      cwd: work,
      env: {
        AGTIVE_HOME: home,
        AGTIVE_DEFAULT_AGENT: process.execPath,
      },
    });
    assert.equal(success.status, 0);

    const records = await readRecords(home);
    assert.equal(records.length, 1);
    assert.equal(records[0].agent, process.execPath);
    assert.equal(records[0].prompt, 'default agent prompt');

    const failure = runCli(['run', '--', script, 'no agent'], {
      cwd: work,
      env: {
        AGTIVE_HOME: home,
        AGTIVE_DEFAULT_AGENT: '',
      },
    });
    assert.equal(failure.status, 1);
    assert.match(failure.stderr, /No agent specified/);
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});
