import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const BIN = fileURLToPath(new URL('../bin/agtive.js', import.meta.url));

function runCli(args, { cwd, env = {}, input = '' } = {}) {
  return spawnSync(process.execPath, [BIN, ...args], {
    cwd,
    env: { ...process.env, ...env },
    encoding: 'utf8',
    input,
  });
}

function runHook(agent, stage, payload, { cwd, home } = {}) {
  return runCli(['hook', agent, stage], {
    cwd,
    env: { AGTIVE_HOME: home },
    input: typeof payload === 'string' ? payload : JSON.stringify(payload),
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
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'agtive-hook-'));
  const home = path.join(base, 'home');
  const work = path.join(base, 'work');
  await fs.mkdir(work, { recursive: true });
  return { base, home, work };
}

test('hook captures Gemini and Claude/Codex turns end-to-end and visible in list/show/export', async () => {
  const { base, home, work } = await setup();
  try {
    const geminiPrompt = runHook(
      'gemini',
      'prompt',
      {
        session_id: 'gem-sess-1',
        cwd: work,
        hook_event_name: 'BeforeAgent',
        prompt: 'gemini prompt text',
      },
      { cwd: work, home },
    );
    assert.equal(geminiPrompt.status, 0);
    assert.equal(geminiPrompt.stdout, '{}\n');
    assert.equal(geminiPrompt.stderr, '');

    const pendingPath = path.join(
      home,
      'pending',
      'gemini_gem-sess-1.json',
    );
    const pending = JSON.parse(await fs.readFile(pendingPath, 'utf8'));
    assert.equal(pending.sessionId, 'gem-sess-1');
    assert.equal(pending.agent, 'gemini');
    assert.equal(pending.cwd, work);
    assert.equal(pending.prompt, 'gemini prompt text');
    assert.equal(typeof pending.startedAt, 'number');
    assert.equal(new Date(pending.timestamp).toISOString(), pending.timestamp);

    const geminiResponse = runHook(
      'gemini',
      'response',
      {
        session_id: 'gem-sess-1',
        cwd: work,
        hook_event_name: 'AfterAgent',
        prompt: 'gemini prompt text',
        prompt_response: '\u001b[32m# Gemini Report\u001b[0m\nDone.',
      },
      { cwd: work, home },
    );
    assert.equal(geminiResponse.status, 0);
    assert.equal(geminiResponse.stdout, '{}\n');
    assert.equal(geminiResponse.stderr, '');
    await assert.rejects(fs.access(pendingPath));

    const claudeTranscript = path.join(base, 'claude-transcript.jsonl');
    await fs.writeFile(
      claudeTranscript,
      [
        JSON.stringify({
          type: 'user',
          message: { role: 'user', content: 'claude prompt text' },
        }),
        JSON.stringify({
          type: 'assistant',
          message: {
            role: 'assistant',
            content: [{ type: 'text', text: '\u001b[31mClaude final report\u001b[0m' }],
          },
        }),
      ].join('\n'),
      'utf8',
    );

    const claudePrompt = runHook(
      'claude',
      'prompt',
      {
        session_id: 'claude-sess-1',
        cwd: work,
        hook_event_name: 'UserPromptSubmit',
        prompt: 'claude prompt text',
      },
      { cwd: work, home },
    );
    assert.equal(claudePrompt.status, 0);
    assert.equal(claudePrompt.stdout, '{}\n');

    const claudeResponse = runHook(
      'claude',
      'response',
      {
        session_id: 'claude-sess-1',
        cwd: work,
        hook_event_name: 'Stop',
        transcript_path: claudeTranscript,
      },
      { cwd: work, home },
    );
    assert.equal(claudeResponse.status, 0);
    assert.equal(claudeResponse.stdout, '{}\n');
    assert.equal(claudeResponse.stderr, '');
    await assert.rejects(
      fs.access(path.join(home, 'pending', 'claude_claude-sess-1.json')),
    );

    const codexTranscript = path.join(base, 'codex-transcript.jsonl');
    await fs.writeFile(
      codexTranscript,
      [
        JSON.stringify({
          type: 'message',
          role: 'user',
          content: [{ type: 'text', text: 'codex transcript prompt' }],
        }),
        JSON.stringify({
          type: 'message',
          role: 'assistant',
          content: '\u001b[34mCodex final report\u001b[0m',
        }),
      ].join('\n'),
      'utf8',
    );

    const codexResponse = runHook(
      'codex',
      'response',
      {
        session_id: 'codex-sess-1',
        cwd: work,
        hook_event_name: 'Stop',
        transcript_path: codexTranscript,
      },
      { cwd: work, home },
    );
    assert.equal(codexResponse.status, 0);
    assert.equal(codexResponse.stdout, '{}\n');
    assert.equal(codexResponse.stderr, '');

    const records = await readRecords(home);
    assert.equal(records.length, 3);

    for (const record of records) {
      assert.match(
        record.id,
        /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z_[0-9a-f]{6}$/,
      );
      assert.deepEqual(record.args, []);
      assert.equal(record.cwd, work);
      assert.equal(record.exitCode, 0);
      assert.equal(typeof record.durationMs, 'number');
      assert.ok(record.durationMs >= 0);
      assert.equal(record.reportFile, `reports/${record.id}.md`);
      assert.ok(
        record.gitBranch === null || typeof record.gitBranch === 'string',
      );
    }

    const geminiRecord = records.find((record) => record.agent === 'gemini');
    const claudeRecord = records.find((record) => record.agent === 'claude');
    const codexRecord = records.find((record) => record.agent === 'codex');

    assert.equal(geminiRecord.prompt, 'gemini prompt text');
    assert.equal(
      await fs.readFile(
        path.join(home, geminiRecord.reportFile),
        'utf8',
      ),
      '# Gemini Report\nDone.',
    );

    assert.equal(claudeRecord.prompt, 'claude prompt text');
    const claudeReport = await fs.readFile(
      path.join(home, claudeRecord.reportFile),
      'utf8',
    );
    assert.equal(claudeReport, 'Claude final report');
    assert.ok(!claudeReport.includes('\u001b'));

    assert.equal(codexRecord.prompt, 'codex transcript prompt');
    assert.equal(
      await fs.readFile(
        path.join(home, codexRecord.reportFile),
        'utf8',
      ),
      'Codex final report',
    );

    const list = runCli(['list'], {
      cwd: work,
      env: { AGTIVE_HOME: home },
    });
    assert.equal(list.status, 0);
    for (const record of records) {
      assert.ok(list.stdout.includes(record.id));
    }
    assert.ok(list.stdout.includes('gemini prompt text'));
    assert.ok(list.stdout.includes('claude prompt text'));
    assert.ok(list.stdout.includes('codex transcript prompt'));

    const showLatest = runCli(['show', '--latest'], {
      cwd: work,
      env: { AGTIVE_HOME: home },
    });
    assert.equal(showLatest.status, 0);
    assert.match(showLatest.stdout, new RegExp(`^ID: ${codexRecord.id}`));
    assert.ok(showLatest.stdout.includes('codex transcript prompt'));
    assert.ok(showLatest.stdout.includes('Codex final report'));

    const showGemini = runCli(['show', geminiRecord.id], {
      cwd: work,
      env: { AGTIVE_HOME: home },
    });
    assert.equal(showGemini.status, 0);
    assert.ok(showGemini.stdout.includes('# Gemini Report'));

    const exported = runCli(['export', '--stdout'], {
      cwd: work,
      env: { AGTIVE_HOME: home },
    });
    assert.equal(exported.status, 0);
    assert.match(exported.stdout, /Entries: 3/);
    assert.ok(exported.stdout.includes(`## ${geminiRecord.id}`));
    assert.ok(exported.stdout.includes(`## ${claudeRecord.id}`));
    assert.ok(exported.stdout.includes(`## ${codexRecord.id}`));
    assert.ok(exported.stdout.includes('Gemini Report'));
    assert.ok(exported.stdout.includes('Claude final report'));
    assert.ok(exported.stdout.includes('Codex final report'));
    assert.ok(
      exported.stdout.indexOf(geminiRecord.id) <
        exported.stdout.indexOf(claudeRecord.id),
    );
    assert.ok(
      exported.stdout.indexOf(claudeRecord.id) <
        exported.stdout.indexOf(codexRecord.id),
    );

    await assert.rejects(fs.access(path.join(home, 'hook-errors.log')));
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('hook captures Kilo turns through direct payloads', async () => {
  const { base, home, work } = await setup();
  try {
    const prompt = runHook(
      'kilo',
      'prompt',
      {
        session_id: 'kilo-sess-1',
        cwd: work,
        prompt: 'kilo prompt text',
      },
      { cwd: work, home },
    );
    assert.equal(prompt.status, 0);
    assert.equal(prompt.stdout, '{}\n');
    assert.equal(prompt.stderr, '');

    const pendingPath = path.join(
      home,
      'pending',
      'kilo_kilo-sess-1.json',
    );
    const pending = JSON.parse(await fs.readFile(pendingPath, 'utf8'));
    assert.equal(pending.sessionId, 'kilo-sess-1');
    assert.equal(pending.agent, 'kilo');
    assert.equal(pending.cwd, work);
    assert.equal(pending.prompt, 'kilo prompt text');

    const response = runHook(
      'kilo',
      'response',
      {
        session_id: 'kilo-sess-1',
        cwd: work,
        response: '\u001b[32mKilo report\u001b[0m',
      },
      { cwd: work, home },
    );
    assert.equal(response.status, 0);
    assert.equal(response.stdout, '{}\n');
    assert.equal(response.stderr, '');
    await assert.rejects(fs.access(pendingPath));

    const records = await readRecords(home);
    assert.equal(records.length, 1);
    assert.equal(records[0].agent, 'kilo');
    assert.equal(records[0].prompt, 'kilo prompt text');
    assert.equal(
      await fs.readFile(path.join(home, records[0].reportFile), 'utf8'),
      'Kilo report',
    );
    await assert.rejects(fs.access(path.join(home, 'hook-errors.log')));
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('hook handles prompt extraction variants and direct response fields', async () => {
  const { base, home, work } = await setup();
  try {
    const inputPrompt = runHook(
      'codex',
      'prompt',
      {
        session_id: 'direct-1',
        cwd: work,
        input: { prompt: 'input prompt variant' },
      },
      { cwd: work, home },
    );
    assert.equal(inputPrompt.stdout, '{}\n');

    const directResponse = runHook(
      'codex',
      'response',
      {
        session_id: 'direct-1',
        cwd: work,
        last_assistant_message: '\u001b[31mDirect last message\u001b[0m',
      },
      { cwd: work, home },
    );
    assert.equal(directResponse.status, 0);
    assert.equal(directResponse.stdout, '{}\n');

    const userPrompt = runHook(
      'claude',
      'prompt',
      {
        session_id: 'direct-2',
        cwd: work,
        user_prompt: 'user prompt variant',
      },
      { cwd: work, home },
    );
    assert.equal(userPrompt.stdout, '{}\n');

    const fieldResponse = runHook(
      'claude',
      'response',
      {
        session_id: 'direct-2',
        cwd: work,
        response: 'Response field report',
      },
      { cwd: work, home },
    );
    assert.equal(fieldResponse.status, 0);

    const records = await readRecords(home);
    assert.equal(records.length, 2);
    assert.equal(records[0].prompt, 'input prompt variant');
    assert.equal(
      await fs.readFile(path.join(home, records[0].reportFile), 'utf8'),
      'Direct last message',
    );
    assert.equal(records[1].prompt, 'user prompt variant');
    assert.equal(
      await fs.readFile(path.join(home, records[1].reportFile), 'utf8'),
      'Response field report',
    );
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('hook is silent and logs malformed payloads to hook-errors.log', async () => {
  const { base, home, work } = await setup();
  try {
    const result = runHook('gemini', 'prompt', 'not-json', {
      cwd: work,
      home,
    });
    assert.equal(result.status, 0);
    assert.equal(result.stdout, '{}\n');
    assert.equal(result.stderr, '');

    const errors = await fs.readFile(
      path.join(home, 'hook-errors.log'),
      'utf8',
    );
    assert.match(errors, /Invalid JSON hook payload/);

    const invalidAgent = runHook('unknown', 'prompt', {}, { cwd: work, home });
    assert.equal(invalidAgent.status, 0);
    assert.equal(invalidAgent.stdout, '{}\n');

    const emptyPayload = runHook('gemini', 'prompt', '', { cwd: work, home });
    assert.equal(emptyPayload.status, 0);
    assert.equal(emptyPayload.stdout, '{}\n');
    assert.equal(emptyPayload.stderr, '');
    assert.match(
      await fs.readFile(path.join(home, 'hook-errors.log'), 'utf8'),
      /Empty hook payload/,
    );
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('hook prunes pending files older than 24 hours', async () => {
  const { base, home, work } = await setup();
  try {
    const pendingDir = path.join(home, 'pending');
    await fs.mkdir(pendingDir, { recursive: true });
    const stalePath = path.join(pendingDir, 'claude_stale-session.json');
    const freshPath = path.join(pendingDir, 'gemini_fresh-session.json');
    await fs.writeFile(stalePath, '{"stale":true}\n', 'utf8');
    await fs.writeFile(freshPath, '{"fresh":true}\n', 'utf8');
    const now = Date.now();
    const staleTime = new Date(now - 25 * 60 * 60 * 1000);
    const freshTime = new Date(now - 60 * 60 * 1000);
    await fs.utimes(stalePath, staleTime, staleTime);
    await fs.utimes(freshPath, freshTime, freshTime);

    const result = runHook(
      'gemini',
      'prompt',
      {
        session_id: 'new-session',
        cwd: work,
        prompt: 'fresh prompt',
      },
      { cwd: work, home },
    );
    assert.equal(result.status, 0);
    assert.equal(result.stdout, '{}\n');
    assert.equal(result.stderr, '');
    await assert.rejects(fs.access(stalePath));
    await fs.access(freshPath);
    await fs.access(path.join(pendingDir, 'gemini_new-session.json'));
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('hook falls back to transcript when direct report fields are empty', async () => {
  const { base, home, work } = await setup();
  try {
    const transcriptPath = path.join(base, 'fallback-transcript.jsonl');
    await fs.writeFile(
      transcriptPath,
      [
        JSON.stringify({
          type: 'user',
          message: { role: 'user', content: 'fallback transcript prompt' },
        }),
        JSON.stringify({
          type: 'assistant',
          message: {
            role: 'assistant',
            content: [{ type: 'text', text: 'Fallback transcript report' }],
          },
        }),
      ].join('\n'),
      'utf8',
    );

    const result = runHook(
      'claude',
      'response',
      {
        session_id: 'empty-fields-1',
        cwd: work,
        transcript_path: transcriptPath,
        last_assistant_message: '   ',
        prompt_response: '',
      },
      { cwd: work, home },
    );
    assert.equal(result.status, 0);
    assert.equal(result.stdout, '{}\n');
    assert.equal(result.stderr, '');

    const records = await readRecords(home);
    assert.equal(records.length, 1);
    assert.equal(records[0].prompt, 'fallback transcript prompt');
    assert.equal(
      await fs.readFile(path.join(home, records[0].reportFile), 'utf8'),
      'Fallback transcript report',
    );
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('hook tolerates a Claude Interrupt payload without last_assistant_message', async () => {
  const { base, home, work } = await setup();
  try {
    const transcriptPath = path.join(base, 'interrupt-transcript.jsonl');
    await fs.writeFile(
      transcriptPath,
      [
        JSON.stringify({
          type: 'user',
          message: { role: 'user', content: 'interrupted prompt' },
        }),
        JSON.stringify({
          type: 'assistant',
          message: {
            role: 'assistant',
            content: [{ type: 'text', text: 'Interrupted report' }],
          },
        }),
      ].join('\n'),
      'utf8',
    );

    const prompt = runHook(
      'claude',
      'prompt',
      {
        session_id: 'interrupt-sess-1',
        cwd: work,
        hook_event_name: 'UserPromptSubmit',
        prompt: 'interrupted prompt',
      },
      { cwd: work, home },
    );
    assert.equal(prompt.status, 0);
    assert.equal(prompt.stdout, '{}\n');

    const pendingPath = path.join(
      home,
      'pending',
      'claude_interrupt-sess-1.json',
    );
    await fs.access(pendingPath);

    // Claude Code Interrupt event: no last_assistant_message, no response field.
    const interrupt = runHook(
      'claude',
      'response',
      {
        session_id: 'interrupt-sess-1',
        cwd: work,
        hook_event_name: 'Interrupt',
        transcript_path: transcriptPath,
      },
      { cwd: work, home },
    );
    assert.equal(interrupt.status, 0);
    assert.equal(interrupt.stdout, '{}\n');

    await assert.rejects(fs.access(pendingPath));

    const records = await readRecords(home);
    assert.equal(records.length, 1);
    assert.equal(records[0].agent, 'claude');
    assert.equal(records[0].prompt, 'interrupted prompt');
    assert.equal(
      await fs.readFile(path.join(home, records[0].reportFile), 'utf8'),
      'Interrupted report',
    );
    await assert.rejects(fs.access(path.join(home, 'hook-errors.log')));
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('hook returns {} immediately when AGTIVE_RUN is set (no double capture)', async () => {
  const { base, home, work } = await setup();
  try {
    const result = runCli(
      ['hook', 'claude', 'response'],
      {
        cwd: work,
        env: { AGTIVE_HOME: home, AGTIVE_RUN: '1' },
        input: JSON.stringify({
          session_id: 'double-capture-1',
          cwd: work,
          prompt: 'should not be archived',
        }),
      },
    );
    assert.equal(result.status, 0);
    assert.equal(result.stdout, '{}\n');
    await assert.rejects(fs.access(path.join(home, 'index.jsonl')));
    await assert.rejects(fs.access(path.join(home, 'hook-errors.log')));
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});
