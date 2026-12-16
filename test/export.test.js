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

async function setupArchive() {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'agtive-export-'));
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

test('export writes full chronological Markdown history to --output', async () => {
  const { base, home, workA, run1, run2, run3 } = await setupArchive();
  try {
    const output = path.join(base, 'nested', 'history.md');
    const result = runCli(['export', '--output', output], {
      cwd: workA,
      env: { AGTIVE_HOME: home },
    });

    assert.equal(result.status, 0);
    assert.ok(result.stderr.includes(output));

    const markdown = await fs.readFile(output, 'utf8');
    assert.match(markdown, /^# agtive history export/);
    assert.match(markdown, /Entries: 3/);
    assert.ok(!markdown.includes('\u001b'));
    assert.ok(markdown.includes(`## ${run1.id}`));
    assert.ok(markdown.includes(`## ${run2.id}`));
    assert.ok(markdown.includes(`## ${run3.id}`));
    assert.ok(markdown.indexOf(run1.id) < markdown.indexOf(run2.id));
    assert.ok(markdown.indexOf(run2.id) < markdown.indexOf(run3.id));

    assert.match(markdown, /- Timestamp: /);
    assert.match(markdown, /- Agent: /);
    assert.match(markdown, /- Directory: /);
    assert.match(markdown, /- Git Branch: /);
    assert.match(markdown, /- Exit Code: 0/);
    assert.match(markdown, /- Duration: /);
    assert.match(markdown, /### Prompt/);
    assert.match(markdown, /### Report/);
    assert.ok(markdown.includes('alpha first task'));
    assert.ok(markdown.includes('PROMPT:alpha first task'));
    assert.ok(markdown.includes('hiddenreportneedle'));
    assert.ok(markdown.includes(`- Directory: ${workA}`));
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('export filters apply query, --here, --agent, --deep, and --limit', async () => {
  const { base, home, workA, workB, altAgent, run1, run2, run3 } =
    await setupArchive();
  try {
    const queryOnly = runCli(['export', 'BETA', '--stdout'], {
      cwd: workA,
      env: { AGTIVE_HOME: home },
    });
    assert.equal(queryOnly.status, 0);
    assert.match(queryOnly.stdout, /Entries: 1/);
    assert.ok(queryOnly.stdout.includes(`## ${run2.id}`));
    assert.ok(!queryOnly.stdout.includes(`## ${run1.id}`));
    assert.ok(!queryOnly.stdout.includes(`## ${run3.id}`));

    const here = runCli(['export', '--here', '--stdout'], {
      cwd: workA,
      env: { AGTIVE_HOME: home },
    });
    assert.equal(here.status, 0);
    assert.match(here.stdout, /Entries: 2/);
    assert.ok(here.stdout.includes(`## ${run1.id}`));
    assert.ok(here.stdout.includes(`## ${run2.id}`));
    assert.ok(!here.stdout.includes(`## ${run3.id}`));
    assert.ok(here.stdout.indexOf(run1.id) < here.stdout.indexOf(run2.id));

    const byAgent = runCli(['export', '--agent', altAgent, '--stdout'], {
      cwd: workB,
      env: { AGTIVE_HOME: home },
    });
    assert.equal(byAgent.status, 0);
    assert.match(byAgent.stdout, /Entries: 1/);
    assert.ok(byAgent.stdout.includes(`## ${run2.id}`));
    assert.ok(!byAgent.stdout.includes(`## ${run1.id}`));

    const shallowMissing = runCli(['export', 'hiddenreportneedle', '--stdout'], {
      cwd: workA,
      env: { AGTIVE_HOME: home },
    });
    assert.equal(shallowMissing.status, 0);
    assert.match(shallowMissing.stdout, /Entries: 0/);
    assert.ok(!shallowMissing.stdout.includes(`## ${run2.id}`));

    const deepFound = runCli(
      ['export', 'hiddenreportneedle', '--deep', '--stdout'],
      { cwd: workA, env: { AGTIVE_HOME: home } },
    );
    assert.equal(deepFound.status, 0);
    assert.match(deepFound.stdout, /Entries: 1/);
    assert.ok(deepFound.stdout.includes(`## ${run2.id}`));

    const limited = runCli(['export', '--limit', '2', '--stdout'], {
      cwd: workA,
      env: { AGTIVE_HOME: home },
    });
    assert.equal(limited.status, 0);
    assert.match(limited.stdout, /Entries: 2/);
    assert.ok(!limited.stdout.includes(`## ${run1.id}`));
    assert.ok(limited.stdout.includes(`## ${run2.id}`));
    assert.ok(limited.stdout.includes(`## ${run3.id}`));
    assert.ok(limited.stdout.indexOf(run2.id) < limited.stdout.indexOf(run3.id));
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('export supports newest-first, default filename, -o, and stdout without files', async () => {
  const { base, home, workB, run1, run2, run3 } = await setupArchive();
  try {
    const newest = runCli(['export', '--newest-first', '--stdout'], {
      cwd: workB,
      env: { AGTIVE_HOME: home },
    });
    assert.equal(newest.status, 0);
    assert.ok(newest.stdout.indexOf(run3.id) < newest.stdout.indexOf(run2.id));
    assert.ok(newest.stdout.indexOf(run2.id) < newest.stdout.indexOf(run1.id));
    assert.deepEqual(await fs.readdir(workB), []);

    const defaultRun = runCli(['export'], {
      cwd: workB,
      env: { AGTIVE_HOME: home },
    });
    assert.equal(defaultRun.status, 0);
    const files = await fs.readdir(workB);
    assert.equal(files.length, 1);
    assert.match(files[0], /^agtive-history-\d{4}-\d{2}-\d{2}\.md$/);
    assert.ok(defaultRun.stderr.includes(files[0]));
    const defaultContent = await fs.readFile(path.join(workB, files[0]), 'utf8');
    assert.ok(defaultContent.indexOf(run1.id) < defaultContent.indexOf(run2.id));
    assert.ok(defaultContent.indexOf(run2.id) < defaultContent.indexOf(run3.id));

    const shortOutput = path.join(base, 'newest.md');
    const shortRun = runCli(
      ['export', '--newest-first', '-o', shortOutput],
      { cwd: workB, env: { AGTIVE_HOME: home } },
    );
    assert.equal(shortRun.status, 0);
    assert.ok(shortRun.stderr.includes(shortOutput));
    const shortContent = await fs.readFile(shortOutput, 'utf8');
    assert.ok(shortContent.indexOf(run3.id) < shortContent.indexOf(run2.id));
    assert.ok(shortContent.indexOf(run2.id) < shortContent.indexOf(run1.id));
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('export notes missing report files cleanly', async () => {
  const { base, home, workA, run1, run2 } = await setupArchive();
  try {
    await fs.rm(path.join(home, run1.reportFile));
    const output = path.join(base, 'missing-report.md');
    const result = runCli(['export', '--output', output], {
      cwd: workA,
      env: { AGTIVE_HOME: home },
    });
    assert.equal(result.status, 0);

    const markdown = await fs.readFile(output, 'utf8');
    assert.ok(markdown.includes(`## ${run1.id}`));
    assert.match(markdown, new RegExp(`_Report not found: ${run1.reportFile}_`));
    assert.ok(markdown.includes('PROMPT:beta second task'));
    assert.ok(markdown.includes(`## ${run2.id}`));
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});
