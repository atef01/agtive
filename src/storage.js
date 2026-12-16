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

export async function writeFileAtomic(filePath, content) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${crypto
    .randomBytes(6)
    .toString('hex')}.tmp`;
  try {
    await fs.writeFile(tempPath, content, 'utf8');
    await fs.rename(tempPath, filePath);
  } catch (error) {
    await fs.rm(tempPath, { force: true }).catch(() => {});
    throw error;
  }
  return filePath;
}

export async function writeReport(reportFile, content, home = getAgtiveHome()) {
  const reportPath = getReportPath(reportFile, home);
  await writeFileAtomic(reportPath, content);
  return reportPath;
}

export async function appendRecord(record, home = getAgtiveHome()) {
  await fs.mkdir(home, { recursive: true });
  const indexPath = getIndexPath(home);
  const serialized = JSON.stringify(record);
  if (typeof serialized !== 'string') {
    throw new Error('Unable to serialize run record');
  }

  let prefix = '';
  try {
    const handle = await fs.open(indexPath, 'r');
    try {
      const stats = await handle.stat();
      if (stats.size > 0) {
        const lastByte = Buffer.alloc(1);
        await handle.read(lastByte, 0, 1, stats.size - 1);
        if (lastByte[0] !== 0x0a) prefix = '\n';
      }
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (!error || error.code !== 'ENOENT') throw error;
  }

  const handle = await fs.open(indexPath, 'a');
  try {
    await handle.writeFile(`${prefix}${serialized}\n`, 'utf8');
    await handle.sync();
  } finally {
    await handle.close();
  }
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
      if (record && typeof record === 'object' && !Array.isArray(record)) {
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
