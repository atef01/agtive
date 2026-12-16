import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  getAgtiveHome,
  getIndexPath,
  getReportsDir,
  getReportPath,
} from './paths.js';

export function createRunId(date = new Date()) {
  const stamp = `${date.toISOString().slice(0, 19).replaceAll(':', '-')}Z`;
  const suffix = crypto.randomBytes(3).toString('hex');
  return `${stamp}_${suffix}`;
}

export async function ensureStore(home = getAgtiveHome()) {
  await fs.mkdir(getReportsDir(home), { recursive: true });
}

export async function writeReport(reportFile, content, home = getAgtiveHome()) {
  const reportPath = getReportPath(reportFile, home);
  await fs.mkdir(path.dirname(reportPath), { recursive: true });
  await fs.writeFile(reportPath, content, 'utf8');
  return reportPath;
}

export async function appendRecord(record, home = getAgtiveHome()) {
  await fs.mkdir(home, { recursive: true });
  await fs.appendFile(
    getIndexPath(home),
    `${JSON.stringify(record)}\n`,
    'utf8',
  );
}

export async function readIndex(home = getAgtiveHome()) {
  let raw;
  try {
    raw = await fs.readFile(getIndexPath(home), 'utf8');
  } catch (error) {
    if (error && error.code === 'ENOENT') {
      return [];
    }
    throw error;
  }

  const records = [];
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const record = JSON.parse(trimmed);
      if (record && typeof record === 'object') {
        records.push(record);
      }
    } catch {
      continue;
    }
  }
  return records;
}

export async function readReport(reportFile, home = getAgtiveHome()) {
  try {
    return await fs.readFile(getReportPath(reportFile, home), 'utf8');
  } catch (error) {
    if (error && error.code === 'ENOENT') {
      return null;
    }
    throw error;
  }
}
