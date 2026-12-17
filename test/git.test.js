import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { getGitBranch, getGitContext } from '../src/git.js';

const BIN = fileURLToPath(new URL('../bin/agtive.js', import.meta.url));

function runCli(args, { cwd, env = {}, input = '' } = {}) {
  return spawnSync(process.execPath, [BIN, ...args], {
    cwd,
    env: { ...process.env, ...env },
    encoding: 'utf8',
    input,
  });
}

function runGit(args, { cwd, env = {} } = {}) {
  return spawnSync('git', args, {
    cwd,
    env: { ...process.env, ...env },
    encoding: 'utf8',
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
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'agtive-git-'));
  const home = path.join(base, 'home');
  const work = path.join(base, 'work');
  await fs.mkdir(work, { recursive: true });
  await fs.mkdir(home, { recursive: true });
  return { base, home, work };
}

test('getGitContext returns undefined outside a git repo', () => {
  assert.equal(getGitContext(os.tmpdir()), undefined);
  assert.equal(getGitBranch(os.tmpdir()), null);
});

test('getGitContext does not throw for missing or unreadable directories', () => {
  assert.equal(getGitContext('/nonexistent/path/xyz'), undefined);
  assert.equal(getGitBranch('/nonexistent/path/xyz'), null);
});

test('getGitContext reports branch and dirty file count inside a git repo', async () => {
  const { base, work } = await setup();
  try {
    assert.equal(runGit(['init', '-q'], { cwd: work }).status, 0);
    assert.equal(
      runGit(['-c', 'user.name=Test', '-c', 'user.email=test@test', 'commit', '-q', '--allow-empty', '-m', 'initial'], { cwd: work }).status,
      0,
    );

    const clean = getGitContext(work);
    assert.ok(clean, 'expected git context inside a repo');
    assert.equal(typeof clean.branch, 'string');
    assert.ok(clean.branch.length > 0);
    assert.equal(clean.dirtyFiles, 0);
    assert.equal(getGitBranch(work), clean.branch);

    await fs.writeFile(path.join(work, 'dirty.txt'), 'uncommitted\n', 'utf8');
    const dirty = getGitContext(work);
    assert.ok(dirty);
    assert.equal(dirty.branch, clean.branch);
    assert.equal(dirty.dirtyFiles, 1);

    assert.equal(runGit(['add', 'dirty.txt'], { cwd: work }).status, 0);
    const staged = getGitContext(work);
    assert.ok(staged);
    assert.equal(staged.dirtyFiles, 1);
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('git timeout does not block archiving', async () => {
  const { base, work } = await setup();
  try {
    assert.equal(runGit(['init', '-q'], { cwd: work }).status, 0);
    assert.equal(
      runGit(['-c', 'user.name=Test', '-c', 'user.email=test@test', 'commit', '-q', '--allow-empty', '-m', 'initial'], { cwd: work }).status,
      0,
    );

    const hook = runCli(
      ['hook', 'gemini', 'response'],
      {
        cwd: work,
        env: { AGTIVE_HOME: path.join(base, 'home') },
        input: JSON.stringify({
          session_id: 'git-timeout-1',
          cwd: work,
          prompt: 'timeout prompt',
          prompt_response: '# Report',
        }),
      },
    );
    assert.equal(hook.status, 0);
    assert.equal(hook.stdout, '{}\n');

    const records = await readRecords(path.join(base, 'home'));
    assert.equal(records.length, 1);
    assert.ok(records[0].git);
    assert.equal(records[0].git.branch, records[0].gitBranch);
    assert.equal(typeof records[0].git.dirtyFiles, 'number');
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('git metadata is omitted when not a repository', async () => {
  const { base, work } = await setup();
  try {
    const hook = runCli(
      ['hook', 'gemini', 'response'],
      {
        cwd: work,
        env: { AGTIVE_HOME: path.join(base, 'home') },
        input: JSON.stringify({
          session_id: 'no-git-1',
          cwd: work,
          prompt: 'plain prompt',
          prompt_response: '# Plain Report',
        }),
      },
    );
    assert.equal(hook.status, 0);
    assert.equal(hook.stdout, '{}\n');

    const records = await readRecords(path.join(base, 'home'));
    assert.equal(records.length, 1);
    assert.equal(records[0].gitBranch, null);
    assert.equal(records[0].git, undefined);
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});
