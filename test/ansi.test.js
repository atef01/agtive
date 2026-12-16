import test from 'node:test';
import assert from 'node:assert/strict';
import { stripAnsi } from '../src/ansi.js';
import { createRunId } from '../src/storage.js';

test('stripAnsi removes SGR color codes', () => {
  const input = '\u001b[31mred\u001b[0m and \u001b[1;32mgreen\u001b[0m';
  assert.equal(stripAnsi(input), 'red and green');
});

test('stripAnsi removes cursor movement and OSC sequences', () => {
  const input = '\u001b[2K\u001b[1Ghello\u001b[?25h\u001b]8;;https://example.com\u0007link\u001b]8;;\u0007';
  assert.equal(stripAnsi(input), 'hellolink');
});

test('stripAnsi leaves plain Markdown untouched', () => {
  const input = '# Report\n\n- item **bold**\n';
  assert.equal(stripAnsi(input), input);
});

test('createRunId uses UTC timestamp and six hex characters', () => {
  const date = new Date('2026-12-16T12:30:00.000Z');
  const id = createRunId(date);
  assert.match(id, /^2026-12-16T12-30-00Z_[0-9a-f]{6}$/);
});
