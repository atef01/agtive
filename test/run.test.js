import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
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
if (process.env.MOCK_STDERR) {
  process.stderr.write("\\u001b[31m" + process.env.MOCK_STDERR + "\\u001b[0m\\n");
}
process.stdout.write("\\u001b[1mDONE\\u001b[0m\\n");
process.exitCode = Number(process.env.MOCK_EXIT || "0");
`;

async function setup() {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'agtive-run-'));
  const home = path.join(base, 'home');
  const work = path.join(base, 'work');
  const script = path.join(base, 'mock-agent.mjs');
  await fs.mkdir(work, { recursive: true });
  await fs.writeFile(script, MOCK_AGENT_SOURCE, 'utf8');
  return { base, home, work, script };
}

function runCli(args, { cwd, env = {}, input = '' } = {}) {
  return spawnSync(process.execPath, [BIN, ...args], {
    cwd,
    env: { ...process.env, ...env },
    encoding: 'utf8',
    input,
    // Production run.js streams stdout (no cap); the test helper must allow
    // large agent output (e.g. multi-MB reports) without ENOBUFS truncation.
    maxBuffer: 64 * 1024 * 1024,
  });
}

function spawnAndReadAll(args, { cwd, env = {}, timeoutMs = 15000 } = {}) {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, [BIN, ...args], {
      cwd,
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (code, signal) => {
      if (settled) return;
      settled = true;
      resolve({ code, signal, stdout, stderr });
    };
    proc.stdout.on('data', (c) => (stdout += c.toString()));
    proc.stderr.on('data', (c) => (stderr += c.toString()));
    proc.once('close', (code, signal) => {
      clearTimeout(timer);
      finish(code, signal);
    });
    const timer = setTimeout(() => {
      try {
        proc.kill('SIGKILL');
      } catch {
        // ignore
      }
      reject(new Error(`timed out after ${timeoutMs}ms`));
    }, timeoutMs);
  });
}

async function readRecords(home) {
  const raw = await fs.readFile(path.join(home, 'index.jsonl'), 'utf8');
  return raw
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

test('run streams output, saves stripped report, and appends metadata', async () => {
  const { base, home, work, script } = await setup();
  try {
    const result = runCli(
      ['run', '--agent', process.execPath, '--', script, 'hello ansi'],
      {
        cwd: work,
        env: { AGTIVE_HOME: home, MOCK_STDERR: 'warning text' },
      },
    );

    assert.equal(result.status, 0);
    assert.match(result.stdout, /\u001b\[32mPROMPT:hello ansi\u001b\[0m/);
    assert.match(result.stdout, /\u001b\[1mDONE\u001b\[0m/);
    assert.match(result.stderr, /Saved run \d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z_[0-9a-f]{6}/);

    const records = await readRecords(home);
    assert.equal(records.length, 1);
    const record = records[0];

    assert.match(record.id, /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z_[0-9a-f]{6}$/);
    assert.equal(new Date(record.timestamp).toISOString(), record.timestamp);
    assert.equal(record.agent, process.execPath);
    assert.deepEqual(record.args, [script]);
    assert.equal(record.cwd, work);
    assert.ok(record.gitBranch === null || typeof record.gitBranch === 'string');
    assert.equal(record.exitCode, 0);
    assert.equal(typeof record.durationMs, 'number');
    assert.ok(record.durationMs >= 0);
    assert.equal(record.prompt, 'hello ansi');
    assert.equal(record.reportFile, `reports/${record.id}.md`);

    const report = await fs.readFile(path.join(home, record.reportFile), 'utf8');
    assert.ok(!report.includes('\u001b'));
    assert.match(report, /PROMPT:hello ansi/);
    assert.match(report, /warning text/);
    assert.match(report, /DONE/);
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('run propagates exit code, reads piped stdin, and passes extra flags before prompt', async () => {
  const { base, home, work, script } = await setup();
  try {
    // Trailing `-` means "read the prompt from stdin"; the script is an
    // agent flag, not the prompt.
    const stdinResult = runCli(
      ['run', '--agent', process.execPath, '--', script, '-'],
      {
        cwd: work,
        env: {
          AGTIVE_HOME: home,
          MOCK_EXIT: '7',
          MOCK_STDERR: 'stderr-err',
        },
        input: 'prompt from stdin\n',
      },
    );

    assert.equal(stdinResult.status, 7);
    assert.match(stdinResult.stderr, /stderr-err/);

    const flagResult = runCli(
      [
        'run',
        '--agent',
        process.execPath,
        '--',
        script,
        '--flag',
        'value',
        'flags and prompt',
      ],
      { cwd: work, env: { AGTIVE_HOME: home } },
    );

    assert.equal(flagResult.status, 0);

    const records = await readRecords(home);
    assert.equal(records.length, 2);

    assert.equal(records[0].prompt, 'prompt from stdin');
    assert.equal(records[0].exitCode, 7);
    assert.deepEqual(records[0].args, [script]);

    assert.equal(records[1].prompt, 'flags and prompt');
    assert.deepEqual(records[1].args, [script, '--flag', 'value']);
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('run falls back to AGTIVE_DEFAULT_AGENT and reports missing configuration', async () => {
  const { base, home, work, script } = await setup();
  try {
    const success = runCli(['run', '--', script, 'default agent prompt'], {
      cwd: work,
      env: {
        AGTIVE_HOME: home,
        AGTIVE_DEFAULT_AGENT: process.execPath,
      },
    });
    assert.equal(success.status, 0);

    const records = await readRecords(home);
    assert.equal(records.length, 1);
    assert.equal(records[0].agent, process.execPath);
    assert.equal(records[0].prompt, 'default agent prompt');

    const failure = runCli(['run', '--', script, 'no agent'], {
      cwd: work,
      env: {
        AGTIVE_HOME: home,
        AGTIVE_DEFAULT_AGENT: '',
      },
    });
    assert.equal(failure.status, 1);
    assert.match(failure.stderr, /No agent specified/);
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('run strips the stdin "-" marker from agent args and trims stdin prompt', async () => {
  const { base, home, work, script } = await setup();
  try {
    // Piped stdin with agent flags and a trailing "-" stdin marker.
    const result = runCli(
      ['run', '--agent', process.execPath, '--', script, '--model', 'x', '-'],
      {
        cwd: work,
        env: { AGTIVE_HOME: home },
        input: 'p\n',
      },
    );
    assert.equal(result.status, 0, result.stderr);

    const records = await readRecords(home);
    assert.equal(records.length, 1);
    const record = records[0];

    // The "-" stdin marker must not leak into the recorded args.
    assert.deepEqual(record.args, [script, '--model', 'x']);
    // The piped prompt must be trimmed ("p\n" -> "p").
    assert.equal(record.prompt, 'p');

    // Confirm the agent actually received the args without "-".
    const report = await fs.readFile(path.join(home, record.reportFile), 'utf8');
    const firstLine = report.split('\n')[0];
    assert.match(firstLine, /^PROMPT:--model\|x\|p$/);
    assert.ok(!firstLine.includes('|-|'));
    assert.ok(!firstLine.endsWith('|-'));
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('run forwards a second signal as SIGKILL and saves the run', async () => {
  const { base, home, work } = await setup();
  const childScript = path.join(base, 'signal-child.mjs');
  await fs.writeFile(
    childScript,
    `
process.on('SIGINT', () => {});
process.on('SIGTERM', () => {});
process.stdout.write('started\\n');
setInterval(() => {}, 1000);
`,
    'utf8',
  );

  const agtive = spawn(process.execPath, [BIN, 'run', '--agent', process.execPath, '--', childScript], {
    cwd: work,
    env: { ...process.env, AGTIVE_HOME: home },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  agtive.stdin.end();

  // Wait for the child to announce it is running.
  await new Promise((resolve) => {
    const timeout = setTimeout(() => resolve(), 2000);
    agtive.stdout.on('data', () => {
      clearTimeout(timeout);
      resolve();
    });
  });

  // First signal: forwarded to the child, which ignores it and keeps running.
  agtive.kill('SIGINT');
  await new Promise((resolve) => setTimeout(resolve, 200));

  // Second signal: agtive sends SIGKILL to the child and finishes saving.
  agtive.kill('SIGINT');

  // Poll for the saved run record (agtive writes it once the child dies).
  let records = [];
  for (let i = 0; i < 50; i += 1) {
    try {
      records = await readRecords(home);
      if (records.length >= 1) break;
    } catch {
      // index.jsonl not written yet
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  // Terminate agtive so the test process can exit.
  try {
    agtive.kill('SIGKILL');
  } catch {
    // ignore
  }

  assert.equal(records.length, 1);
  const record = records[0];
  assert.equal(record.exitCode, 130);

  await fs.rm(base, { recursive: true, force: true });
});

test('run does not block on stdin when the prompt comes from args (stdin held open)', async () => {
  const { base, home, work } = await setup();
  try {
    // stdin pipe is intentionally left open (like `tail -f /dev/null | ...`);
    // the prompt is a positional token, so stdin must never be read.
    const proc = spawn(process.execPath, [BIN, 'run', '--agent', 'echo', '--', '-n', 'hello'], {
      cwd: work,
      env: { ...process.env, AGTIVE_HOME: home },
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let finished = false;
    const closePromise = new Promise((resolve) => {
      proc.once('close', () => { finished = true; resolve(); });
    });
    const timeout = new Promise((resolve) => setTimeout(() => resolve('timeout'), 2000));
    await Promise.race([closePromise, timeout]);

    if (!finished) {
      proc.kill('SIGKILL');
      assert.fail('agtive did not finish within 2 seconds while stdin was held open');
    }

    const records = await readRecords(home);
    assert.equal(records.length, 1);
    assert.equal(records[0].agent, 'echo');
    assert.deepEqual(records[0].args, ['-n']);
    assert.equal(records[0].prompt, 'hello');
    assert.equal(records[0].exitCode, 0);
  } finally {
    await fs.rm(base, { recursive: true, force: true }).catch(() => {});
  }
});

test('run never strips a non-final `-` agent flag', async () => {
  const { base, home, work } = await setup();
  const agentScript = path.join(base, 'argv-printer.mjs');
  const argvOut = path.join(base, 'argv.txt');
  await fs.writeFile(
    agentScript,
    `import fs from 'node:fs'; fs.writeFileSync('${argvOut}', process.argv.slice(2).join('\\u0001'));\n`,
    'utf8',
  );
  try {
    const result = runCli(
      ['run', '--agent', process.execPath, '--', agentScript, '--input', '-', 'the prompt'],
      { cwd: work, env: { AGTIVE_HOME: home } },
    );
    assert.equal(result.status, 0, result.stderr);

    const records = await readRecords(home);
    assert.equal(records.length, 1);
    const record = records[0];
    // The `-` is not the final token and stdin is not the prompt source, so
    // it must NOT be stripped from the recorded args (the script itself is
    // the first agent flag, consistent with other `-- ...` invocations).
    assert.deepEqual(record.args, [agentScript, '--input', '-']);
    assert.equal(record.prompt, 'the prompt');

    const argv = await fs.readFile(argvOut, 'utf8');
    assert.equal(argv, '--input\u0001-\u0001the prompt');
  } finally {
    await fs.rm(base, { recursive: true, force: true }).catch(() => {});
  }
});

test('run kills the whole process group on the second signal and saves exit 130', async () => {
  const { base, home, work } = await setup();
  const pidFile = path.join(base, 'sleep.pid');

  const wrapper = path.join(base, 'wrapper.sh');
  await fs.writeFile(
    wrapper,
    `#!/bin/sh\ntrap "" INT TERM HUP\nsleep 12 &\necho $! > ${pidFile}\nwait\n`,
    'utf8',
  );
  await fs.chmod(wrapper, 0o755);

  // Positional prompt so stdin is never read (wrapper ignores its args).
  const agtive = spawn(process.execPath, [BIN, 'run', '--agent', wrapper, 'ignored prompt'], {
    cwd: work,
    env: { ...process.env, AGTIVE_HOME: home },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  // Let the wrapper start `sleep 12` and write its PID.
  await new Promise((resolve) => {
    const deadline = Date.now() + 5000;
    const poll = async () => {
      try {
        const pid = (await fs.readFile(pidFile, 'utf8')).trim();
        if (pid) {
          resolve();
          return;
        }
      } catch {
        // pidfile not written yet
      }
      if (Date.now() < deadline) setTimeout(poll, 50);
      else resolve();
    };
    poll();
  });

  // First SIGINT: forwarded, ignored by the wrapper, child keeps running.
  agtive.kill('SIGINT');
  await new Promise((resolve) => setTimeout(resolve, 300));

  // Second SIGINT: agtive kills the whole process group (wrapper + sleep).
  agtive.kill('SIGINT');

  // Poll for the saved run record with exit code 130 within ~3 seconds.
  let records = [];
  let saved = false;
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    try {
      records = await readRecords(home);
      if (records.length >= 1 && records[0].exitCode === 130) {
        saved = true;
        break;
      }
    } catch {
      // index.jsonl not written yet
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  // Terminate agtive so the test process can exit.
  try {
    agtive.kill('SIGKILL');
  } catch {
    // ignore
  }

  assert.ok(
    saved,
    `expected run saved with exit 130 within 3s, got ${JSON.stringify(records)}`,
  );

  // Assert the exact grandchild `sleep` PID is gone or a zombie, using
  // /proc/<pid>/stat. system `sleep` processes (e.g. run-cups-browse) are
  // excluded because we check only this test's pidfile PID.
  await new Promise((resolve) => setTimeout(resolve, 500));
  const sleepPid = (await fs.readFile(pidFile, 'utf8')).trim();
  assert.ok(sleepPid, 'sleep PID was not recorded by the wrapper');
  let stat = '';
  try {
    stat = (await fs.readFile(`/proc/${sleepPid}/stat`, 'utf8')).split(' ')[2];
  } catch {
    // process gone -> treat as cleaned up
  }
  assert.ok(
    stat === '' || stat === 'Z',
    `sleep PID ${sleepPid} still alive in state ${stat || '(gone)'}`,
  );

  await fs.rm(base, { recursive: true, force: true }).catch(() => {});
});

test('run saves exit 130 after one SIGINT to a wrapper running sleep 12', async () => {
  const { base, home, work } = await setup();
  const pidFile = path.join(base, 'sleep.pid');

  // `exec sleep 12` replaces the shell with sleep (same PID), so sleep runs in
  // the wrapper's process group with default signal handling -- one SIGINT to
  // the group kills it. (A backgrounded `sleep 12 &` would ignore SIGINT under
  // POSIX job control and orphan itself.)
  const wrapper = path.join(base, 'wrapper.sh');
  await fs.writeFile(
    wrapper,
    `#!/bin/sh\necho $$ > ${pidFile}\nexec sleep 12\n`,
    'utf8',
  );
  await fs.chmod(wrapper, 0o755);

  const agtive = spawn(process.execPath, [BIN, 'run', '--agent', wrapper, 'ignored prompt'], {
    cwd: work,
    env: { ...process.env, AGTIVE_HOME: home },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  agtive.stdin.end();

  // Wait for the wrapper to exec `sleep 12` and write its PID.
  await new Promise((resolve) => {
    const deadline = Date.now() + 5000;
    const poll = async () => {
      try {
        const pid = (await fs.readFile(pidFile, 'utf8')).trim();
        if (pid) {
          resolve();
          return;
        }
      } catch {
        // pidfile not written yet
      }
      if (Date.now() < deadline) setTimeout(poll, 50);
      else resolve();
    };
    poll();
  });

  // One SIGINT: forwarded to the whole process group; `sleep` (no trap) dies.
  agtive.kill('SIGINT');

  let records = [];
  let saved = false;
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    try {
      records = await readRecords(home);
      if (records.length >= 1 && records[0].exitCode === 130) {
        saved = true;
        break;
      }
    } catch {
      // index.jsonl not written yet
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  try {
    agtive.kill('SIGKILL');
  } catch {
    // ignore
  }

  assert.ok(
    saved,
    `expected run saved with exit 130 within 3s, got ${JSON.stringify(records)}`,
  );

  // Assert the exact `sleep` PID (recorded via pidfile) is gone or a zombie.
  await new Promise((resolve) => setTimeout(resolve, 500));
  const sleepPid = (await fs.readFile(pidFile, 'utf8')).trim();
  assert.ok(sleepPid, 'sleep PID was not recorded by the wrapper');
  let stat = '';
  try {
    stat = (await fs.readFile(`/proc/${sleepPid}/stat`, 'utf8')).split(' ')[2];
  } catch {
    // process gone -> treat as cleaned up
  }
  assert.ok(
    stat === '' || stat === 'Z',
    `sleep PID ${sleepPid} still alive in state ${stat || '(gone)'}`,
  );

  await fs.rm(base, { recursive: true, force: true }).catch(() => {});
});

test('run saves exit 129 after one SIGHUP to a wrapper running sleep 12', async () => {
  const { base, home, work } = await setup();
  const pidFile = path.join(base, 'sleep.pid');

  const wrapper = path.join(base, 'wrapper.sh');
  await fs.writeFile(
    wrapper,
    `#!/bin/sh\nsleep 12 &\necho $! > ${pidFile}\nwait\n`,
    'utf8',
  );
  await fs.chmod(wrapper, 0o755);

  const agtive = spawn(process.execPath, [BIN, 'run', '--agent', wrapper, 'ignored prompt'], {
    cwd: work,
    env: { ...process.env, AGTIVE_HOME: home },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  agtive.stdin.end();

  await new Promise((resolve) => {
    const deadline = Date.now() + 5000;
    const poll = async () => {
      try {
        const pid = (await fs.readFile(pidFile, 'utf8')).trim();
        if (pid) {
          resolve();
          return;
        }
      } catch {
        // pidfile not written yet
      }
      if (Date.now() < deadline) setTimeout(poll, 50);
      else resolve();
    };
    poll();
  });

  agtive.kill('SIGHUP');

  let records = [];
  let saved = false;
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    try {
      records = await readRecords(home);
      if (records.length >= 1 && records[0].exitCode === 129) {
        saved = true;
        break;
      }
    } catch {
      // index.jsonl not written yet
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  try {
    agtive.kill('SIGKILL');
  } catch {
    // ignore
  }

  assert.ok(
    saved,
    `expected run saved with exit 129 within 3s, got ${JSON.stringify(records)}`,
  );

  await new Promise((resolve) => setTimeout(resolve, 500));
  const sleepPid = (await fs.readFile(pidFile, 'utf8')).trim();
  assert.ok(sleepPid, 'sleep PID was not recorded by the wrapper');
  let stat = '';
  try {
    stat = (await fs.readFile(`/proc/${sleepPid}/stat`, 'utf8')).split(' ')[2];
  } catch {
    // process gone -> treat as cleaned up
  }
  assert.ok(
    stat === '' || stat === 'Z',
    `sleep PID ${sleepPid} still alive in state ${stat || '(gone)'}`,
  );

  await fs.rm(base, { recursive: true, force: true }).catch(() => {});
});

test('run delivers exactly one INT to a trapping agent and saves its output', async () => {
  const { base, home, work } = await setup();
  const agentScript = path.join(base, 'trap-agent.mjs');
  await fs.writeFile(
    agentScript,
    `
let intCount = 0;
process.on('SIGINT', () => {
  intCount += 1;
  process.stdout.write(\`INT-RECEIVED:\$\{intCount\}\\n\`);
  setTimeout(() => process.exit(0), 50);
});
process.stdout.write('START\\n');
setTimeout(() => process.exit(0), 3000);
`,
    'utf8',
  );

  const agtive = spawn(process.execPath, [BIN, 'run', '--agent', process.execPath, '--', agentScript, 'prompt'], {
    cwd: work,
    env: { ...process.env, AGTIVE_HOME: home },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  agtive.stdin.end();

  // Wait for the agent to announce it is running.
  await new Promise((resolve) => {
    const timeout = setTimeout(() => resolve(), 3000);
    agtive.stdout.on('data', () => { clearTimeout(timeout); resolve(); });
  });

  // One SIGINT: the agent traps it, prints cleanup, and exits 0.
  agtive.kill('SIGINT');

  let records = [];
  for (let i = 0; i < 50; i += 1) {
    try {
      records = await readRecords(home);
      if (records.length >= 1) break;
    } catch {
      // index.jsonl not written yet
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  try {
    agtive.kill('SIGKILL');
  } catch {
    // ignore
  }

  assert.equal(records.length, 1);
  const record = records[0];
  // Signal-derived exit code (agtive records the interrupting signal).
  assert.equal(record.exitCode, 130);

  const report = await fs.readFile(path.join(home, record.reportFile), 'utf8');
  assert.match(report, /START/);
  // Exactly one INT received.
  assert.match(report, /INT-RECEIVED:1/);
  assert.ok(!report.includes('INT-RECEIVED:2'), 'agent received more than one INT');

  await fs.rm(base, { recursive: true, force: true }).catch(() => {});
});

test('run stdout flushes fully through a slow pipe (no process.exit truncation)', async () => {
  const { base, home, work, script } = await setup();
  try {
    // Agent that writes exactly 5 MiB of report text (generated at runtime
    // to avoid embedding a multi-MB string literal in source).
    const bigAgent = path.join(base, 'big-agent.mjs');
    await fs.writeFile(
      bigAgent,
      `import fs from 'node:fs';const chunk='x'.repeat(1024 * 1024);for(let i=0;i<5;i++){process.stdout.write(chunk);}\n`,
      'utf8',
    );

    const runResult = runCli(
      ['run', '--agent', process.execPath, '--', bigAgent, 'big prompt'],
      { cwd: work, env: { AGTIVE_HOME: home } },
    );
    assert.equal(runResult.status, 0, runResult.stderr);

    const records = await readRecords(home);
    assert.equal(records.length, 1);
    const reportPath = path.join(home, records[0].reportFile);
    const report = await fs.readFile(reportPath, 'utf8');
    assert.equal(report.length, 5 * 1024 * 1024);

    // show --report-only must emit the full report through a pipe.
    const showResult = await spawnAndReadAll(
      ['show', '--report-only'],
      { cwd: work, env: { AGTIVE_HOME: home } },
    );
    // writeText appends a trailing newline when the report lacks one, so the
    // piped output is the report plus at most one byte. The key assertion is
    // that every report byte arrived (no process.exit truncation).
    assert.ok(showResult.stdout.startsWith(report));
    assert.ok(showResult.stdout.length >= report.length);

    // export --stdout must contain the full report (inside a code fence).
    const exportResult = await spawnAndReadAll(
      ['export', '--stdout'],
      { cwd: work, env: { AGTIVE_HOME: home } },
    );
    assert.ok(
      exportResult.stdout.includes(report),
      'export stdout does not contain the full report',
    );
  } finally {
    await fs.rm(base, { recursive: true, force: true }).catch(() => {});
  }
});

test('run exits promptly after a signal-interrupted run', async () => {
  const { base, home, work } = await setup();
  const childScript = path.join(base, 'long-child.mjs');
  await fs.writeFile(
    childScript,
    `process.stdout.write('started\\n');setInterval(()=>{},1000);\n`,
    'utf8',
  );

  const started = Date.now();
  const agtive = spawn(process.execPath, [BIN, 'run', '--agent', process.execPath, '--', childScript], {
    cwd: work,
    env: { ...process.env, AGTIVE_HOME: home },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  await new Promise((resolve) => {
    const timeout = setTimeout(() => resolve(), 3000);
    agtive.stdout.once('data', () => { clearTimeout(timeout); resolve(); });
  });

  agtive.kill('SIGINT');

  const { code, signal } = await new Promise((resolve) => {
    const timeout = setTimeout(() => resolve({ code: 'TIMEOUT', signal: null }), 5000);
    agtive.once('close', (c, sig) => { clearTimeout(timeout); resolve({ code: c, signal: sig }); });
  });

  const elapsed = Date.now() - started;
  assert.ok(code !== 'TIMEOUT', `agtive did not exit within 5s after signal (code=${code})`);
  assert.ok(elapsed < 4000, `agtive took too long to exit after signal: ${elapsed}ms`);
  assert.ok(code !== null && code >= 128 && code <= 255, `expected signal exit code, got ${code}`);

  await fs.rm(base, { recursive: true, force: true }).catch(() => {});
});

test('run treats SIGHUP like SIGTERM and saves exit 129', async () => {
  const { base, home, work } = await setup();
  const childScript = path.join(base, 'long-child.mjs');
  await fs.writeFile(
    childScript,
    `process.stdout.write('started\\n');setInterval(()=>{},1000);\n`,
    'utf8',
  );

  const agtive = spawn(process.execPath, [BIN, 'run', '--agent', process.execPath, '--', childScript], {
    cwd: work,
    env: { ...process.env, AGTIVE_HOME: home },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  await new Promise((resolve) => {
    const timeout = setTimeout(() => resolve(), 3000);
    agtive.stdout.once('data', () => { clearTimeout(timeout); resolve(); });
  });

  agtive.kill('SIGHUP');

  const records = await new Promise((resolve) => {
    const deadline = Date.now() + 5000;
    const poll = async () => {
      try {
        const recs = await readRecords(home);
        if (recs.length >= 1 && recs[0].exitCode === 129) {
          resolve(recs);
          return;
        }
      } catch {
        // index.jsonl not written yet
      }
      if (Date.now() < deadline) setTimeout(poll, 50);
      else resolve(null);
    };
    poll();
  });

  // Terminate agtive so the test process can exit.
  try {
    agtive.kill('SIGKILL');
  } catch {
    // ignore
  }

  assert.ok(records, 'expected run saved with exit 129 after SIGHUP');
  assert.equal(records[0].exitCode, 129);

  await fs.rm(base, { recursive: true, force: true }).catch(() => {});
});

test('run saves record when stdout pipe closes early (EPIPE)', async () => {
  const { base, home, work } = await setup();
  try {
    // Agent that prints 2000 lines, then "final answer".
    const longAgent = path.join(base, 'long-agent.mjs');
    await fs.writeFile(
      longAgent,
      `
process.stdout.on('error', () => {});
for (let i = 0; i < 2000; i += 1) {
  try { process.stdout.write('line \${i}\\n'); } catch {}
}
await new Promise((resolve) => setTimeout(resolve, 300));
try { process.stdout.write('final answer\\n'); } catch {}
process.exitCode = 0;
`,
      'utf8',
    );

    const agtive = spawn(process.execPath, [BIN, 'run', '--agent', process.execPath, '--', longAgent, 'prompt'], {
      cwd: work,
      env: { ...process.env, AGTIVE_HOME: home },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let lines = 0;
    let destroyed = false;
    agtive.stdout.on('data', (chunk) => {
      if (destroyed) return;
      for (const part of chunk.toString().split('\\n')) {
        if (part.length > 0) lines += 1;
      }
      if (!destroyed && lines >= 3) {
        destroyed = true;
        try { agtive.stdout.destroy(); } catch {}
      }
    });

    const { code } = await new Promise((resolve) => {
      agtive.once('close', (c) => resolve({ code: c }));
    });

    try { agtive.kill('SIGKILL'); } catch {}

    assert.equal(code, 0);

    const records = await readRecords(home);
    assert.equal(records.length, 1);
    assert.equal(records[0].exitCode, 0);
    const report = await fs.readFile(path.join(home, records[0].reportFile), 'utf8');
    assert.ok(report.includes('final answer'), 'report should contain final answer');
  } finally {
    await fs.rm(base, { recursive: true, force: true }).catch(() => {});
  }
});

test('run saves record when terminal closes (SIGHUP -> exit 129)', async () => {
  // Note: this sandbox denies setsid (EPERM), so agtive cannot be made a
  // session leader to receive SIGHUP from an actual terminal close via PTY.
  // Delivering SIGHUP directly exercises the same onSigHup code path
  // (forwardSignal -> exitSignal SIGHUP -> exitCode 129).
  const { base, home, work } = await setup();
  try {
    const agentScript = path.join(base, 'hup-agent.mjs');
    await fs.writeFile(
      agentScript,
      `
process.stdout.write('START\\n');
process.on('SIGHUP', () => {
  try { process.stdout.write('cleaning up\\n'); } catch {}
  process.exit(0);
});
setTimeout(() => process.exit(0), 10000);
`,
      'utf8',
    );

    const agtive = spawn(process.execPath, [BIN, 'run', '--agent', process.execPath, '--', agentScript, 'prompt'], {
      cwd: work,
      env: { ...process.env, AGTIVE_HOME: home },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    agtive.stdin.end();

    // Wait for the agent to announce it is running.
    await new Promise((resolve) => {
      const timeout = setTimeout(() => resolve(), 3000);
      agtive.stdout.on('data', () => { clearTimeout(timeout); resolve(); });
    });

    // Simulate terminal close: deliver SIGHUP to agtive.
    agtive.kill('SIGHUP');

    const records = await new Promise((resolve) => {
      const deadline = Date.now() + 5000;
      const poll = async () => {
        try {
          const recs = await readRecords(home);
          if (recs.length >= 1 && recs[0].exitCode === 129) {
            resolve(recs);
            return;
          }
        } catch {
          // index.jsonl not written yet
        }
        if (Date.now() < deadline) setTimeout(poll, 50);
        else resolve(null);
      };
      poll();
    });

    // Terminate agtive so the test process can exit.
    try { agtive.kill('SIGKILL'); } catch {}

    assert.ok(records, 'expected run saved with exit 129 after SIGHUP');
    assert.equal(records[0].exitCode, 129);
    const report = await fs.readFile(path.join(home, records[0].reportFile), 'utf8');
    assert.ok(report.includes('cleaning up'), 'report should contain cleanup text');
  } finally {
    await fs.rm(base, { recursive: true, force: true }).catch(() => {});
  }
});

test('run list | head exits 0 without stack trace', async () => {
  const { base, home, work, script } = await setup();
  try {
    // Create a couple of runs so `list` has multiple lines of output.
    await runCli(['run', '--agent', process.execPath, '--', script, 'first run'], {
      cwd: work,
      env: { AGTIVE_HOME: home },
    });
    await runCli(['run', '--agent', process.execPath, '--', script, 'second run'], {
      cwd: work,
      env: { AGTIVE_HOME: home },
    });

    const proc = spawn(process.execPath, [BIN, 'list'], {
      cwd: work,
      env: { ...process.env, AGTIVE_HOME: home },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    let destroyed = false;
    proc.stdout.on('data', () => {
      if (!destroyed) {
        destroyed = true;
        try { proc.stdout.destroy(); } catch {}
      }
    });
    proc.stderr.on('data', (c) => (stderr += c.toString()));
    const { code } = await new Promise((resolve) => {
      proc.once('close', (c) => resolve({ code: c }));
    });

    assert.equal(code, 0, `list | head exited with code ${code}`);
    assert.ok(
      !stderr.includes('Traceback') && !stderr.includes('EPIPE') && !stderr.includes('Error: write'),
      `unexpected stderr output: ${stderr}`,
    );
  } finally {
    await fs.rm(base, { recursive: true, force: true }).catch(() => {});
  }
});

