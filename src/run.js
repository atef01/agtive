import { spawn } from 'node:child_process';
import os from 'node:os';
import { getAgtiveHome } from './paths.js';
import { stripAnsi } from './ansi.js';
import { getGitContext } from './git.js';
import { appendRecord, createRunId, writeReport } from './storage.js';
import { loadConfig } from './config.js';

function exitCodeForSignal(signal) {
  const signalNumber = os.constants.signals?.[signal];
  return signalNumber ? 128 + signalNumber : 1;
}

export async function executeRun({
  agent,
  args = [],
  prompt,
  cwd = process.cwd(),
  home = getAgtiveHome(),
  env = process.env,
  stdout = process.stdout,
  stderr = process.stderr,
}) {
  const startedAt = new Date();
  const startTime = process.hrtime.bigint();
  const id = createRunId(startedAt);
  const reportFile = `reports/${id}.md`;

  const config = await loadConfig(home);
  const git = config.captureGit ? getGitContext(cwd) : undefined;

  const baseRecord = {
    id,
    timestamp: startedAt.toISOString(),
    agent,
    args: [...args],
    cwd,
    gitBranch: git ? git.branch : null,
    ...(git ? { git } : {}),
    exitCode: 0,
    durationMs: 0,
    prompt,
    reportFile,
  };

  const captured = [];
  let spawnError = null;

  // Dead flags for the output streams: once a stream reports EPIPE/EIO we
  // stop writing to it but keep capturing the agent's output into the report
  // so the archive record is always saved.
  const stdoutDead = { value: false };
  const stderrDead = { value: false };

  const guardWrite = (stream, deadRef, chunk) => {
    if (deadRef.value) return;
    try {
      stream.write(chunk);
    } catch {
      deadRef.value = true;
    }
  };

  stdout.on('error', (error) => {
    if (error && (error.code === 'EPIPE' || error.code === 'EIO')) {
      stdoutDead.value = true;
    }
  });
  stderr.on('error', (error) => {
    if (error && (error.code === 'EPIPE' || error.code === 'EIO')) {
      stderrDead.value = true;
    }
  });

  const childEnv = { ...env, AGTIVE_RUN: '1' };
  const spawnOptions = {
    cwd,
    env: childEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
  };
  // Detach on POSIX so the agent becomes its own process-group leader; a
  // second signal can then kill the whole group (shell wrapper + children).
  if (process.platform !== 'win32') {
    spawnOptions.detached = true;
  }
  let child;
  try {
    child = spawn(agent, [...args, prompt], spawnOptions);
  } catch (error) {
    spawnError = error;
  }

  if (spawnError) {
    if (spawnError && spawnError.code === 'E2BIG') {
      const message = `agtive: argument list too long (E2BIG) for "${agent}". Use a shorter prompt or an agent that reads stdin.`;
      guardWrite(stderr, stderrDead, `${message}\n`);
      const record = { ...baseRecord, exitCode: 127, error: 'E2BIG' };
      await writeReport(reportFile, message, home);
      await appendRecord(record, home);
      return { record, exitCode: 127 };
    }
    guardWrite(stderr, stderrDead, `agtive: failed to start agent "${agent}": ${spawnError.message}\n`);
    return { record: null, exitCode: 127 };
  }

  const result = await new Promise((resolve) => {
    let settled = false;
    let signalSent = false;
    let exitSignal = null;
    let closeTimer = null;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };

    function forwardSignal(signal) {
      if (signalSent) {
        // Second signal while the child is still running: kill the whole
        // process group with SIGKILL so nothing is left orphaned.
        killProcessGroupOrChild(child, 'SIGKILL');
        return;
      }
      signalSent = true;
      exitSignal = signal;
      killProcessGroupOrChild(child, signal);
    }

    function killProcessGroupOrChild(child, signal) {
      // The agent is spawned detached (POSIX) so it is its own process-group
      // leader. Signal the whole group so descendants (e.g. a shell wrapper's
      // `sleep 12`) are also reached; fall back to child.kill on error or
      // Windows where process groups are not supported.
      if (process.platform !== 'win32' && child && child.pid) {
        try {
          process.kill(-child.pid, signal);
          return;
        } catch {
          // fall through to child.kill below
        }
      }
      child.kill(signal);
    }
    function onSigInt() {
      forwardSignal('SIGINT');
    }
    function onSigTerm() {
      forwardSignal('SIGTERM');
    }
    function onSigHup() {
      forwardSignal('SIGHUP');
    }
    process.on('SIGINT', onSigInt);
    process.on('SIGTERM', onSigTerm);
    process.on('SIGHUP', onSigHup);

    child.stdout.on('data', (chunk) => {
      captured.push(chunk);
      guardWrite(stdout, stdoutDead, chunk);
    });

    child.stderr.on('data', (chunk) => {
      captured.push(chunk);
      guardWrite(stderr, stderrDead, chunk);
    });

    child.on('error', (error) => {
      spawnError = error;
      finish({ exitCode: 127 });
    });

    // Safety net: if the child exits but 'close' never fires (descendants
    // keeping the pipes open), destroy the stdio streams so the run can
    // finish and save instead of hanging forever.
    child.on('exit', () => {
      if (closeTimer) return;
      closeTimer = setTimeout(() => {
        try {
          child.stdout.destroy();
          child.stderr.destroy();
        } catch {
          // ignore
        }
      }, 2000);
    });

    child.on('close', (code, signal) => {
      if (closeTimer) {
        clearTimeout(closeTimer);
        closeTimer = null;
      }
      process.removeListener('SIGINT', onSigInt);
      process.removeListener('SIGTERM', onSigTerm);
      process.removeListener('SIGHUP', onSigHup);
      try {
        child.stdout.destroy();
        child.stderr.destroy();
      } catch {
        // ignore
      }
      let exitCode;
      if (exitSignal) {
        exitCode = exitCodeForSignal(exitSignal);
      } else if (signal) {
        exitCode = exitCodeForSignal(signal);
      } else {
        exitCode = typeof code === 'number' ? code : 1;
      }
      finish({ exitCode });
    });
  });

  if (spawnError) {
    stderr.write(`agtive: failed to start agent "${agent}": ${spawnError.message}\n`);
    return { record: null, exitCode: 127 };
  }

  const durationMs = Math.max(
    0,
    Number((process.hrtime.bigint() - startTime) / 1_000_000n),
  );
  const rawOutput = Buffer.concat(captured).toString('utf8');
  const report = stripAnsi(rawOutput);

  const record = { ...baseRecord, exitCode: result.exitCode, durationMs };

  await writeReport(reportFile, report, home);
  await appendRecord(record, home);

  guardWrite(stderr, stderrDead, `\n[agtive] Saved run ${id} (${reportFile}, exit ${result.exitCode}, ${durationMs}ms)\n`);

  return { record, exitCode: result.exitCode };
}
