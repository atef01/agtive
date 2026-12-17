import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { KILO_PLUGIN_MARKER } from '../src/kilo-plugin.js';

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
    assert.match(initResult.stdout, /Updated/);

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
      expectedHookCommand('codex', 'response'),
    );
    assert.equal(
      config.hooks.PreToolUse[0].hooks[0].command,
      'echo legacy-pretool',
    );

    const repeat = runCli(['init', '--agent', 'codex'], { cwd: project });
    assert.equal(repeat.status, 0, repeat.stderr);
    assert.match(repeat.stdout, /Unchanged:/);
    const repeated = await readJson(codexPath);
    assert.equal(repeated.hooks.UserPromptSubmit.length, 2);
    assert.equal(repeated.hooks.Stop.length, 1);
    assert.equal(
      repeated.hooks.Stop[0].hooks[0].command,
      expectedHookCommand('codex', 'response'),
    );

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
    assert.match(initResult.stdout, /Updated/);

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
      expectedHookCommand('codex', 'prompt'),
    );
    assert.equal(config.hooks.Stop.length, 2);
    assert.equal(
      config.hooks.Stop[0].hooks[0].command,
      'echo existing-stop',
    );
    assert.equal(
      config.hooks.Stop[1].hooks[0].command,
      expectedHookCommand('codex', 'response'),
    );
    assert.equal(
      config.hooks.PreToolUse[0].hooks[0].command,
      'echo existing-pretool',
    );

    const repeat = runCli(['init', '--agent', 'codex'], { cwd: project });
    assert.equal(repeat.status, 0, repeat.stderr);
    assert.match(repeat.stdout, /Unchanged:/);
    const repeated = await readJson(codexPath);
    assert.equal(repeated.hooks.UserPromptSubmit.length, 2);
    assert.equal(repeated.hooks.Stop.length, 2);
    assert.equal(
      repeated.hooks.UserPromptSubmit[1].hooks[0].command,
      expectedHookCommand('codex', 'prompt'),
    );
    assert.equal(
      repeated.hooks.Stop[1].hooks[0].command,
      expectedHookCommand('codex', 'response'),
    );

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

test('init prints Claude and Gemini trust hints only for project configs', async () => {
  const { base, project } = await setupProject();
  const home = path.join(base, 'home');
  await fs.mkdir(home, { recursive: true });
  try {
    const claudeInit = runCli(['init', '--agent', 'claude'], { cwd: project });
    assert.equal(claudeInit.status, 0, claudeInit.stderr);
    assert.match(claudeInit.stdout, /Claude Code hint:/);
    assert.match(claudeInit.stdout, /workspace trust dialog/i);
    assert.doesNotMatch(claudeInit.stdout, /Gemini CLI hint:/);

    const geminiInit = runCli(['init', '--agent', 'gemini'], { cwd: project });
    assert.equal(geminiInit.status, 0, geminiInit.stderr);
    assert.match(geminiInit.stdout, /Gemini CLI hint:/);
    assert.match(geminiInit.stdout, /folder trust prompt/i);
    assert.match(geminiInit.stdout, /\/permissions/);
    assert.doesNotMatch(geminiInit.stdout, /Claude Code hint:/);

    const globalClaude = runCli(['init', '--agent', 'claude', '--global'], {
      cwd: project,
      env: { HOME: home },
    });
    assert.equal(globalClaude.status, 0, globalClaude.stderr);
    assert.doesNotMatch(globalClaude.stdout, /Claude Code hint:/);

    const globalGemini = runCli(['init', '--agent', 'gemini', '--global'], {
      cwd: project,
      env: { HOME: home },
    });
    assert.equal(globalGemini.status, 0, globalGemini.stderr);
    assert.doesNotMatch(globalGemini.stdout, /Gemini CLI hint:/);

    const codexInit = runCli(['init', '--agent', 'codex'], { cwd: project });
    assert.equal(codexInit.status, 0, codexInit.stderr);
    assert.match(codexInit.stdout, /Codex hint:/);
    assert.match(codexInit.stdout, /\/hooks/);
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('init keeps Kilo opt-in and removes owned plugin plus empty directories', async () => {
  const { base, project } = await setupProject();
  try {
    const defaultInit = runCli(['init'], { cwd: project });
    assert.equal(defaultInit.status, 0, defaultInit.stderr);
    await assert.rejects(
      fs.access(path.join(project, '.kilo', 'plugin', 'agtive.js')),
    );

    const allInit = runCli(['init', '--agent', 'all'], { cwd: project });
    assert.equal(allInit.status, 0, allInit.stderr);
    await assert.rejects(
      fs.access(path.join(project, '.kilo', 'plugin', 'agtive.js')),
    );

    const pluginPath = path.join(project, '.kilo', 'plugin', 'agtive.js');
    const first = runCli(['init', '--agent', 'kilo'], { cwd: project });
    assert.equal(first.status, 0, first.stderr);
    assert.ok(first.stdout.includes(pluginPath));
    assert.match(first.stdout, /Kilo hint:/);
    assert.match(first.stdout, /Restart Kilo/);

    const content = await fs.readFile(pluginPath, 'utf8');
    assert.ok(content.includes(KILO_PLUGIN_MARKER));
    assert.match(content, /from "node:child_process"/);
    assert.match(content, /export default \{ id: "agtive", server \};/);

    const second = runCli(['init', '--agent', 'kilo'], { cwd: project });
    assert.equal(second.status, 0, second.stderr);
    assert.match(second.stdout, /Unchanged:/);
    assert.equal(await fs.readFile(pluginPath, 'utf8'), content);

    const remove = runCli(['init', '--agent', 'kilo', '--remove'], {
      cwd: project,
    });
    assert.equal(remove.status, 0, remove.stderr);
    assert.match(remove.stdout, /Removed agtive plugin from/);
    await assert.rejects(fs.access(pluginPath));
    await assert.rejects(fs.access(path.join(project, '.kilo', 'plugin')));
    await assert.rejects(fs.access(path.join(project, '.kilo')));

    const reinstall = runCli(['init', '--agent', 'kilo'], { cwd: project });
    assert.equal(reinstall.status, 0, reinstall.stderr);
    await fs.writeFile(path.join(project, '.kilo', 'keep.txt'), 'keep\n', 'utf8');
    const removeKeep = runCli(['init', '--agent', 'kilo', '--remove'], {
      cwd: project,
    });
    assert.equal(removeKeep.status, 0, removeKeep.stderr);
    await assert.rejects(fs.access(path.join(project, '.kilo', 'plugin')));
    await fs.access(path.join(project, '.kilo', 'keep.txt'));
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('init installs and removes the Kilo plugin globally and respects XDG_CONFIG_HOME', async () => {
  const { base, project } = await setupProject();
  const home = path.join(base, 'home');
  const xdg = path.join(base, 'xdg');
  const fallbackHome = path.join(base, 'fallback-home');
  await fs.mkdir(home, { recursive: true });
  await fs.mkdir(fallbackHome, { recursive: true });
  try {
    const globalInit = runCli(['init', '--agent', 'kilo', '--global'], {
      cwd: project,
      env: { HOME: home, XDG_CONFIG_HOME: xdg },
    });
    assert.equal(globalInit.status, 0, globalInit.stderr);
    const pluginPath = path.join(xdg, 'kilo', 'plugin', 'agtive.js');
    const content = await fs.readFile(pluginPath, 'utf8');
    assert.ok(content.includes(KILO_PLUGIN_MARKER));
    await assert.rejects(
      fs.access(path.join(project, '.kilo', 'plugin', 'agtive.js')),
    );

    const globalRemove = runCli(
      ['init', '--agent', 'kilo', '--global', '--remove'],
      {
        cwd: project,
        env: { HOME: home, XDG_CONFIG_HOME: xdg },
      },
    );
    assert.equal(globalRemove.status, 0, globalRemove.stderr);
    await assert.rejects(fs.access(pluginPath));
    await assert.rejects(fs.access(path.join(xdg, 'kilo', 'plugin')));
    await fs.access(path.join(xdg, 'kilo'));

    const removeMissing = runCli(
      ['init', '--agent', 'kilo', '--global', '--remove'],
      {
        cwd: project,
        env: { HOME: home, XDG_CONFIG_HOME: xdg },
      },
    );
    assert.equal(removeMissing.status, 0, removeMissing.stderr);
    assert.match(removeMissing.stdout, /Not found:/);

    const fallbackInit = runCli(['init', '--agent', 'kilo', '--global'], {
      cwd: project,
      env: { HOME: fallbackHome, XDG_CONFIG_HOME: '' },
    });
    assert.equal(fallbackInit.status, 0, fallbackInit.stderr);
    await fs.access(
      path.join(fallbackHome, '.config', 'kilo', 'plugin', 'agtive.js'),
    );
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('init preserves a non-agtive Kilo plugin file', async () => {
  const { base, project } = await setupProject();
  try {
    const pluginPath = path.join(project, '.kilo', 'plugin', 'agtive.js');
    await fs.mkdir(path.dirname(pluginPath), { recursive: true });
    const custom = 'export default { id: "custom", server: async () => ({}) };\n';
    await fs.writeFile(pluginPath, custom, 'utf8');

    const init = runCli(['init', '--agent', 'kilo'], { cwd: project });
    assert.equal(init.status, 1);
    assert.match(init.stderr, /Refusing to overwrite non-agtive Kilo plugin/);
    assert.equal(await fs.readFile(pluginPath, 'utf8'), custom);

    const remove = runCli(['init', '--agent', 'kilo', '--remove'], {
      cwd: project,
    });
    assert.equal(remove.status, 0, remove.stderr);
    assert.match(remove.stdout, /Preserved non-agtive Kilo plugin:/);
    assert.equal(await fs.readFile(pluginPath, 'utf8'), custom);
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('init rejects malformed or non-object configs without overwriting them', async () => {
  const { base, project } = await setupProject();
  try {
    const geminiPath = path.join(project, '.gemini', 'settings.json');
    await fs.mkdir(path.dirname(geminiPath), { recursive: true });

    await fs.writeFile(geminiPath, '{not valid json', 'utf8');
    const invalidJson = runCli(['init', '--agent', 'gemini'], { cwd: project });
    assert.equal(invalidJson.status, 1);
    assert.match(invalidJson.stderr, /Invalid JSON/);
    assert.equal(await fs.readFile(geminiPath, 'utf8'), '{not valid json');

    await fs.writeFile(geminiPath, '[]\n', 'utf8');
    const nonObject = runCli(['init', '--agent', 'gemini'], { cwd: project });
    assert.equal(nonObject.status, 1);
    assert.match(nonObject.stderr, /Expected a JSON object/);
    assert.equal(await fs.readFile(geminiPath, 'utf8'), '[]\n');

    await fs.writeFile(geminiPath, ' \n', 'utf8');
    const emptyConfig = runCli(['init', '--agent', 'gemini'], {
      cwd: project,
    });
    assert.equal(emptyConfig.status, 0, emptyConfig.stderr);
    const geminiConfig = await readJson(geminiPath);
    assert.equal(
      geminiConfig.hooks.BeforeAgent[0].hooks[0].command,
      expectedHookCommand('gemini', 'prompt'),
    );

    const claudePath = path.join(project, '.claude', 'settings.json');
    await fs.mkdir(path.dirname(claudePath), { recursive: true });
    const badHooksRaw = JSON.stringify({ hooks: [] }, null, 2);
    await fs.writeFile(claudePath, badHooksRaw, 'utf8');
    const badHooks = runCli(['init', '--agent', 'claude'], { cwd: project });
    assert.equal(badHooks.status, 1);
    assert.match(badHooks.stderr, /Expected "hooks" to be a JSON object/);
    assert.equal(await fs.readFile(claudePath, 'utf8'), badHooksRaw);

    const codexPath = path.join(project, '.codex', 'hooks.json');
    await fs.mkdir(path.dirname(codexPath), { recursive: true });
    await fs.writeFile(codexPath, '{}\n', 'utf8');
    const removeEmpty = runCli(['init', '--agent', 'codex', '--remove'], {
      cwd: project,
    });
    assert.equal(removeEmpty.status, 0, removeEmpty.stderr);
    assert.match(removeEmpty.stdout, /Unchanged:/);
    assert.equal(await fs.readFile(codexPath, 'utf8'), '{}\n');
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('init upgrades legacy bare agtive hook commands in place for claude, codex, and gemini', async () => {
  const { base, project } = await setupProject();
  try {
    const legacy = (agent, stage) => `agtive hook ${agent} ${stage}`;
    const writeLegacy = async (agent) => {
      const defs = {
        gemini: {
          path: path.join(project, '.gemini', 'settings.json'),
          hooks: {
            BeforeAgent: [
              { hooks: [{ type: 'command', command: legacy('gemini', 'prompt') }] },
            ],
            AfterAgent: [
              { hooks: [{ type: 'command', command: legacy('gemini', 'response') }] },
            ],
          },
        },
        codex: {
          path: path.join(project, '.codex', 'hooks.json'),
          hooks: {
            UserPromptSubmit: [
              { hooks: [{ type: 'command', command: legacy('codex', 'prompt') }] },
            ],
            Stop: [
              { hooks: [{ type: 'command', command: legacy('codex', 'response') }] },
            ],
          },
        },
        claude: {
          path: path.join(project, '.claude', 'settings.json'),
          hooks: {
            UserPromptSubmit: [
              { hooks: [{ type: 'command', command: legacy('claude', 'prompt') }] },
            ],
            Stop: [
              { hooks: [{ type: 'command', command: legacy('claude', 'response') }] },
            ],
          },
        },
      };
      const def = defs[agent];
      await fs.mkdir(path.dirname(def.path), { recursive: true });
      await fs.writeFile(def.path, JSON.stringify(def.hooks, null, 2), 'utf8');
      return def.path;
    };

    for (const agent of ['claude', 'codex', 'gemini']) {
      const filePath = await writeLegacy(agent);
      const result = runCli(['init', '--agent', agent], { cwd: project });
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /Updated/);

      const config = JSON.parse(await fs.readFile(filePath, 'utf8'));
      const commands = [];
      for (const key of Object.keys(config.hooks)) {
        for (const item of config.hooks[key]) {
          if (!item || !Array.isArray(item.hooks)) continue;
          for (const h of item.hooks) {
            if (h && typeof h.command === 'string') commands.push(h.command);
          }
        }
      }
      // Each agent has prompt + response hook(s); claude also gets Interrupt,
      // which reuses the response command, so claude yields 3 command entries.
      const expectedCommandsCount = agent === 'claude' ? 3 : 2;
      assert.equal(commands.length, expectedCommandsCount);
      assert.ok(
        commands.every((c) => c.includes(BIN) && c.includes(process.execPath)),
      );
      assert.ok(
        !commands.some(
          (c) =>
            /\bagtive(?:\.js)?\b["']?\s+hook\s/.test(c) && !c.includes(BIN),
        ),
      );

      const repeat = runCli(['init', '--agent', agent], { cwd: project });
      assert.equal(repeat.status, 0, repeat.stderr);
      assert.match(repeat.stdout, /Unchanged:/);
      const after = JSON.parse(await fs.readFile(filePath, 'utf8'));
      // Each agent has prompt + response hook(s); claude also gets Interrupt.
      const expectedHookCount = agent === 'claude' ? 3 : 2;
      let hookCount = 0;
      for (const key of Object.keys(after.hooks)) {
        hookCount += after.hooks[key].length;
      }
      assert.equal(hookCount, expectedHookCount);
    }
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});
