import fs from 'node:fs/promises';
import path from 'node:path';
import { getAgtiveHome } from './paths.js';
import { writeFileAtomic } from './storage.js';

const DEFAULTS = {
  defaultAgent: null,
  ignoreDirs: [],
  captureGit: true,
  defaultExportFormat: 'md',
};

const VALID_AGENTS = new Set([null, 'codex', 'claude', 'gemini', 'kilo']);
const VALID_FORMATS = new Set(['md', 'json']);

export function getConfigPath(home = getAgtiveHome()) {
  return path.join(home, 'config.json');
}

export function getConfigDefaults() {
  return { ...DEFAULTS };
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function coerceConfig(raw) {
  if (!isPlainObject(raw)) return { ...DEFAULTS };

  const config = { ...DEFAULTS };

  if (raw.defaultAgent === null || raw.defaultAgent === undefined) {
    config.defaultAgent = null;
  } else if (typeof raw.defaultAgent === 'string') {
    config.defaultAgent = raw.defaultAgent.trim() || null;
  }

  if (Array.isArray(raw.ignoreDirs)) {
    config.ignoreDirs = raw.ignoreDirs.filter(
      (dir) => typeof dir === 'string' && dir.trim().length > 0,
    );
  }

  if (typeof raw.captureGit === 'boolean') {
    config.captureGit = raw.captureGit;
  }

  if (VALID_FORMATS.has(raw.defaultExportFormat)) {
    config.defaultExportFormat = raw.defaultExportFormat;
  }

  return config;
}

export async function loadConfig(home = getAgtiveHome()) {
  const filePath = getConfigPath(home);
  let raw;
  try {
    raw = await fs.readFile(filePath, 'utf8');
  } catch {
    return { ...DEFAULTS };
  }
  try {
    return coerceConfig(JSON.parse(raw));
  } catch {
    return { ...DEFAULTS };
  }
}

export async function saveConfig(config, home = getAgtiveHome()) {
  const filePath = getConfigPath(home);
  await writeFileAtomic(filePath, `${JSON.stringify(config, null, 2)}\n`);
  return filePath;
}

export function resolveIgnoredDirs(ignoreDirs = [], base = process.cwd()) {
  return ignoreDirs.map((dir) =>
    path.isAbsolute(dir) ? path.resolve(dir) : path.resolve(base, dir),
  );
}

export function isIgnoredDirectory(cwd, ignoreDirs = [], base = process.cwd()) {
  if (!cwd || typeof cwd !== 'string') return false;
  const resolved = path.resolve(cwd);
  const targets = resolveIgnoredDirs(ignoreDirs, base);
  for (const target of targets) {
    if (resolved === target) return true;
    if (resolved.startsWith(`${target}${path.sep}`)) return true;
  }
  return false;
}
