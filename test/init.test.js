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

function expectedHookCommand(agent, stage) {
  return `${shellQuote(process.execPath)} ${shellQuote(BIN)} hook ${agent} ${stage}`;
}

function containsAgtiveHook(text) {
  return /\bagtive(?:\.js)?\b["']?\s+hook\s+/.test(text);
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

function countOccurrences(text, needle) {
  let count = 0;
  let index = 0;
  while (true) {
    const found = text.indexOf(needle, index);
    if (found === -1) break;
    count += 1;
    index = found + needle.length;
  }
  return count;
}

async function setupProject() {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'agtive-init-'));
  const project = path.join(base, 'project');
  await fs.mkdir(project, { recursive: true });
  return { base, project };
}

test('init defaults to all three agents and is idempotent', async () => {
  const { base, project } = await setupProject();
  try {
    const first = runCli(['init'], { cwd: project });
    assert.equal(first.status, 0, first.stderr);

    const geminiPath = path.join(project, '.gemini', 'settings.json');
    const codexPath = path.join(project, '.codex', 'hooks.json');
    const claudePath = path.join(project, '.claude', 'settings.json');
    assert.ok(first.stdout.includes(geminiPath));
    assert.ok(first.stdout.includes(codexPath));
    assert.ok(first.stdout.includes(claudePath));
    assert.match(first.stdout, /trust/i);
    assert.match(first.stdout, /\/hooks/);

    const gemini = await readJson(geminiPath);
    assert.equal(
      gemini.hooks.BeforeAgent[0].hooks[0].command,
      expectedHookCommand('gemini', 'prompt'),
    );
    assert.equal(
      gemini.hooks.AfterAgent[0].hooks[0].command,
      expectedHookCommand('gemini', 'response'),
    );
    assert.equal(gemini.hooks.BeforeAgent[0].hooks[0].type, 'command');
    assert.ok(
      gemini.hooks.BeforeAgent[0].hooks[0].command.includes(process.execPath),
    );
    assert.ok(gemini.hooks.BeforeAgent[0].hooks[0].command.includes(BIN));

    const codex = await readJson(codexPath);
    assert.equal(codex.UserPromptSubmit, undefined);
    assert.equal(codex.Stop, undefined);
    assert.equal(
      codex.hooks.UserPromptSubmit[0].hooks[0].command,
      expectedHookCommand('codex', 'prompt'),
    );
    assert.equal(
      codex.hooks.Stop[0].hooks[0].command,
      expectedHookCommand('codex', 'response'),
    );

    const claude = await readJson(claudePath);
    assert.equal(
      claude.hooks.UserPromptSubmit[0].hooks[0].command,
      expectedHookCommand('claude', 'prompt'),
    );
    assert.equal(
      claude.hooks.Stop[0].hooks[0].command,
      expectedHookCommand('claude', 'response'),
    );

    const beforeRaw = await Promise.all([
      fs.readFile(geminiPath, 'utf8'),
      fs.readFile(codexPath, 'utf8'),
      fs.readFile(claudePath, 'utf8'),
    ]);

    const second = runCli(['init'], { cwd: project });
    assert.equal(second.status, 0, second.stderr);
    assert.match(second.stdout, /Unchanged:/);

    const afterRaw = await Promise.all([
      fs.readFile(geminiPath, 'utf8'),
      fs.readFile(codexPath, 'utf8'),
      fs.readFile(claudePath, 'utf8'),
    ]);
    assert.equal(afterRaw[0], beforeRaw[0]);
    assert.equal(afterRaw[1], beforeRaw[1]);
    assert.equal(afterRaw[2], beforeRaw[2]);

    const geminiAgain = await readJson(geminiPath);
    assert.equal(geminiAgain.hooks.BeforeAgent.length, 1);
    assert.equal(geminiAgain.hooks.AfterAgent.length, 1);
    const codexAgain = await readJson(codexPath);
    assert.equal(codexAgain.UserPromptSubmit, undefined);
    assert.equal(codexAgain.Stop, undefined);
    assert.equal(codexAgain.hooks.UserPromptSubmit.length, 1);
    assert.equal(codexAgain.hooks.Stop.length, 1);
    const claudeAgain = await readJson(claudePath);
    assert.equal(claudeAgain.hooks.UserPromptSubmit.length, 1);
    assert.equal(claudeAgain.hooks.Stop.length, 1);
    assert.equal(
      countOccurrences(afterRaw[2], expectedHookCommand('claude', 'prompt')),
      1,
    );
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('init merges into existing configs and --remove removes only agtive hooks', async () => {
  const { base, project } = await setupProject();
  try {
    const geminiPath = path.join(project, '.gemini', 'settings.json');
    const codexPath = path.join(project, '.codex', 'hooks.json');
    const claudePath = path.join(project, '.claude', 'settings.json');
    await fs.mkdir(path.dirname(geminiPath), { recursive: true });
    await fs.mkdir(path.dirname(codexPath), { recursive: true });
    await fs.mkdir(path.dirname(claudePath), { recursive: true });

    await fs.writeFile(
      geminiPath,
      JSON.stringify(
        {
          theme: 'dark',
          hooks: {
            BeforeAgent: [
              { hooks: [{ type: 'command', command: 'echo existing-before' }] },
            ],
            PreToolUse: [
              {
                matcher: 'run_shell_command',
                hooks: [{ type: 'command', command: 'echo pretool' }],
              },
            ],
          },
        },
        null,
        2,
      ),
      'utf8',
    );
    await fs.writeFile(
      codexPath,
      JSON.stringify(
        {
          custom: true,
          hooks: {
            UserPromptSubmit: [
              {
                hooks: [
                  { type: 'command', command: 'echo codex-existing-prompt' },
                ],
              },
            ],
          },
        },
        null,
        2,
      ),
      'utf8',
    );
    await fs.writeFile(
      claudePath,
      JSON.stringify(
        {
          permissions: { allow: ['Bash(git:*)'] },
          hooks: {
            Stop: [
              { hooks: [{ type: 'command', command: 'echo claude-existing' }] },
            ],
          },
        },
        null,
        2,
      ),
      'utf8',
    );

    const initResult = runCli(['init', '--agent', 'all'], { cwd: project });
    assert.equal(initResult.status, 0, initResult.stderr);

    const gemini = await readJson(geminiPath);
    assert.equal(gemini.theme, 'dark');
    assert.equal(gemini.hooks.BeforeAgent.length, 2);
    assert.equal(
      gemini.hooks.BeforeAgent[0].hooks[0].command,
      'echo existing-before',
    );
    assert.equal(
      gemini.hooks.BeforeAgent[1].hooks[0].command,
      expectedHookCommand('gemini', 'prompt'),
    );
    assert.equal(
      gemini.hooks.AfterAgent[0].hooks[0].command,
      expectedHookCommand('gemini', 'response'),
    );
    assert.equal(
      gemini.hooks.PreToolUse[0].hooks[0].command,
      'echo pretool',
    );

    const codex = await readJson(codexPath);
    assert.equal(codex.custom, true);
    assert.equal(codex.UserPromptSubmit, undefined);
    assert.equal(codex.Stop, undefined);
    assert.equal(codex.hooks.UserPromptSubmit.length, 2);
    assert.equal(
      codex.hooks.UserPromptSubmit[0].hooks[0].command,
      'echo codex-existing-prompt',
    );
    assert.equal(
      codex.hooks.UserPromptSubmit[1].hooks[0].command,
      expectedHookCommand('codex', 'prompt'),
    );
    assert.equal(
      codex.hooks.Stop[0].hooks[0].command,
      expectedHookCommand('codex', 'response'),
    );

    const claude = await readJson(claudePath);
    assert.deepEqual(claude.permissions, { allow: ['Bash(git:*)'] });
    assert.equal(claude.hooks.Stop.length, 2);
    assert.equal(
      claude.hooks.Stop[0].hooks[0].command,
      'echo claude-existing',
    );
    assert.equal(
      claude.hooks.Stop[1].hooks[0].command,
      expectedHookCommand('claude', 'response'),
    );
    assert.equal(
      claude.hooks.UserPromptSubmit[0].hooks[0].command,
      expectedHookCommand('claude', 'prompt'),
    );

    const repeat = runCli(['init', '--all'], { cwd: project });
    assert.equal(repeat.status, 0, repeat.stderr);
    const geminiRepeat = await readJson(geminiPath);
    assert.equal(geminiRepeat.hooks.BeforeAgent.length, 2);
    const codexRepeat = await readJson(codexPath);
    assert.equal(codexRepeat.UserPromptSubmit, undefined);
    assert.equal(codexRepeat.hooks.UserPromptSubmit.length, 2);
    const claudeRepeat = await readJson(claudePath);
    assert.equal(claudeRepeat.hooks.Stop.length, 2);

    const removeResult = runCli(['init', '--remove'], {
      cwd: project,
    });
    assert.equal(removeResult.status, 0, removeResult.stderr);
    assert.match(removeResult.stdout, /Removed agtive hooks from/);

    const geminiAfter = await readJson(geminiPath);
    assert.equal(geminiAfter.theme, 'dark');
    assert.equal(geminiAfter.hooks.BeforeAgent.length, 1);
    assert.equal(
      geminiAfter.hooks.BeforeAgent[0].hooks[0].command,
      'echo existing-before',
    );
    assert.equal(geminiAfter.hooks.AfterAgent, undefined);
    assert.equal(
      geminiAfter.hooks.PreToolUse[0].hooks[0].command,
      'echo pretool',
    );

    const codexAfter = await readJson(codexPath);
    assert.equal(codexAfter.custom, true);
    assert.equal(codexAfter.UserPromptSubmit, undefined);
    assert.equal(codexAfter.Stop, undefined);
    assert.equal(codexAfter.hooks.UserPromptSubmit.length, 1);
    assert.equal(
      codexAfter.hooks.UserPromptSubmit[0].hooks[0].command,
      'echo codex-existing-prompt',
    );
    assert.equal(codexAfter.hooks.Stop, undefined);

    const claudeAfter = await readJson(claudePath);
    assert.deepEqual(claudeAfter.permissions, { allow: ['Bash(git:*)'] });
    assert.equal(claudeAfter.hooks.Stop.length, 1);
    assert.equal(
      claudeAfter.hooks.Stop[0].hooks[0].command,
      'echo claude-existing',
    );
    assert.equal(claudeAfter.hooks.UserPromptSubmit, undefined);

    for (const filePath of [geminiPath, codexPath, claudePath]) {
      const raw = await fs.readFile(filePath, 'utf8');
      assert.ok(!containsAgtiveHook(raw));
    }
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('init defaults to all agents, supports --global, targeted --remove, and missing files', async () => {
  const { base, project } = await setupProject();
  const home = path.join(base, 'home');
  const emptyBin = path.join(base, 'bin');
  await fs.mkdir(home, { recursive: true });
  await fs.mkdir(emptyBin, { recursive: true });
  try {
    const globalResult = runCli(['init', '--agent', 'gemini', '--global'], {
      cwd: project,
      env: { HOME: home },
    });
    assert.equal(globalResult.status, 0, globalResult.stderr);
    const globalGemini = path.join(home, '.gemini', 'settings.json');
    const globalConfig = await readJson(globalGemini);
    assert.equal(
      globalConfig.hooks.BeforeAgent[0].hooks[0].command,
      expectedHookCommand('gemini', 'prompt'),
    );
    await assert.rejects(
      fs.access(path.join(project, '.gemini', 'settings.json')),
    );

    const defaultInit = runCli(['init'], {
      cwd: project,
      env: { HOME: path.join(base, 'empty-home'), PATH: emptyBin },
    });
    assert.equal(defaultInit.status, 0, defaultInit.stderr);
    const projectGemini = path.join(project, '.gemini', 'settings.json');
    const projectCodex = path.join(project, '.codex', 'hooks.json');
    const projectClaude = path.join(project, '.claude', 'settings.json');
    await fs.access(projectGemini);
    await fs.access(projectCodex);
    await fs.access(projectClaude);

    const geminiConfig = await readJson(projectGemini);
    const codexConfig = await readJson(projectCodex);
    const claudeConfig = await readJson(projectClaude);
    assert.equal(
      geminiConfig.hooks.BeforeAgent[0].hooks[0].command,
      expectedHookCommand('gemini', 'prompt'),
    );
    assert.equal(codexConfig.UserPromptSubmit, undefined);
    assert.equal(codexConfig.Stop, undefined);
    assert.equal(
      codexConfig.hooks.UserPromptSubmit[0].hooks[0].command,
      expectedHookCommand('codex', 'prompt'),
    );
    assert.equal(
      claudeConfig.hooks.Stop[0].hooks[0].command,
      expectedHookCommand('claude', 'response'),
    );

    const removeCodex = runCli(['init', '--remove', '--agent', 'codex'], {
      cwd: project,
      env: { HOME: path.join(base, 'empty-home'), PATH: emptyBin },
    });
    assert.equal(removeCodex.status, 0, removeCodex.stderr);
    const codexAfter = await readJson(projectCodex);
    assert.equal(codexAfter.UserPromptSubmit, undefined);
    assert.equal(codexAfter.Stop, undefined);
    const geminiAfter = await readJson(projectGemini);
    const claudeAfter = await readJson(projectClaude);
    assert.equal(
      geminiAfter.hooks.BeforeAgent[0].hooks[0].command,
      expectedHookCommand('gemini', 'prompt'),
    );
    assert.equal(
      claudeAfter.hooks.Stop[0].hooks[0].command,
      expectedHookCommand('claude', 'response'),
    );

    const removeMissing = runCli(
      ['init', '--agent', 'codex', '--global', '--remove'],
      { cwd: project, env: { HOME: home } },
    );
    assert.equal(removeMissing.status, 0, removeMissing.stderr);
    assert.match(removeMissing.stdout, /Not found:/);
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('init writes Codex events under hooks and preserves existing entries', async () => {
  const { base, project } = await setupProject();
  try {
    const codexPath = path.join(project, '.codex', 'hooks.json');
    await fs.mkdir(path.dirname(codexPath), { recursive: true });
    await fs.writeFile(
      codexPath,
      JSON.stringify(
        {
          description: 'legacy codex config',
          hooks: {
            UserPromptSubmit: [
              {
                hooks: [
                  { type: 'command', command: 'echo legacy-codex-prompt' },
                ],
              },
            ],
            Stop: [
              {
                hooks: [
                  { type: 'command', command: 'agtive hook codex response' },
                ],
              },
            ],
            PreToolUse: [
              {
                matcher: 'Bash',
                hooks: [{ type: 'command', command: 'echo legacy-pretool' }],
              },
            ],
          },
        },
        null,
        2,
      ),
      'utf8',
    );

    const initResult = runCli(['init', '--agent', 'codex'], { cwd: project });
    assert.equal(initResult.status, 0, initResult.stderr);

    const config = await readJson(codexPath);
    assert.equal(config.description, 'legacy codex config');
    assert.equal(config.UserPromptSubmit, undefined);
    assert.equal(config.Stop, undefined);
    assert.equal(
      config.hooks.UserPromptSubmit[0].hooks[0].command,
      'echo legacy-codex-prompt',
    );
    assert.equal(
      config.hooks.UserPromptSubmit[1].hooks[0].command,
      expectedHookCommand('codex', 'prompt'),
    );
    assert.equal(
      config.hooks.Stop[0].hooks[0].command,
      'agtive hook codex response',
    );
    assert.equal(
      config.hooks.PreToolUse[0].hooks[0].command,
      'echo legacy-pretool',
    );

    const repeat = runCli(['init', '--agent', 'codex'], { cwd: project });
    assert.equal(repeat.status, 0, repeat.stderr);
    const repeated = await readJson(codexPath);
    assert.equal(repeated.hooks.UserPromptSubmit.length, 2);
    assert.equal(repeated.hooks.Stop.length, 1);

    const removeResult = runCli(['init', '--remove', '--agent', 'codex'], {
      cwd: project,
    });
    assert.equal(removeResult.status, 0, removeResult.stderr);

    const removed = await readJson(codexPath);
    assert.equal(removed.description, 'legacy codex config');
    assert.equal(removed.UserPromptSubmit, undefined);
    assert.equal(removed.Stop, undefined);
    assert.equal(
      removed.hooks.UserPromptSubmit[0].hooks[0].command,
      'echo legacy-codex-prompt',
    );
    assert.equal(removed.hooks.Stop, undefined);
    assert.equal(
      removed.hooks.PreToolUse[0].hooks[0].command,
      'echo legacy-pretool',
    );
    assert.ok(
      !containsAgtiveHook(await fs.readFile(codexPath, 'utf8')),
    );
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('init migrates legacy root-level Codex events into hooks', async () => {
  const { base, project } = await setupProject();
  try {
    const codexPath = path.join(project, '.codex', 'hooks.json');
    await fs.mkdir(path.dirname(codexPath), { recursive: true });
    await fs.writeFile(
      codexPath,
      JSON.stringify(
        {
          description: 'previous build config',
          hooks: {
            UserPromptSubmit: [
              {
                hooks: [{ type: 'command', command: 'echo existing-prompt' }],
              },
            ],
            Stop: [
              {
                hooks: [{ type: 'command', command: 'echo existing-stop' }],
              },
            ],
            PreToolUse: [
              {
                matcher: 'Bash',
                hooks: [{ type: 'command', command: 'echo existing-pretool' }],
              },
            ],
          },
          UserPromptSubmit: [
            {
              hooks: [
                { type: 'command', command: 'agtive hook codex prompt' },
              ],
            },
          ],
          Stop: [
            {
              hooks: [
                { type: 'command', command: 'agtive hook codex response' },
              ],
            },
          ],
        },
        null,
        2,
      ),
      'utf8',
    );

    const initResult = runCli(['init', '--agent', 'codex'], { cwd: project });
    assert.equal(initResult.status, 0, initResult.stderr);

    const config = await readJson(codexPath);
    assert.equal(config.description, 'previous build config');
    assert.equal(config.UserPromptSubmit, undefined);
    assert.equal(config.Stop, undefined);
    assert.equal(config.hooks.UserPromptSubmit.length, 2);
    assert.equal(
      config.hooks.UserPromptSubmit[0].hooks[0].command,
      'echo existing-prompt',
    );
    assert.equal(
      config.hooks.UserPromptSubmit[1].hooks[0].command,
      'agtive hook codex prompt',
    );
    assert.equal(config.hooks.Stop.length, 2);
    assert.equal(
      config.hooks.Stop[0].hooks[0].command,
      'echo existing-stop',
    );
    assert.equal(
      config.hooks.Stop[1].hooks[0].command,
      'agtive hook codex response',
    );
    assert.equal(
      config.hooks.PreToolUse[0].hooks[0].command,
      'echo existing-pretool',
    );

    const repeat = runCli(['init', '--agent', 'codex'], { cwd: project });
    assert.equal(repeat.status, 0, repeat.stderr);
    const repeated = await readJson(codexPath);
    assert.equal(repeated.hooks.UserPromptSubmit.length, 2);
    assert.equal(repeated.hooks.Stop.length, 2);

    const removeResult = runCli(['init', '--remove', '--agent', 'codex'], {
      cwd: project,
    });
    assert.equal(removeResult.status, 0, removeResult.stderr);
    const removed = await readJson(codexPath);
    assert.equal(removed.description, 'previous build config');
    assert.equal(removed.UserPromptSubmit, undefined);
    assert.equal(removed.Stop, undefined);
    assert.equal(removed.hooks.UserPromptSubmit.length, 1);
    assert.equal(
      removed.hooks.UserPromptSubmit[0].hooks[0].command,
      'echo existing-prompt',
    );
    assert.equal(removed.hooks.Stop.length, 1);
    assert.equal(
      removed.hooks.Stop[0].hooks[0].command,
      'echo existing-stop',
    );
    assert.ok(
      !containsAgtiveHook(await fs.readFile(codexPath, 'utf8')),
    );
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});
