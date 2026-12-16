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
process.stdout.write("\\u001b[1mDONE\\u001b[0m\\n");
process.exitCode = Number(process.env.MOCK_EXIT || "0");
`;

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

function findUniquePrefix(ids, target) {
  for (let length = 1; length <= target.length; length += 1) {
    const prefix = target.slice(0, length);
    if (ids.filter((id) => id.startsWith(prefix)).length === 1) {
      return prefix;
    }
  }
  return target;
}

async function setupArchive() {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'agtive-list-'));
  const home = path.join(base, 'home');
  const workA = path.join(base, 'work-a');
  const workB = path.join(base, 'work-b');
  const script = path.join(base, 'mock-agent.mjs');
  const altAgent = path.join(base, 'node-alt');
  await fs.mkdir(workA, { recursive: true });
  await fs.mkdir(workB, { recursive: true });
  await fs.writeFile(script, MOCK_AGENT_SOURCE, 'utf8');
  await fs.symlink(process.execPath, altAgent);

  const first = runCli(
    ['run', '--agent', process.execPath, '--', script, 'alpha first task'],
    { cwd: workA, env: { AGTIVE_HOME: home } },
  );
  assert.equal(first.status, 0, first.stderr);

  const second = runCli(
    ['run', '--agent', altAgent, '--', script, 'beta second task'],
    {
      cwd: workA,
      env: { AGTIVE_HOME: home, MOCK_EXTRA: 'hiddenreportneedle' },
    },
  );
  assert.equal(second.status, 0, second.stderr);

  const third = runCli(
    ['run', '--agent', process.execPath, '--', script, 'gamma third task'],
    { cwd: workB, env: { AGTIVE_HOME: home } },
  );
  assert.equal(third.status, 0, third.stderr);

  const records = await readRecords(home);
  const byPrompt = new Map(records.map((record) => [record.prompt, record]));
  return {
    base,
    home,
    workA,
    workB,
    script,
    altAgent,
    run1: byPrompt.get('alpha first task'),
    run2: byPrompt.get('beta second task'),
    run3: byPrompt.get('gamma third task'),
  };
}

test('list shows newest-first and supports filters and limits', async () => {
  const { base, home, workA, script, altAgent, run1, run2, run3 } =
    await setupArchive();
  try {
    const all = runCli(['list'], { cwd: workA, env: { AGTIVE_HOME: home } });
    assert.equal(all.status, 0);
    assert.ok(all.stdout.indexOf(run3.id) < all.stdout.indexOf(run2.id));
    assert.ok(all.stdout.indexOf(run2.id) < all.stdout.indexOf(run1.id));
    assert.match(all.stdout, /alpha first task/);
    assert.match(all.stdout, /beta second task/);
    assert.match(all.stdout, /gamma third task/);
    assert.match(all.stdout, /ID\s+AGENT\s+EXIT\s+DURATION\s+LOCATION\s+PROMPT/);

    const limited = runCli(['list', '--limit', '2'], {
      cwd: workA,
      env: { AGTIVE_HOME: home },
    });
    assert.equal(limited.status, 0);
    assert.match(limited.stdout, new RegExp(run3.id));
    assert.match(limited.stdout, new RegExp(run2.id));
    assert.doesNotMatch(limited.stdout, new RegExp(run1.id));

    const here = runCli(['list', '--here'], {
      cwd: workA,
      env: { AGTIVE_HOME: home },
    });
    assert.equal(here.status, 0);
    assert.match(here.stdout, new RegExp(run2.id));
    assert.match(here.stdout, new RegExp(run1.id));
    assert.doesNotMatch(here.stdout, new RegExp(run3.id));

    const byAgent = runCli(['list', '--agent', altAgent], {
      cwd: workA,
      env: { AGTIVE_HOME: home },
    });
    assert.equal(byAgent.status, 0);
    assert.match(byAgent.stdout, new RegExp(run2.id));
    assert.doesNotMatch(byAgent.stdout, new RegExp(run1.id));
    assert.doesNotMatch(byAgent.stdout, new RegExp(run3.id));

    const query = runCli(['list', 'BETA'], {
      cwd: workA,
      env: { AGTIVE_HOME: home },
    });
    assert.equal(query.status, 0);
    assert.match(query.stdout, new RegExp(run2.id));
    assert.doesNotMatch(query.stdout, new RegExp(run1.id));
    assert.doesNotMatch(query.stdout, new RegExp(run3.id));

    const shallowMissing = runCli(['list', 'hiddenreportneedle'], {
      cwd: workA,
      env: { AGTIVE_HOME: home },
    });
    assert.equal(shallowMissing.status, 0);
    assert.match(shallowMissing.stdout, /No matching runs found/);

    const deepFound = runCli(
      ['list', 'hiddenreportneedle', '--deep'],
      { cwd: workA, env: { AGTIVE_HOME: home } },
    );
    assert.equal(deepFound.status, 0);
    assert.match(deepFound.stdout, new RegExp(run2.id));
    assert.doesNotMatch(deepFound.stdout, new RegExp(run1.id));
    assert.doesNotMatch(deepFound.stdout, new RegExp(run3.id));

    const seeded = await readRecords(home);
    assert.ok(seeded.some((record) => record.agent === altAgent));
    assert.ok(seeded.every((record) => record.args[0] === script));
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('show resolves latest, exact id, and unique prefix with output modes', async () => {
  const { base, home, workA, run1, run2, run3 } = await setupArchive();
  try {
    const latest = runCli(['show'], {
      cwd: workA,
      env: { AGTIVE_HOME: home },
    });
    assert.equal(latest.status, 0);
    assert.match(latest.stdout, new RegExp(`^ID: ${run3.id}`));
    assert.match(latest.stdout, /--- Prompt ---/);
    assert.match(latest.stdout, /gamma third task/);
    assert.match(latest.stdout, /--- Report ---/);
    assert.match(latest.stdout, /PROMPT:gamma third task/);

    const latestFlag = runCli(['show', '--latest'], {
      cwd: workA,
      env: { AGTIVE_HOME: home },
    });
    assert.equal(latestFlag.status, 0);
    assert.match(latestFlag.stdout, new RegExp(`^ID: ${run3.id}`));

    const prefix = findUniquePrefix(
      [run1.id, run2.id, run3.id],
      run1.id,
    );
    const byPrefix = runCli(['show', prefix], {
      cwd: workA,
      env: { AGTIVE_HOME: home },
    });
    assert.equal(byPrefix.status, 0);
    assert.match(byPrefix.stdout, new RegExp(`^ID: ${run1.id}`));
    assert.match(byPrefix.stdout, /alpha first task/);

    const exact = runCli(['show', run2.id, '--prompt-only'], {
      cwd: workA,
      env: { AGTIVE_HOME: home },
    });
    assert.equal(exact.status, 0);
    assert.equal(exact.stdout, 'beta second task\n');

    const reportOnly = runCli(['show', run3.id, '--report-only'], {
      cwd: workA,
      env: { AGTIVE_HOME: home },
    });
    assert.equal(reportOnly.status, 0);
    assert.ok(!reportOnly.stdout.includes('--- Prompt ---'));
    assert.ok(!reportOnly.stdout.includes('\u001b'));
    assert.match(reportOnly.stdout, /PROMPT:gamma third task/);

    const missing = runCli(['show', 'does-not-exist'], {
      cwd: workA,
      env: { AGTIVE_HOME: home },
    });
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /No run found/);

    const alsoMissing = runCli(['show', '--prompt-only', run2.id], {
      cwd: workA,
      env: { AGTIVE_HOME: home },
    });
    assert.equal(alsoMissing.status, 0);
    assert.equal(alsoMissing.stdout, 'beta second task\n');
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('help prints usage for all commands', () => {
  const result = runCli(['help']);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /agtive run --agent/);
  assert.match(result.stdout, /agtive list \[query\]/);
  assert.match(result.stdout, /agtive show/);
  assert.match(result.stdout, /--prompt-only/);
  assert.match(result.stdout, /--report-only/);
  assert.match(result.stdout, /agtive init/);
  assert.match(result.stdout, /configures all supported agents/);
  assert.match(result.stdout, /AGTIVE_HOME/);
  assert.match(result.stdout, /AGTIVE_DEFAULT_AGENT/);
});
