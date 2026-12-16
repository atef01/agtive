import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { buildKiloPlugin } from '../src/kilo-plugin.js';

const BIN = fileURLToPath(new URL('../bin/agtive.js', import.meta.url));

function runCli(args, { cwd, env = {} } = {}) {
  return spawnSync(process.execPath, [BIN, ...args], {
    cwd,
    env: { ...process.env, ...env },
    encoding: 'utf8',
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
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'agtive-kilo-plugin-'));
  const project = path.join(base, 'project');
  const work = path.join(project, 'work');
  const home = path.join(base, 'home');
  await fs.mkdir(work, { recursive: true });
  await fs.mkdir(home, { recursive: true });
  await fs.writeFile(
    path.join(project, 'package.json'),
    JSON.stringify({ type: 'module' }),
    'utf8',
  );

  const init = runCli(['init', '--agent', 'kilo'], {
    cwd: project,
    env: { AGTIVE_HOME: home },
  });
  assert.equal(init.status, 0, init.stderr);

  const pluginPath = path.join(project, '.kilo', 'plugin', 'agtive.js');
  const mod = await import(pathToFileURL(pluginPath).href);
  assert.equal(mod.default.id, 'agtive');

  return { base, project, work, home, server: mod.default.server };
}

async function withAgtiveHome(home, callback) {
  const previous = process.env.AGTIVE_HOME;
  process.env.AGTIVE_HOME = home;
  try {
    await callback();
  } finally {
    if (previous === undefined) delete process.env.AGTIVE_HOME;
    else process.env.AGTIVE_HOME = previous;
  }
}

test('Kilo plugin archives prompt and fetched assistant response', async () => {
  const { base, work, home, server } = await setup();
  try {
    await withAgtiveHome(home, async () => {
      const calls = [];
      const client = {
        session: {
          messages: async (parameters, options) => {
            calls.push({ parameters, options });
            return {
              data: [
                {
                  info: { id: 'user-1', role: 'user' },
                  parts: [{ type: 'text', text: 'Kilo prompt text' }],
                },
                {
                  info: { id: 'assistant-1', role: 'assistant' },
                  parts: [
                    { type: 'text', text: '\u001b[32m# Kilo Report\u001b[0m' },
                    { type: 'tool', text: 'ignored tool text' },
                    { type: 'text', text: 'Final part.' },
                  ],
                },
              ],
            };
          },
        },
      };
      const hooks = await server({ client, directory: work });

      await hooks.event({
        event: {
          type: 'session.idle',
          properties: { sessionID: 'untracked-session' },
        },
      });
      assert.equal((await readRecords(home)).length, 0);

      await hooks['chat.message'](
        { sessionID: 'kilo-sess-1' },
        {
          message: { role: 'user' },
          parts: [
            { type: 'text', text: 'Kilo prompt text' },
            { type: 'file', text: 'not prompt text' },
          ],
        },
      );

      const pendingPath = path.join(
        home,
        'pending',
        'kilo_kilo-sess-1.json',
      );
      const pending = JSON.parse(await fs.readFile(pendingPath, 'utf8'));
      assert.equal(pending.agent, 'kilo');
      assert.equal(pending.prompt, 'Kilo prompt text');
      assert.equal(pending.cwd, work);

      await hooks.event({
        event: {
          type: 'session.idle',
          properties: { sessionID: 'kilo-sess-1' },
        },
      });
      await assert.rejects(fs.access(pendingPath));

      const records = await readRecords(home);
      assert.equal(records.length, 1);
      assert.equal(records[0].agent, 'kilo');
      assert.equal(records[0].prompt, 'Kilo prompt text');
      assert.equal(records[0].cwd, work);
      assert.equal(
        await fs.readFile(
          path.join(home, records[0].reportFile),
          'utf8',
        ),
        '# Kilo Report\nFinal part.',
      );
      assert.equal(calls.length, 1);
      assert.deepEqual(calls[0].parameters, {
        sessionID: 'kilo-sess-1',
        directory: work,
        limit: 100,
      });
      assert.deepEqual(calls[0].options, { throwOnError: true });

      await hooks.event({
        event: {
          type: 'session.idle',
          properties: { sessionID: 'kilo-sess-1' },
        },
      });
      assert.equal((await readRecords(home)).length, 1);
      await assert.rejects(fs.access(path.join(home, 'hook-errors.log')));
    });
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('Kilo plugin falls back to accumulated text parts when fetching messages fails', async () => {
  const { base, work, home, server } = await setup();
  try {
    await withAgtiveHome(home, async () => {
      const client = {
        session: {
          messages: async () => {
            throw new Error('session fetch failed');
          },
        },
      };
      const hooks = await server({ client, directory: work });
      const sessionID = 'kilo-fallback-1';

      await hooks['chat.message'](
        { sessionID },
        { parts: [{ type: 'text', text: 'Kilo fallback prompt' }] },
      );
      await hooks.event({
        event: {
          type: 'message.updated',
          properties: {
            sessionID,
            info: { id: 'assistant-msg-1', role: 'assistant' },
          },
        },
      });
      await hooks.event({
        event: {
          type: 'message.part.updated',
          properties: {
            sessionID,
            part: {
              id: 'part-1',
              sessionID,
              messageID: 'assistant-msg-1',
              type: 'text',
              text: 'First part',
            },
          },
        },
      });
      await hooks.event({
        event: {
          type: 'message.part.delta',
          properties: {
            sessionID,
            messageID: 'assistant-msg-1',
            partID: 'part-1',
            delta: ' and delta',
          },
        },
      });
      await hooks.event({
        event: {
          type: 'message.part.updated',
          properties: {
            sessionID,
            part: {
              id: 'part-2',
              sessionID,
              messageID: 'assistant-msg-1',
              type: 'text',
              text: '\u001b[31mSecond part\u001b[0m',
            },
          },
        },
      });
      await hooks.event({
        event: {
          type: 'session.idle',
          properties: { sessionID },
        },
      });

      const records = await readRecords(home);
      assert.equal(records.length, 1);
      assert.equal(records[0].agent, 'kilo');
      assert.equal(records[0].prompt, 'Kilo fallback prompt');
      assert.equal(
        await fs.readFile(
          path.join(home, records[0].reportFile),
          'utf8',
        ),
        'First part and delta\n\nSecond part',
      );
      await assert.rejects(
        fs.access(path.join(home, 'pending', `kilo_${sessionID}.json`)),
      );
      await assert.rejects(fs.access(path.join(home, 'hook-errors.log')));
    });
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('Kilo plugin bounds tracked session state to 50 sessions', async () => {
  const { base, project, work, home } = await setup();
  try {
    await withAgtiveHome(home, async () => {
      const pluginPath = path.join(project, 'bounded-plugin.js');
      await fs.writeFile(
        pluginPath,
        buildKiloPlugin({ nodePath: '/bin/true', scriptPath: '/dev/null' }),
        'utf8',
      );
      const mod = await import(pathToFileURL(pluginPath).href);
      const calls = [];
      const client = {
        session: {
          messages: async ({ sessionID }) => {
            calls.push(sessionID);
            return { data: [] };
          },
        },
      };
      const hooks = await mod.default.server({ client, directory: work });

      for (let index = 1; index <= 51; index += 1) {
        const sessionID = `kilo-bounded-${index}`;
        await hooks['chat.message'](
          { sessionID },
          { parts: [{ type: 'text', text: `Prompt ${sessionID}` }] },
        );
      }

      await hooks.event({
        event: {
          type: 'session.idle',
          properties: { sessionID: 'kilo-bounded-1' },
        },
      });
      assert.deepEqual(calls, []);

      await hooks.event({
        event: {
          type: 'session.idle',
          properties: { sessionID: 'kilo-bounded-51' },
        },
      });
      assert.deepEqual(calls, ['kilo-bounded-51']);
    });
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});
