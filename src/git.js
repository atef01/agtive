import { execFileSync } from 'node:child_process';

const GIT_TIMEOUT_MS = 500;

function gitOutput(args, cwd = process.cwd()) {
  try {
    return execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: GIT_TIMEOUT_MS,
    });
  } catch {
    return null;
  }
}

export function getGitBranch(cwd = process.cwd()) {
  const context = getGitContext(cwd);
  return context ? context.branch : null;
}

export function getGitContext(cwd = process.cwd()) {
  const branchOutput = gitOutput(
    ['rev-parse', '--abbrev-ref', 'HEAD'],
    cwd,
  );
  if (branchOutput === null) return undefined;

  const branch = branchOutput.trim();
  if (!branch) return undefined;

  const statusOutput = gitOutput(['status', '--porcelain'], cwd);
  const dirtyFiles =
    statusOutput === null
      ? 0
      : statusOutput.trim().split('\n').filter(Boolean).length;

  return { branch, dirtyFiles };
}
