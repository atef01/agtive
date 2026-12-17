import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  loadConfig,
  saveConfig,
  getConfigPath,
  isIgnoredDirectory,
} from '../src/config.js';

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
  try {
    const raw = await fs.readFile(path.join(home, 'index.jsonl'), 'utf8');
    return raw
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  } catch (error) {
    if (error && error.code === 'ENOENT') return [];
    throw error;
  }
}

async function setup() {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'agtive-config-'));
  const home = path.join(base, 'home');
  const work = path.join(base, 'work');
  const ignored = path.join(base, 'ignored');
  await fs.mkdir(work, { recursive: true });
  await fs.mkdir(ignored, { recursive: true });
  await fs.mkdir(home, { recursive: true });
  return { base, home, work, ignored };
}

test('config loads defaults when config.json is missing', async () => {
  const { home } = await setup();
  try {
    const config = await loadConfig(home);
    assert.deepEqual(config, {
      defaultAgent: null,
      ignoreDirs: [],
      captureGit: true,
      defaultExportFormat: 'md',
    });
  } finally {
    await fs.rm(path.dirname(home), { recursive: true, force: true });
  }
});

test('config merges values from config.json', async () => {
  const { home } = await setup();
  try {
    await fs.writeFile(
      path.join(home, 'config.json'),
      JSON.stringify({
        defaultAgent: 'claude',
        ignoreDirs: ['/tmp/ignore-me'],
        captureGit: false,
        defaultExportFormat: 'json',
      }),
      'utf8',
    );
    const config = await loadConfig(home);
    assert.deepEqual(config, {
      defaultAgent: 'claude',
      ignoreDirs: ['/tmp/ignore-me'],
      captureGit: false,
      defaultExportFormat: 'json',
    });
  } finally {
    await fs.rm(path.dirname(home), { recursive: true, force: true });
  }
});

test('config falls back to defaults when config.json is malformed', async () => {
  const { home } = await setup();
  try {
    await fs.mkdir(home, { recursive: true });
    await fs.writeFile(path.join(home, 'config.json'), '{not valid json', 'utf8');
    const config = await loadConfig(home);
    assert.deepEqual(config, {
      defaultAgent: null,
      ignoreDirs: [],
      captureGit: true,
      defaultExportFormat: 'md',
    });
    await assert.rejects(fs.access(path.join(home, 'hook-errors.log')));
  } finally {
    await fs.rm(path.dirname(home), { recursive: true, force: true });
  }
});

test('config coerces invalid types to defaults', async () => {
  const { home } = await setup();
  try {
    await fs.mkdir(home, { recursive: true });
    await fs.writeFile(
      path.join(home, 'config.json'),
      JSON.stringify({
        defaultAgent: 42,
        ignoreDirs: 'not-an-array',
        captureGit: 'no',
        defaultExportFormat: 'yaml',
        extra: 'ignored',
      }),
      'utf8',
    );
    const config = await loadConfig(home);
    assert.equal(config.defaultAgent, null);
    assert.deepEqual(config.ignoreDirs, []);
    assert.equal(config.captureGit, true);
    assert.equal(config.defaultExportFormat, 'md');
  } finally {
    await fs.rm(path.dirname(home), { recursive: true, force: true });
  }
});

test('saveConfig writes config.json atomically without temp leftovers', async () => {
  const { home } = await setup();
  try {
    const filePath = await saveConfig(
      { defaultAgent: 'kilo', ignoreDirs: [], captureGit: true, defaultExportFormat: 'md' },
      home,
    );
    assert.equal(filePath, path.join(home, 'config.json'));
    const contents = await fs.readdir(home);
    assert.deepEqual(contents, ['config.json']);
    const config = await loadConfig(home);
    assert.equal(config.defaultAgent, 'kilo');
  } finally {
    await fs.rm(path.dirname(home), { recursive: true, force: true });
  }
});

test('config CLI prints resolved effective config', async () => {
  const { home } = await setup();
  try {
    const result = runCli(['config'], { env: { AGTIVE_HOME: home } });
    assert.equal(result.status, 0, result.stderr);
    const config = JSON.parse(result.stdout);
    assert.deepEqual(config, {
      defaultAgent: null,
      ignoreDirs: [],
      captureGit: true,
      defaultExportFormat: 'md',
    });
  } finally {
    await fs.rm(path.dirname(home), { recursive: true, force: true });
  }
});

test('config --init creates default config.json and reports unchanged afterwards', async () => {
  const { home } = await setup();
  try {
    const first = runCli(['config', '--init'], { env: { AGTIVE_HOME: home } });
    assert.equal(first.status, 0, first.stderr);
    assert.match(first.stdout, /Created:/);
    assert.ok(first.stdout.includes(getConfigPath(home)));
    const created = JSON.parse(await fs.readFile(path.join(home, 'config.json'), 'utf8'));
    assert.deepEqual(created, {
      defaultAgent: null,
      ignoreDirs: [],
      captureGit: true,
      defaultExportFormat: 'md',
    });

    const second = runCli(['config', '--init'], { env: { AGTIVE_HOME: home } });
    assert.equal(second.status, 0, second.stderr);
    assert.match(second.stdout, /Unchanged:/);
  } finally {
    await fs.rm(path.dirname(home), { recursive: true, force: true });
  }
});

test('isIgnoredDirectory matches exact and nested directories', () => {
  const base = '/home/user/project';
  assert.equal(isIgnoredDirectory(base, ['/home/user/project']), true);
  assert.equal(
    isIgnoredDirectory('/home/user/project/node_modules/dep', [
      '/home/user/project/node_modules',
    ]),
    true,
  );
  assert.equal(isIgnoredDirectory('/home/user/project-src', ['/home/user/project']), false);
  assert.equal(isIgnoredDirectory('/home/other/project', ['/home/user/project']), false);
  assert.equal(isIgnoredDirectory('', []), false);
  assert.equal(isIgnoredDirectory(base, []), false);
});

test('hook skips archiving silently when cwd is inside an ignored dir', async () => {
  const { base, home, work, ignored } = await setup();
  try {
    await fs.writeFile(
      path.join(home, 'config.json'),
      JSON.stringify({ ignoreDirs: [ignored] }),
      'utf8',
    );

    const ignoredResult = runHook(
      'gemini',
      'response',
      { session_id: 'ignored-1', cwd: ignored, prompt: 'ignored prompt' },
      { cwd: ignored, home },
    );
    assert.equal(ignoredResult.status, 0);
    assert.equal(ignoredResult.stdout, '{}\n');
    assert.equal((await readRecords(home)).length, 0);

    const keptResult = runHook(
      'gemini',
      'response',
      { session_id: 'kept-1', cwd: work, prompt: 'kept prompt', prompt_response: 'kept report' },
      { cwd: work, home },
    );
    assert.equal(keptResult.status, 0);
    assert.equal(keptResult.stdout, '{}\n');
    const records = await readRecords(home);
    assert.equal(records.length, 1);
    assert.equal(records[0].prompt, 'kept prompt');
    await assert.rejects(fs.access(path.join(home, 'hook-errors.log')));
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('run uses config.defaultAgent when --agent is omitted', async () => {
  const { base, home, work } = await setup();
  try {
    const script = path.join(base, 'mock-agent.mjs');
    await fs.writeFile(
      script,
      '#!/usr/bin/env node\nprocess.stdout.write("AGENT:" + process.argv.slice(2).join("|") + "\\n");\n',
      'utf8',
    );
    await fs.chmod(script, 0o755);

    await fs.writeFile(
      path.join(home, 'config.json'),
      JSON.stringify({ defaultAgent: script }),
      'utf8',
    );

    const result = runCli(['run', 'configured agent prompt'], {
      cwd: work,
      env: { AGTIVE_HOME: home },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /AGENT:configured agent prompt/);

    const records = await readRecords(home);
    assert.equal(records.length, 1);
    assert.equal(records[0].agent, script);
    assert.equal(records[0].prompt, 'configured agent prompt');
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

function runHook(agent, stage, payload, { cwd, home } = {}) {
  return runCli(['hook', agent, stage], {
    cwd,
    env: { AGTIVE_HOME: home },
    input: typeof payload === 'string' ? payload : JSON.stringify(payload),
  });
}
