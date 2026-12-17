import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { getAgtiveHome } from './paths.js';
import { stripAnsi } from './ansi.js';
import { getGitContext } from './git.js';
import {
  appendRecord,
  capHookErrorsLog,
  createRunId,
  writeFileAtomic,
  writeReport,
} from './storage.js';
import { loadConfig, isIgnoredDirectory } from './config.js';

const AGENTS = new Set(['gemini', 'codex', 'claude', 'kilo', 'copilot']);
const STAGES = new Set(['prompt', 'response']);
const PENDING_MAX_AGE_MS = 24 * 60 * 60 * 1000;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function nonEmptyString(value) {
  return typeof value === 'string' && value.length > 0;
}

function hasText(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function extractPrompt(payload) {
  if (hasText(payload.prompt)) return payload.prompt;
  if (hasText(payload.user_prompt)) return payload.user_prompt;
  if (isPlainObject(payload.input) && hasText(payload.input.prompt)) {
    return payload.input.prompt;
  }
  return '';
}

function resolveSessionId(payload, agent, cwd) {
  if (nonEmptyString(payload.session_id)) return payload.session_id;
  if (nonEmptyString(payload.sessionId)) return payload.sessionId;
  return crypto
    .createHash('sha256')
    .update(`${cwd}\0${agent}`)
    .digest('hex')
    .slice(0, 16);
}

function sanitizeSessionId(sessionId) {
  return String(sessionId).replace(/[\/\\\0]/g, '_');
}

function pendingPathFor(home, agent, sessionId) {
  const safeSession = sanitizeSessionId(sessionId);
  return path.join(home, 'pending', `${agent}_${safeSession}.json`);
}

function extractTextFromContent(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    const parts = [];
    for (const block of content) {
      if (typeof block === 'string') {
        if (hasText(block)) parts.push(block);
        continue;
      }
      if (!isPlainObject(block)) continue;
      if (block.type === 'tool_result') continue;
      if (typeof block.text === 'string') {
        if (hasText(block.text)) parts.push(block.text);
      } else if (typeof block.content === 'string') {
        if (hasText(block.content)) parts.push(block.content);
      } else if (Array.isArray(block.content)) {
        const nested = extractTextFromContent(block.content);
        if (hasText(nested)) parts.push(nested);
      }
    }
    return parts.join('\n');
  }
  if (isPlainObject(content) && typeof content.text === 'string') {
    return content.text;
  }
  return '';
}

function entryRole(entry) {
  if (!isPlainObject(entry)) return null;
  const roles = [entry.role, entry.message?.role, entry.payload?.role];
  for (const role of roles) {
    if (role === 'assistant' || role === 'user') return role;
  }
  if (entry.type === 'assistant' || entry.type === 'assistant_message') {
    return 'assistant';
  }
  if (entry.type === 'user' || entry.type === 'user_message') return 'user';
  if (
    entry.payload?.type === 'assistant_message' ||
    entry.payload?.type === 'agent_message'
  ) {
    return 'assistant';
  }
  if (entry.payload?.type === 'user_message') return 'user';
  if (entry.type === 'agent_message') return 'assistant';
  return null;
}

function entryText(entry) {
  if (!isPlainObject(entry)) return '';
  const candidates = [
    entry.message?.content,
    entry.content,
    entry.message?.text,
    entry.text,
    entry.payload?.content,
    entry.payload?.message,
    entry.payload?.text,
    entry.message,
    entry.payload,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'string') {
      if (hasText(candidate)) return candidate;
    } else if (Array.isArray(candidate) || isPlainObject(candidate)) {
      const text = extractTextFromContent(candidate);
      if (hasText(text)) return text;
    }
  }
  return '';
}

async function readTranscriptEntries(transcriptPath, cwd, home) {
  if (!nonEmptyString(transcriptPath)) return [];
  const resolved = path.isAbsolute(transcriptPath)
    ? transcriptPath
    : path.resolve(cwd, transcriptPath);
  let raw;
  try {
    raw = await fs.readFile(resolved, 'utf8');
  } catch (error) {
    if (error && error.code === 'ENOENT') return [];
    await logHookError(
      home,
      `Failed to read transcript ${resolved}: ${error.message}`,
    );
    return [];
  }

  const entries = [];
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      entries.push(JSON.parse(trimmed));
    } catch (error) {
      await logHookError(
        home,
        `Skipping malformed transcript line in ${resolved}: ${error.message}`,
      );
    }
  }
  return entries;
}

function latestUserPromptFromTranscript(entries) {
  let latest = '';
  for (const entry of entries) {
    if (entryRole(entry) !== 'user') continue;
    const text = entryText(entry);
    if (text) latest = text;
  }
  return latest;
}

function latestAssistantReportFromTranscript(entries) {
  let latest = null;
  for (const entry of entries) {
    if (entryRole(entry) !== 'assistant') continue;
    const text = entryText(entry);
    if (text) latest = text;
  }
  return latest;
}

function extractReportFromPayload(payload, agent) {
  if (agent === 'gemini') {
    if (hasText(payload.prompt_response)) {
      return payload.prompt_response;
    }
    if (hasText(payload.response)) return payload.response;
  }
  if (hasText(payload.last_assistant_message)) {
    return payload.last_assistant_message;
  }
  if (hasText(payload.response)) return payload.response;
  if (hasText(payload.prompt_response)) {
    return payload.prompt_response;
  }
  return null;
}

async function pruneStalePending(home, now = Date.now()) {
  const pendingDir = path.join(home, 'pending');
  let entries;
  try {
    entries = await fs.readdir(pendingDir, { withFileTypes: true });
  } catch (error) {
    if (error && error.code === 'ENOENT') return 0;
    await logHookError(
      home,
      `Failed to read pending directory ${pendingDir}: ${error.message}`,
    );
    return 0;
  }

  let removed = 0;
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const filePath = path.join(pendingDir, entry.name);
    try {
      const stats = await fs.stat(filePath);
      if (now - stats.mtimeMs > PENDING_MAX_AGE_MS) {
        await fs.rm(filePath, { force: true });
        removed += 1;
      }
    } catch (error) {
      if (error && error.code === 'ENOENT') continue;
      await logHookError(
        home,
        `Failed to prune pending file ${filePath}: ${error.message}`,
      );
    }
  }
  return removed;
}

export async function logHookError(home, message) {
  try {
    await fs.mkdir(home, { recursive: true, mode: 0o700 });
    await capHookErrorsLog(home);
    const line = `${new Date().toISOString()} ${message}\n`;
    await fs.appendFile(
      path.join(home, 'hook-errors.log'),
      line,
      { encoding: 'utf8', mode: 0o600 },
    );
  } catch {
    return;
  }
}

async function handlePrompt(agent, payload, { home }) {
  const config = await loadConfig(home);
  const cwd = nonEmptyString(payload.cwd) ? payload.cwd : process.cwd();
  if (isIgnoredDirectory(cwd, config.ignoreDirs)) return;
  const sessionId = resolveSessionId(payload, agent, cwd);
  const prompt = extractPrompt(payload);
  const pendingPath = pendingPathFor(home, agent, sessionId);
  const pending = {
    sessionId,
    agent,
    cwd,
    prompt,
    startedAt: Date.now(),
    timestamp: new Date().toISOString(),
  };
  await writeFileAtomic(pendingPath, `${JSON.stringify(pending, null, 2)}\n`);
}

async function handleResponse(agent, payload, { home }) {
  const payloadCwd = nonEmptyString(payload.cwd) ? payload.cwd : null;
  const initialCwd = payloadCwd ?? process.cwd();
  const sessionId = resolveSessionId(payload, agent, initialCwd);
  const pendingPath = pendingPathFor(home, agent, sessionId);

  let pending = null;
  try {
    const raw = await fs.readFile(pendingPath, 'utf8');
    try {
      const parsed = JSON.parse(raw);
      if (isPlainObject(parsed)) pending = parsed;
      else await logHookError(home, `Invalid pending data in ${pendingPath}`);
    } catch (error) {
      await logHookError(
        home,
        `Failed to parse pending file ${pendingPath}: ${error.message}`,
      );
    }
  } catch (error) {
    if (!error || error.code !== 'ENOENT') {
      await logHookError(
        home,
        `Failed to read pending file ${pendingPath}: ${error.message}`,
      );
    }
  }

  try {
    await fs.rm(pendingPath, { force: true });
  } catch (error) {
    await logHookError(
      home,
      `Failed to remove pending file ${pendingPath}: ${error.message}`,
    );
  }

  const cwd =
    (pending && nonEmptyString(pending.cwd) && pending.cwd) ||
    payloadCwd ||
    process.cwd();
  const config = await loadConfig(home);
  if (isIgnoredDirectory(cwd, config.ignoreDirs)) return;
  const transcriptPath =
    nonEmptyString(payload.transcript_path) ||
    nonEmptyString(payload.transcriptPath)
      ? payload.transcript_path ?? payload.transcriptPath
      : pending &&
        (nonEmptyString(pending.transcript_path) ||
          nonEmptyString(pending.transcriptPath))
        ? pending.transcript_path ?? pending.transcriptPath
        : null;

  let prompt = '';
  if (pending && hasText(pending.prompt)) prompt = pending.prompt;
  if (!hasText(prompt)) prompt = extractPrompt(payload);

  let report = extractReportFromPayload(payload, agent);
  let transcriptEntries = null;

  const needsTranscript = !hasText(prompt) || !hasText(report);
  if (needsTranscript && transcriptPath) {
    transcriptEntries = await readTranscriptEntries(transcriptPath, cwd, home);
  }

  if (!hasText(prompt) && transcriptEntries) {
    prompt = latestUserPromptFromTranscript(transcriptEntries);
  }
  if (!hasText(report)) {
    if (!transcriptEntries && transcriptPath) {
      transcriptEntries = await readTranscriptEntries(
        transcriptPath,
        cwd,
        home,
      );
    }
    if (transcriptEntries) {
      const fromTranscript =
        latestAssistantReportFromTranscript(transcriptEntries);
      if (fromTranscript !== null) report = fromTranscript;
    }
  }
  if (report === null) {
    report = '';
    await logHookError(
      home,
      `No assistant report found for ${agent} session ${sessionId}`,
    );
  }

  const completedAt = new Date();
  const id = createRunId(completedAt);
  const timestamp =
    pending && nonEmptyString(pending.timestamp)
      ? pending.timestamp
      : completedAt.toISOString();
  const durationMs =
    pending && Number.isFinite(pending.startedAt)
      ? Math.max(0, Math.round(Date.now() - pending.startedAt))
      : 0;

  const git = config.captureGit ? getGitContext(cwd) : undefined;

  const record = {
    id,
    timestamp,
    agent,
    args: [],
    cwd,
    gitBranch: git ? git.branch : null,
    ...(git ? { git } : {}),
    exitCode: 0,
    durationMs,
    prompt,
    reportFile: `reports/${id}.md`,
  };

  await writeReport(record.reportFile, stripAnsi(report), home);
  await appendRecord(record, home);
}

async function readAllStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf8');
}

export async function executeHook(agent, stage) {
  const home = getAgtiveHome();
  // Prevent double capture when `agtive run` spawns an agent that itself
  // fires agtive hooks: the child process runs with AGTIVE_RUN set, so its
  // hook invocations are no-ops.
  if (process.env.AGTIVE_RUN) {
    process.stdout.write('{}\n');
    return true;
  }
  try {
    await pruneStalePending(home);

    if (!AGENTS.has(agent) || !STAGES.has(stage)) {
      await logHookError(
        home,
        `Invalid hook invocation: agent=${agent ?? '(none)'} stage=${stage ?? '(none)'}`,
      );
      return;
    }

    const raw = process.stdin.isTTY ? '' : await readAllStdin();
    if (!raw.trim()) {
      await logHookError(home, `Empty hook payload for ${agent} ${stage}`);
      return;
    }

    let payload;
    try {
      payload = JSON.parse(raw);
    } catch (error) {
      await logHookError(
        home,
        `Invalid JSON hook payload for ${agent} ${stage}: ${error.message}`,
      );
      return;
    }

    if (!isPlainObject(payload)) {
      await logHookError(
        home,
        `Hook payload for ${agent} ${stage} is not a JSON object`,
      );
      return;
    }

    if (stage === 'prompt') {
      await handlePrompt(agent, payload, { home });
    } else {
      await handleResponse(agent, payload, { home });
    }
  } catch (error) {
    await logHookError(
      home,
      `Hook error for ${agent ?? '(none)'} ${stage ?? '(none)'}: ${error?.stack ?? error}`,
    );
  }
}
