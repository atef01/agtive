import { getAgtiveHome } from './paths.js';
import { formatDuration } from './list.js';
import { readIndex, readReport } from './storage.js';

export async function resolveRun({
  id = null,
  latest = false,
  home = getAgtiveHome(),
} = {}) {
  const records = await readIndex(home);
  if (!records.length) {
    return null;
  }

  if (latest || id === null) {
    return records[records.length - 1];
  }

  if (typeof id !== 'string' || !id) {
    return null;
  }

  const exact = records.find((record) => record.id === id);
  if (exact) {
    return exact;
  }

  const matches = records.filter(
    (record) => typeof record.id === 'string' && record.id.startsWith(id),
  );

  if (matches.length === 1) {
    return matches[0];
  }

  if (matches.length > 1) {
    const error = new Error(
      `Ambiguous run id prefix "${id}"; matches ${matches
        .map((record) => record.id)
        .join(', ')}`,
    );
    error.code = 'AMBIGUOUS_ID';
    throw error;
  }

  return null;
}

export function formatRunShow(record, report) {
  const args =
    Array.isArray(record.args) && record.args.length > 0
      ? record.args.join(' ')
      : '(none)';
  const reportBody =
    report === null
      ? `(report not found: ${record.reportFile})`
      : report;
  const lines = [
    `ID: ${record.id}`,
    `Timestamp: ${record.timestamp}`,
    `Agent: ${record.agent}`,
    `Args: ${args}`,
    `Exit code: ${record.exitCode}`,
    `Duration: ${formatDuration(record.durationMs)} (${record.durationMs}ms)`,
    `CWD: ${record.cwd}`,
    `Git branch: ${record.gitBranch ? `[${record.gitBranch}]` : '(none)'}`,
    `Report: ${record.reportFile}`,
    '',
    '--- Prompt ---',
    record.prompt ?? '',
    '',
    '--- Report ---',
    reportBody,
  ];
  return `${lines.join('\n')}\n`;
}

export async function loadRunReport(record, home = getAgtiveHome()) {
  if (typeof record.reportFile !== 'string' || !record.reportFile) return null;
  return readReport(record.reportFile, home);
}
