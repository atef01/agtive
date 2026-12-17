import path from 'node:path';
import { getAgtiveHome } from './paths.js';
import { readIndex, readReport } from './storage.js';

export function formatDuration(durationMs) {
  const value = Number(durationMs) || 0;
  if (value < 1000) {
    return `${Math.round(value)}ms`;
  }
  return `${(value / 1000).toFixed(1)}s`;
}

function oneLinePreview(text, maxLength = 72) {
  const normalized = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!normalized) {
    return '(empty prompt)';
  }
  if (normalized.length <= maxLength) {
    return normalized;
  }
  return `${normalized.slice(0, maxLength - 3)}...`;
}

export async function listRuns({
  query = '',
  limit = 15,
  here = false,
  agent = null,
  deep = false,
  cwd = process.cwd(),
  home = getAgtiveHome(),
} = {}) {
  if (limit <= 0) {
    return [];
  }

  const records = await readIndex(home);
  const newestFirst = [...records].reverse();
  const needle = query.trim().toLowerCase();
  const currentCwd = path.resolve(cwd);
  const matches = [];

  for (const record of newestFirst) {
    if (here) {
      if (typeof record.cwd !== 'string' || !record.cwd) continue;
      const recordCwd = path.resolve(record.cwd);
      if (recordCwd !== currentCwd) continue;
    }

    if (agent && record.agent !== agent) {
      continue;
    }

    if (needle) {
      const promptMatch = String(record.prompt ?? '')
        .toLowerCase()
        .includes(needle);
      let reportMatch = false;
      if (
        !promptMatch &&
        deep &&
        typeof record.reportFile === 'string' &&
        record.reportFile
      ) {
        const report = await readReport(record.reportFile, home);
        if (report && report.toLowerCase().includes(needle)) {
          reportMatch = true;
        }
      }
      if (!promptMatch && !reportMatch) {
        continue;
      }
    }

    matches.push(record);
    if (matches.length >= limit) {
      break;
    }
  }

  return matches;
}

export function formatRunList(records) {
  if (!records.length) {
    return 'No matching runs found.\n';
  }

  const header = ['ID', 'AGENT', 'EXIT', 'DURATION', 'LOCATION', 'PROMPT'];
  const rows = records.map((record) => {
    const branch = record.gitBranch ? ` [${record.gitBranch}]` : '';
    return [
      String(record.id ?? ''),
      String(record.agent ?? ''),
      String(record.exitCode ?? ''),
      formatDuration(record.durationMs),
      `${record.cwd ?? ''}${branch}`,
      oneLinePreview(record.prompt),
    ];
  });

  const widths = header.map((title, column) => {
    if (column === header.length - 1) return 0;
    return Math.max(
      title.length,
      ...rows.map((row) => String(row[column]).length),
    );
  });

  const renderRow = (row) =>
    row
      .map((cell, column) => {
        const value = String(cell);
        if (column === row.length - 1) return value;
        return value.padEnd(widths[column]);
      })
      .join('  ');

  const lines = [renderRow(header), ...rows.map(renderRow)];
  return `${lines.join('\n')}\n`;
}
