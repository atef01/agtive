import { spawn } from 'node:child_process';
import os from 'node:os';
import { getAgtiveHome } from './paths.js';
import { stripAnsi } from './ansi.js';
import { getGitBranch } from './git.js';
import { appendRecord, createRunId, writeReport } from './storage.js';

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

  const captured = [];
  let spawnError = null;

  const child = spawn(agent, [...args, prompt], {
    cwd,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  child.stdout.on('data', (chunk) => {
    captured.push(chunk);
    stdout.write(chunk);
  });

  child.stderr.on('data', (chunk) => {
    captured.push(chunk);
    stderr.write(chunk);
  });

  const result = await new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };

    child.on('error', (error) => {
      spawnError = error;
      finish({ exitCode: 127 });
    });

    child.on('close', (code, signal) => {
      let exitCode;
      if (signal) {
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
  const reportFile = `reports/${id}.md`;
  const rawOutput = Buffer.concat(captured).toString('utf8');
  const report = stripAnsi(rawOutput);

  const record = {
    id,
    timestamp: startedAt.toISOString(),
    agent,
    args: [...args],
    cwd,
    gitBranch: getGitBranch(cwd),
    exitCode: result.exitCode,
    durationMs,
    prompt,
    reportFile,
  };

  await writeReport(reportFile, report, home);
  await appendRecord(record, home);

  stderr.write(
    `\n[agtive] Saved run ${id} (${reportFile}, exit ${result.exitCode}, ${durationMs}ms)\n`,
  );

  return { record, exitCode: result.exitCode };
}
