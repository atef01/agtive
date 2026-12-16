import fs from 'node:fs/promises';
import path from 'node:path';
import { getAgtiveHome } from './paths.js';
import { formatDuration, listRuns } from './list.js';
import { readReport } from './storage.js';

export function defaultExportFilename(date = new Date()) {
  return `agtive-history-${date.toISOString().slice(0, 10)}.md`;
}

export async function selectExportRuns({
  query = '',
  limit = Number.POSITIVE_INFINITY,
  here = false,
  agent = null,
  deep = false,
  newestFirst = false,
  cwd = process.cwd(),
  home = getAgtiveHome(),
} = {}) {
  const latestFirst = await listRuns({
    query,
    limit,
    here,
    agent,
    deep,
    cwd,
    home,
  });

  if (newestFirst) {
    return latestFirst;
  }

  return [...latestFirst].reverse();
}

export async function buildMarkdownExport(
  records,
  { home = getAgtiveHome(), now = new Date() } = {},
) {
  const sections = [
    [
      '# agtive history export',
      '',
      `Exported: ${now.toISOString()}`,
      `Entries: ${records.length}`,
    ].join('\n'),
  ];

  for (const record of records) {
    const report =
      record.reportFile !== undefined
        ? await readReport(record.reportFile, home)
        : null;
    const metadata = [
      `- Timestamp: ${record.timestamp ?? ''}`,
      `- Agent: ${record.agent ?? ''}`,
      `- Directory: ${record.cwd ?? ''}`,
      `- Git Branch: ${record.gitBranch ?? '(none)'}`,
      `- Exit Code: ${record.exitCode ?? ''}`,
      `- Duration: ${formatDuration(record.durationMs)}`,
    ];
    const reportBody =
      report === null
        ? `_Report not found: ${record.reportFile ?? ''}_`
        : report;

    sections.push(
      [
        `## ${record.id}`,
        '',
        ...metadata,
        '',
        '### Prompt',
        '',
        String(record.prompt ?? ''),
        '',
        '### Report',
        '',
        reportBody,
      ].join('\n'),
    );
  }

  return `${sections.join('\n\n---\n\n')}\n`;
}

export async function writeExportFile(outputPath, content) {
  const resolved = path.resolve(outputPath);
  await fs.mkdir(path.dirname(resolved), { recursive: true });
  await fs.writeFile(resolved, content, 'utf8');
  return resolved;
}

export async function exportRuns({
  query = '',
  output = null,
  stdout = false,
  limit = Number.POSITIVE_INFINITY,
  here = false,
  agent = null,
  deep = false,
  newestFirst = false,
  cwd = process.cwd(),
  home = getAgtiveHome(),
} = {}) {
  const records = await selectExportRuns({
    query,
    limit,
    here,
    agent,
    deep,
    newestFirst,
    cwd,
    home,
  });
  const markdown = await buildMarkdownExport(records, { home });

  if (stdout) {
    return { markdown, outputPath: null, count: records.length };
  }

  const target = output ?? path.join(cwd, defaultExportFilename());
  const outputPath = await writeExportFile(target, markdown);
  return { markdown, outputPath, count: records.length };
}
