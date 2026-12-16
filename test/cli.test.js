import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const BIN = fileURLToPath(new URL('../bin/agtive.js', import.meta.url));

function runCli(args, { input = '' } = {}) {
  return spawnSync(process.execPath, [BIN, ...args], {
    encoding: 'utf8',
    input,
  });
}

test('cli validates option values and conflicting flags', () => {
  const cases = [
    {
      args: ['run', '--agent'],
      pattern: /Missing value for --agent/,
    },
    {
      args: ['run', '--agent', '--', 'prompt'],
      pattern: /Missing value for --agent/,
    },
    {
      args: ['run', '--agent', 'echo'],
      pattern: /No prompt provided/,
    },
    {
      args: ['run', '--agent', 'echo', '   '],
      pattern: /No prompt provided/,
    },
    {
      args: ['list', '--agent'],
      pattern: /Missing value for --agent/,
    },
    {
      args: ['list', '--agent', '--here'],
      pattern: /Missing value for --agent/,
    },
    {
      args: ['list', '--limit', '-1'],
      pattern: /Invalid value for --limit/,
    },
    {
      args: ['show', '--latest', 'some-id'],
      pattern: /Cannot combine --latest/,
    },
    {
      args: ['show', '--prompt-only', '--report-only'],
      pattern: /Cannot combine --prompt-only and --report-only/,
    },
    {
      args: ['export', '--output'],
      pattern: /Missing value for --output/,
    },
    {
      args: ['export', '--output', '--stdout'],
      pattern: /Missing value for --output/,
    },
    {
      args: ['export', '--stdout', '--output', 'out.md'],
      pattern: /Cannot combine --stdout with --output/,
    },
    {
      args: ['init', '--agent'],
      pattern: /Missing value for --agent/,
    },
    {
      args: ['init', '--agent', 'bogus'],
      pattern: /Invalid value for --agent/,
    },
    {
      args: ['init', '--all', '--agent', 'claude'],
      pattern: /Cannot combine --all with --agent/,
    },
  ];

  for (const { args, pattern } of cases) {
    const result = runCli(args);
    assert.equal(result.status, 1, `${args.join(' ')}: ${result.stderr}`);
    assert.match(result.stderr, pattern, args.join(' '));
  }
});
