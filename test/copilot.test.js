import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const BIN = fileURLToPath(new URL('../bin/agtive.js', import.meta.url));

function shellQuote(value) {
  const text = String(value);
  if (/^[A-Za-z0-9_\/.:=+@%-]+$/.test(text)) return text;
  return `'${text.replace(/'/g, `'\\''`)}'`;
}

function expectedHookCommand(stage) {
  return `${shellQuote(process.execPath)} ${shellQuote(BIN)} hook copilot ${stage}`;
}

function runCli(args, { cwd, env = {}, input = '' } = {}) {
  return spawnSync(process.execPath, [BIN, ...args], {
    cwd,
    env: { ...process.env, ...env },
    encoding: 'utf8',
    input,
  });
}

async function readJson(filePath) {
  return JSON.parse(await fs.readFile(filePath, 'utf8'));
}

async function setup() {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'agtive-copilot-'));
  const project = path.join(base, 'project');
  const home = path.join(base, 'home');
  await fs.mkdir(project, { recursive: true });
  await fs.mkdir(home, { recursive: true });
  return { base, project, home };
}

test('copilot is opt-in: default init and --all do not create copilot config', async () => {
  const { base, project, home } = await setup();
  try {
    const initResult = runCli(['init'], { cwd: project });
    assert.equal(initResult.status, 0, initResult.stderr);
    await assert.rejects(
      fs.access(path.join(project, '.github', 'copilot', 'settings.json')),
    );

    const allResult = runCli(['init', '--all'], { cwd: project });
    assert.equal(allResult.status, 0, allResult.stderr);
    await assert.rejects(
      fs.access(path.join(project, '.github', 'copilot', 'settings.json')),
    );

    const globalResult = runCli(['init', '--global'], {
      cwd: project,
      env: { HOME: home },
    });
    assert.equal(globalResult.status, 0, globalResult.stderr);
    await assert.rejects(
      fs.access(path.join(home, '.copilot', 'settings.json')),
    );
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('init --agent copilot creates project and global copilot hook config', async () => {
  const { base, project, home } = await setup();
  try {
    const projectResult = runCli(['init', '--agent', 'copilot'], {
      cwd: project,
    });
    assert.equal(projectResult.status, 0, projectResult.stderr);
    assert.match(projectResult.stdout, /Updated/);

    const projectPath = path.join(
      project,
      '.github',
      'copilot',
      'settings.json',
    );
    const projectConfig = await readJson(projectPath);
    assert.equal(projectConfig.version, 1);
    assert.equal(
      projectConfig.hooks.userPromptSubmitted[0].command,
      expectedHookCommand('prompt'),
    );
    assert.equal(
      projectConfig.hooks.agentStop[0].command,
      expectedHookCommand('response'),
    );

    const globalResult = runCli(['init', '--agent', 'copilot', '--global'], {
      cwd: project,
      env: { HOME: home },
    });
    assert.equal(globalResult.status, 0, globalResult.stderr);
    assert.match(globalResult.stdout, /Updated/);

    const globalPath = path.join(home, '.copilot', 'settings.json');
    const globalConfig = await readJson(globalPath);
    assert.equal(globalConfig.version, 1);
    assert.equal(
      globalConfig.hooks.userPromptSubmitted[0].command,
      expectedHookCommand('prompt'),
    );
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('copilot init is idempotent and does not duplicate hooks', async () => {
  const { base, project } = await setup();
  try {
    const first = runCli(['init', '--agent', 'copilot'], { cwd: project });
    assert.equal(first.status, 0, first.stderr);

    const projectPath = path.join(
      project,
      '.github',
      'copilot',
      'settings.json',
    );
    const firstRaw = await fs.readFile(projectPath, 'utf8');

    const second = runCli(['init', '--agent', 'copilot'], { cwd: project });
    assert.equal(second.status, 0, second.stderr);
    assert.match(second.stdout, /Unchanged/);

    const secondRaw = await fs.readFile(projectPath, 'utf8');
    assert.equal(secondRaw, firstRaw);

    const config = await readJson(projectPath);
    assert.equal(config.hooks.userPromptSubmitted.length, 1);
    assert.equal(config.hooks.agentStop.length, 1);
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('copilot --remove removes agtive hooks and preserves others', async () => {
  const { base, project } = await setup();
  try {
    const projectPath = path.join(
      project,
      '.github',
      'copilot',
      'settings.json',
    );
    await fs.mkdir(path.dirname(projectPath), { recursive: true });
    await fs.writeFile(
      projectPath,
      JSON.stringify(
        {
          version: 1,
          other: 'value',
          hooks: {
            userPromptSubmitted: [
              { type: 'command', command: 'echo existing-prompt' },
            ],
            agentStop: [
              { type: 'command', command: 'echo existing-stop' },
              { type: 'command', command: expectedHookCommand('response') },
            ],
          },
        },
        null,
        2,
      ),
      'utf8',
    );

    const removeResult = runCli(['init', '--agent', 'copilot', '--remove'], {
      cwd: project,
    });
    assert.equal(removeResult.status, 0, removeResult.stderr);
    assert.match(removeResult.stdout, /Removed agtive hooks from/);

    const config = await readJson(projectPath);
    assert.equal(config.other, 'value');
    assert.equal(config.hooks.userPromptSubmitted.length, 1);
    assert.equal(
      config.hooks.userPromptSubmitted[0].command,
      'echo existing-prompt',
    );
    assert.equal(config.hooks.agentStop.length, 1);
    assert.equal(config.hooks.agentStop[0].command, 'echo existing-stop');
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('copilot --remove reports Not found when config is missing', async () => {
  const { base, project } = await setup();
  try {
    const result = runCli(['init', '--agent', 'copilot', '--remove'], {
      cwd: project,
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Not found:/);
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('agtive hook copilot prompt and response are accepted', async () => {
  const { base, home, work } = await (async () => {
    const b = await fs.mkdtemp(path.join(os.tmpdir(), 'agtive-copilot-'));
    const h = path.join(b, 'home');
    const w = path.join(b, 'work');
    await fs.mkdir(w, { recursive: true });
    await fs.mkdir(h, { recursive: true });
    return { base: b, home: h, work: w };
  })();
  try {
    const prompt = runHookLike(
      'copilot',
      'prompt',
      { session_id: 'cp-1', cwd: work, prompt: 'copilot prompt' },
      { cwd: work, home },
    );
    assert.equal(prompt.status, 0);
    assert.equal(prompt.stdout, '{}\n');

    const response = runHookLike(
      'copilot',
      'response',
      { session_id: 'cp-1', cwd: work },
      { cwd: work, home },
    );
    assert.equal(response.status, 0);
    assert.equal(response.stdout, '{}\n');
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('copilot agentStop camelCase payload captures a non-empty report from transcript', async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'agtive-copilot-stop-'));
  const home = path.join(base, 'home');
  const work = path.join(base, 'work');
  const transcriptDir = path.join(base, 'transcripts');
  await fs.mkdir(work, { recursive: true });
  await fs.mkdir(home, { recursive: true });
  await fs.mkdir(transcriptDir, { recursive: true });
  try {
    const transcriptPath = path.join(transcriptDir, 'cp-session.jsonl');
    await fs.writeFile(
      transcriptPath,
      [
        JSON.stringify({
          type: 'user',
          message: { role: 'user', content: 'copilot turn prompt' },
        }),
        JSON.stringify({
          type: 'assistant',
          message: {
            role: 'assistant',
            content: [{ type: 'text', text: 'copilot turn report' }],
          },
        }),
      ].join('\n'),
      'utf8',
    );

    // Copilot prompt event creates the pending record.
    const prompt = runHookLike(
      'copilot',
      'prompt',
      {
        sessionId: 'cp-stop-1',
        timestamp: Date.now(),
        cwd: work,
        prompt: 'copilot turn prompt',
      },
      { cwd: work, home },
    );
    assert.equal(prompt.status, 0);
    assert.equal(prompt.stdout, '{}\n');

    // Copilot agentStop (camelCase) payload: no response text, only transcriptPath.
    const stopPayload = {
      sessionId: 'cp-stop-1',
      timestamp: Date.now(),
      cwd: work,
      transcriptPath,
      stopReason: 'end_turn',
      stop_hook_active: false,
    };
    const stop = runHookLike('copilot', 'response', stopPayload, {
      cwd: work,
      home,
    });
    assert.equal(stop.status, 0);
    assert.equal(stop.stdout, '{}\n');

    const records = await readRecordsFromHome(home);
    assert.equal(records.length, 1);
    assert.equal(records[0].agent, 'copilot');
    assert.equal(records[0].prompt, 'copilot turn prompt');
    assert.equal(
      await fs.readFile(path.join(home, records[0].reportFile), 'utf8'),
      'copilot turn report',
    );
    await assert.rejects(fs.access(path.join(home, 'hook-errors.log')));
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

async function readRecordsFromHome(home) {
  const raw = await fs.readFile(path.join(home, 'index.jsonl'), 'utf8');
  return raw
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

function runHookLike(agent, stage, payload, { cwd, home } = {}) {
  return runCli(['hook', agent, stage], {
    cwd,
    env: { AGTIVE_HOME: home },
    input: typeof payload === 'string' ? payload : JSON.stringify(payload),
  });
}
