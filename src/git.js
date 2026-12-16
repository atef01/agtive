import { execFileSync } from 'node:child_process';

export function getGitBranch(cwd = process.cwd()) {
  try {
    const output = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const branch = output.trim();
    return branch || null;
  } catch {
    return null;
  }
}
