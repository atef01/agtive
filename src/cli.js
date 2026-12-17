import fs from 'node:fs/promises';
import { exportRuns } from './export.js';
import { executeHook } from './hook.js';
import { initConfigs } from './init.js';
import {
  formatRunList,
  listRuns,
} from './list.js';
import { executeRun } from './run.js';
import {
  formatRunShow,
  loadRunReport,
  resolveRun,
} from './show.js';
import { copyToClipboard } from './clipboard.js';
import {
  getConfigPath,
  loadConfig,
  saveConfig,
} from './config.js';

const HELP_TEXT = `agtive 0.2.0 - record CLI agent prompts and reports locally

Usage:
  agtive run --agent <cmd> [-- <agent-flags...>] "<prompt>"
  agtive run --agent <cmd> [-- <agent-flags...>] < prompt.txt
  agtive run --agent <cmd> -                              # read prompt from stdin (waits for EOF)
  agtive list [query] [--limit <n>] [--here] [--agent <name>] [--deep]
  agtive show [<id-or-prefix>] [--latest] [--prompt-only] [--report-only] [--copy]
  agtive export [query] [--output <path> | -o <path>] [--stdout] [--limit <n>]
                [--here] [--agent <name>] [--deep] [--newest-first] [--format <md|json>] [--copy]
  agtive init [--agent <gemini|codex|claude|kilo|all>] [--all] [--global] [--remove]
  agtive config [--init]
  agtive help | --help | -h

Commands:
  run     Run an agent, stream its output live, and archive the run together
          with its ANSI-stripped Markdown report.
  list    List archived runs newest-first, with optional filtering.
  show    Show one archived run (metadata, prompt, and full report).
  export  Export matching archived runs into a single Markdown or JSON file.
  init    Install agtive background hooks into Gemini, Codex, and/or Claude
          config files, or install the opt-in Kilo plugin.
  config  Show the resolved effective user configuration, or write defaults.
  help    Show this help text.

Quick start:
  agtive init --global
  gemini
  agtive list

  agtive hook <agent> <prompt|response> is the internal hook entry point; it
  reads a JSON event from stdin, stays silent on stdout except for {}, and
  always exits 0.

Options:
  run:
    --agent <cmd>     Agent binary/command to execute (fallback:
                     AGTIVE_DEFAULT_AGENT, then config.defaultAgent).
    -                 Read the prompt from stdin (waits for EOF).
  list:
    --limit <n>       Maximum number of runs to display (default: 15).
    --here            Only show runs from the current working directory.
    --agent <name>    Only show runs for this exact agent name.
    --deep            Also search inside saved report files for the query.
  show:
    --latest          Show the most recent run (default when no ID is given).
    --prompt-only     Print only the raw prompt text.
    --report-only     Print only the raw Markdown report text.
    --copy            Copy the displayed output to the platform clipboard.
  export:
    -o, --output <path>  Write the export to this path.
    --stdout             Print the export to stdout instead of a file.
    --limit <n>          Maximum number of runs to export (default: all).
    --here               Only export runs from the current working directory.
    --agent <name>       Only export runs for this exact agent name.
    --deep               Also search inside saved report files for the query.
    --newest-first       Order entries newest-first (default: oldest-first).
    --format <md|json>   Export format (default: config.defaultExportFormat, "md").
    --copy               Copy the export to the platform clipboard.
  init:
    --agent <name>    Configure one agent: gemini, codex, claude, kilo, copilot, or all.
                      Without --agent, init configures all supported agents by
                      default (gemini, codex, and claude). Kilo and Copilot are
                      opt-in via --agent kilo and --agent copilot.
    --all             Configure gemini, codex, and claude (same as the default).
    --global          Update user-global configs instead of project-local ones.
    --remove          Remove only agtive hook entries from the selected configs.
                      Without --agent, --remove cleans up gemini, codex, and claude.
  config:
    --init            Create the default user config file if it is missing.
                      Reports unchanged when it already exists.

Agent hooks:
  Codex project hooks require trusting the project and running /hooks inside
  Codex to review and trust the new hooks. Claude Code project hooks require
  accepting the workspace trust dialog. Gemini CLI project hooks require
  trusting the folder via its trust prompt or /permissions.
  Kilo uses a generated zero-dependency plugin installed into .kilo/plugin/ or
  ~/.config/kilo/plugin/; restart Kilo after installing or removing it.

Environment:
  AGTIVE_HOME             Archive directory (default: ~/.agtive)
  AGTIVE_DEFAULT_AGENT    Default agent command when --agent is omitted

Configuration (~/\${AGTIVE_HOME || '.agtive'}/config.json):
  defaultAgent      "codex" | "claude" | "gemini" | "kilo" | "copilot" | null
                    Default agent for agtive run when --agent is omitted (null).
  ignoreDirs        string[] Directories whose runs are skipped by agtive hook ([]).
  captureGit        boolean Attach git branch/dirty files to archived runs (true).
  defaultExportFormat "md" | "json" Default format for agtive export ("md").

Examples:
  agtive run --agent claude "Summarize this repository"
  agtive run --agent codex -- --model gpt-5 "Fix the failing test"
  echo "Explain src/cli.js" | agtive run --agent claude
  AGTIVE_DEFAULT_AGENT=claude agtive run "List TODO comments"
  agtive list
  agtive list --here --agent claude
  agtive list "failing test" --deep --limit 5
  agtive show --latest
  agtive show 2026-12-16T12-30-00Z_a1b2c3 --prompt-only
  agtive show --latest --copy
  agtive export
  agtive export --stdout
  agtive export "failing test" --deep --output report.md
  agtive export --format json --output history.json
  agtive export --here --newest-first --limit 5 --copy
  agtive config
  agtive config --init
  agtive init
  agtive init --global --agent all
  agtive init --agent kilo
  agtive init --agent claude --global --remove
`;

class CliError extends Error {}

function parseRunArgs(argv) {
  let agent = null;
  let afterDoubleDash = false;
  let stdinFromDash = false;
  const positional = [];
  const rest = [];

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];

    // `-` only means "read the prompt from stdin" when it is the final
    // token. Any other `-` is a literal agent flag (e.g. `--input -`).
    if (arg === '-') {
      if (index === argv.length - 1) {
        stdinFromDash = true;
      } else if (afterDoubleDash) {
        rest.push(arg);
      } else {
        positional.push(arg);
      }
      continue;
    }

    if (afterDoubleDash) {
      rest.push(arg);
      continue;
    }

    if (arg === '--') {
      afterDoubleDash = true;
      continue;
    }

    if (arg === '--help' || arg === '-h') {
      return { help: true };
    }

    if (arg === '--agent') {
      const value = argv[index + 1];
      if (
        value === undefined ||
        !value.trim() ||
        value.startsWith('-')
      ) {
        throw new CliError('Missing value for --agent');
      }
      agent = value;
      index += 1;
      continue;
    }

    if (arg.startsWith('--agent=')) {
      const value = arg.slice('--agent='.length);
      if (!value.trim()) {
        throw new CliError('Missing value for --agent');
      }
      agent = value;
      continue;
    }

    if (arg.startsWith('-') && arg !== '-') {
      throw new CliError(`Unknown option for run: ${arg}`);
    }

    positional.push(arg);
  }

  return { agent, positional, rest, stdinFromDash };
}

async function readStdinText() {
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function runCommand(argv) {
  const parsed = parseRunArgs(argv);
  if (parsed.help) {
    process.stdout.write(HELP_TEXT);
    return 0;
  }

  const config = await loadConfig();
  const agent =
    parsed.agent ??
    process.env.AGTIVE_DEFAULT_AGENT ??
    config.defaultAgent;
  if (!agent || !agent.trim()) {
    throw new CliError(
      'No agent specified. Use --agent <cmd> or set AGTIVE_DEFAULT_AGENT.',
    );
  }

  let prompt;
  let args;
  const stdinIsTTY = process.stdin.isTTY === true;

  if (parsed.positional.length > 0) {
    // Explicit positional prompt: never read stdin.
    prompt = parsed.positional.join(' ');
    args = parsed.rest;
  } else if (parsed.stdinFromDash) {
    // Trailing `-`: read the prompt from stdin to EOF.
    prompt = (await readStdinText()).trim();
    args = parsed.rest;
  } else if (parsed.rest.length > 0) {
    // Tokens after `--`: the last token is the prompt, the rest are agent
    // flags. Do not read stdin; never strip a `-` flag that is not final.
    prompt = parsed.rest[parsed.rest.length - 1];
    args = parsed.rest.slice(0, -1);
  } else if (!stdinIsTTY) {
    // No tokens at all and stdin is piped: read stdin to EOF.
    prompt = (await readStdinText()).trim();
    args = [];
  } else {
    throw new CliError(
      'No prompt provided. Pass a prompt argument, use "-" to read from stdin, or pipe text via stdin.',
    );
  }

  if (typeof prompt !== 'string' || !prompt.trim()) {
    throw new CliError(
      'No prompt provided. Pass a prompt argument, use "-" to read from stdin, or pipe text via stdin.',
    );
  }

  const { exitCode } = await executeRun({
    agent: agent.trim(),
    args,
    prompt,
  });
  return exitCode;
}

function parseListArgs(argv) {
  let limit = 15;
  let here = false;
  let agent = null;
  let deep = false;
  let afterDoubleDash = false;
  const queryParts = [];

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];

    if (afterDoubleDash) {
      queryParts.push(arg);
      continue;
    }

    if (arg === '--') {
      afterDoubleDash = true;
      continue;
    }

    if (arg === '--help' || arg === '-h') {
      return { help: true };
    }

    if (arg === '--here') {
      here = true;
      continue;
    }

    if (arg === '--deep') {
      deep = true;
      continue;
    }

    if (arg === '--limit' || arg.startsWith('--limit=')) {
      const value =
        arg === '--limit' ? argv[++index] : arg.slice('--limit='.length);
      if (value === undefined || !/^\d+$/.test(value)) {
        throw new CliError('Invalid value for --limit; expected a non-negative integer.');
      }
      limit = Number.parseInt(value, 10);
      continue;
    }

    if (arg === '--agent' || arg.startsWith('--agent=')) {
      const value =
        arg === '--agent' ? argv[++index] : arg.slice('--agent='.length);
      if (value === undefined || !value || value.startsWith('-')) {
        throw new CliError('Missing value for --agent');
      }
      agent = value;
      continue;
    }

    if (arg.startsWith('-') && arg !== '-') {
      throw new CliError(`Unknown option for list: ${arg}`);
    }

    queryParts.push(arg);
  }

  return {
    limit,
    here,
    agent,
    deep,
    query: queryParts.join(' '),
  };
}

async function listCommand(argv) {
  const options = parseListArgs(argv);
  if (options.help) {
    process.stdout.write(HELP_TEXT);
    return 0;
  }

  const records = await listRuns(options);
  process.stdout.write(formatRunList(records));
  return 0;
}

function parseExportArgs(argv) {
  let output = null;
  let stdout = false;
  let limit = Number.POSITIVE_INFINITY;
  let here = false;
  let agent = null;
  let deep = false;
  let newestFirst = false;
  let format = null;
  let copy = false;
  let afterDoubleDash = false;
  const queryParts = [];

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];

    if (afterDoubleDash) {
      queryParts.push(arg);
      continue;
    }

    if (arg === '--') {
      afterDoubleDash = true;
      continue;
    }

    if (arg === '--help' || arg === '-h') {
      return { help: true };
    }

    if (arg === '--stdout') {
      stdout = true;
      continue;
    }

    if (arg === '--newest-first') {
      newestFirst = true;
      continue;
    }

    if (arg === '--format' || arg.startsWith('--format=')) {
      const value =
        arg === '--format' ? argv[++index] : arg.slice('--format='.length);
      if (value === undefined || !value || value.startsWith('-')) {
        throw new CliError('Missing value for --format');
      }
      if (!['md', 'json'].includes(value)) {
        throw new CliError('Invalid value for --format; expected md or json.');
      }
      format = value;
      continue;
    }

    if (arg === '--copy') {
      copy = true;
      continue;
    }

    if (arg === '--here') {
      here = true;
      continue;
    }

    if (arg === '--deep') {
      deep = true;
      continue;
    }

    if (arg === '--output' || arg === '-o') {
      const value = argv[++index];
      if (value === undefined || !value || value.startsWith('-')) {
        throw new CliError(`Missing value for ${arg}`);
      }
      output = value;
      continue;
    }

    if (arg.startsWith('--output=') || arg.startsWith('-o=')) {
      const value = arg.slice(arg.indexOf('=') + 1);
      if (!value) {
        throw new CliError('Missing value for --output');
      }
      output = value;
      continue;
    }

    if (arg === '--limit' || arg.startsWith('--limit=')) {
      const value =
        arg === '--limit' ? argv[++index] : arg.slice('--limit='.length);
      if (value === undefined || !/^\d+$/.test(value)) {
        throw new CliError(
          'Invalid value for --limit; expected a non-negative integer.',
        );
      }
      limit = Number.parseInt(value, 10);
      continue;
    }

    if (arg === '--agent' || arg.startsWith('--agent=')) {
      const value =
        arg === '--agent' ? argv[++index] : arg.slice('--agent='.length);
      if (value === undefined || !value || value.startsWith('-')) {
        throw new CliError('Missing value for --agent');
      }
      agent = value;
      continue;
    }

    if (arg.startsWith('-') && arg !== '-') {
      throw new CliError(`Unknown option for export: ${arg}`);
    }

    queryParts.push(arg);
  }

  return {
    output,
    stdout,
    limit,
    here,
    agent,
    deep,
    newestFirst,
    format,
    copy,
    query: queryParts.join(' '),
  };
}

async function exportCommand(argv) {
  const options = parseExportArgs(argv);
  if (options.help) {
    process.stdout.write(HELP_TEXT);
    return 0;
  }

  if (options.stdout && options.output !== null) {
    throw new CliError('Cannot combine --stdout with --output.');
  }

  const config = await loadConfig();
  const format = options.format ?? config.defaultExportFormat;

  const result = await exportRuns({
    query: options.query,
    output: options.output,
    stdout: options.stdout,
    limit: options.limit,
    here: options.here,
    agent: options.agent,
    deep: options.deep,
    newestFirst: options.newestFirst,
    format,
  });

  if (options.stdout || options.copy) {
    if (options.copy) {
      await copyToClipboard(result.markdown);
    }
    process.stdout.write(result.markdown);
    return 0;
  }

  process.stderr.write(
    `[agtive] Exported ${result.count} run(s) to ${result.outputPath}\n`,
  );
  return 0;
}

function parseInitArgs(argv) {
  let agent = null;
  let all = false;
  let global = false;
  let remove = false;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];

    if (arg === '--help' || arg === '-h') {
      return { help: true };
    }

    if (arg === '--all') {
      all = true;
      continue;
    }

    if (arg === '--global' || arg === '-g') {
      global = true;
      continue;
    }

    if (arg === '--remove') {
      remove = true;
      continue;
    }

    if (arg === '--agent' || arg.startsWith('--agent=')) {
      const value =
        arg === '--agent' ? argv[++index] : arg.slice('--agent='.length);
      if (value === undefined || !value || value.startsWith('-')) {
        throw new CliError('Missing value for --agent');
      }
      if (
        !['gemini', 'codex', 'claude', 'kilo', 'copilot', 'all'].includes(
          value,
        )
      ) {
        throw new CliError(
          'Invalid value for --agent; expected gemini, codex, claude, kilo, copilot, or all.',
        );
      }
      agent = value;
      continue;
    }

    if (arg.startsWith('-')) {
      throw new CliError(`Unknown option for init: ${arg}`);
    }

    throw new CliError(`Unexpected argument for init: ${arg}`);
  }

  return { agent, all, global, remove };
}

async function initCommand(argv) {
  const options = parseInitArgs(argv);
  if (options.help) {
    process.stdout.write(HELP_TEXT);
    return 0;
  }

  if (options.all && options.agent) {
    throw new CliError('Cannot combine --all with --agent.');
  }

  const results = await initConfigs({
    agent: options.agent,
    all: options.all,
    global: options.global,
    remove: options.remove,
  });

  for (const result of results) {
    if (result.missing) {
      process.stdout.write(`Not found: ${result.filePath}\n`);
    } else if (result.preserved) {
      process.stdout.write(
        `Preserved non-agtive Kilo plugin: ${result.filePath}\n`,
      );
    } else if (result.changed) {
      const verb = options.remove
        ? result.agent === 'kilo'
          ? 'Removed agtive plugin from'
          : 'Removed agtive hooks from'
        : 'Updated';
      process.stdout.write(`${verb} ${result.filePath}\n`);
    } else {
      process.stdout.write(`Unchanged: ${result.filePath}\n`);
    }
  }

  const includesAgent = (name) =>
    results.some((result) => result.agent === name);

  if (!options.remove) {
    if (includesAgent('codex')) {
      process.stdout.write(
        'Codex hint: Make sure the project is trusted (for project-level hooks), then run /hooks inside Codex to review and trust the new agtive hooks.\n',
      );
    }
    if (!options.global && includesAgent('claude')) {
      process.stdout.write(
        'Claude Code hint: If project hooks do not fire, accept the workspace trust dialog when opening this folder.\n',
      );
    }
    if (!options.global && includesAgent('gemini')) {
      process.stdout.write(
        'Gemini CLI hint: If project hooks do not fire, trust this folder via the folder trust prompt or /permissions inside Gemini CLI.\n',
      );
    }
  }
  if (includesAgent('kilo')) {
    process.stdout.write(
      'Kilo hint: Restart Kilo so it loads or unloads the agtive plugin.\n',
    );
  }

  return 0;
}

async function configCommand(argv) {
  let init = false;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];

    if (arg === '--help' || arg === '-h') {
      process.stdout.write(HELP_TEXT);
      return 0;
    }

    if (arg === '--init') {
      init = true;
      continue;
    }

    throw new CliError(`Unknown option for config: ${arg}`);
  }

  const config = await loadConfig();
  const filePath = getConfigPath();

  if (init) {
    let exists = false;
    try {
      await fs.access(filePath);
      exists = true;
    } catch (error) {
      if (!error || error.code !== 'ENOENT') throw error;
    }

    if (exists) {
      process.stdout.write(`Unchanged: ${filePath}\n`);
      return 0;
    }

    await saveConfig(config);
    process.stdout.write(`Created: ${filePath}\n`);
    return 0;
  }

  process.stdout.write(`${JSON.stringify(config, null, 2)}\n`);
  return 0;
}

async function hookCommand(argv) {
  try {
    const handled = await executeHook(argv[0], argv[1]);
    if (!handled) {
      process.stdout.write('{}\n');
    }
  } catch {
    return 0;
  }
  return 0;
}

function parseShowArgs(argv) {
  let id = null;
  let latest = false;
  let promptOnly = false;
  let reportOnly = false;
  let copy = false;
  let afterDoubleDash = false;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];

    if (afterDoubleDash) {
      if (id !== null) {
        throw new CliError(`Unexpected argument: ${arg}`);
      }
      id = arg;
      continue;
    }

    if (arg === '--') {
      afterDoubleDash = true;
      continue;
    }

    if (arg === '--help' || arg === '-h') {
      return { help: true };
    }

    if (arg === '--latest') {
      latest = true;
      continue;
    }

    if (arg === '--prompt-only') {
      promptOnly = true;
      continue;
    }

    if (arg === '--report-only') {
      reportOnly = true;
      continue;
    }

    if (arg === '--copy') {
      copy = true;
      continue;
    }

    if (arg.startsWith('-') && arg !== '-') {
      throw new CliError(`Unknown option for show: ${arg}`);
    }

    if (id !== null) {
      throw new CliError(`Unexpected argument: ${arg}`);
    }
    id = arg;
  }

  return { id, latest, promptOnly, reportOnly, copy };
}

function writeText(text) {
  process.stdout.write(text);
  if (!text.endsWith('\n')) {
    process.stdout.write('\n');
  }
}

async function showCommand(argv) {
  const options = parseShowArgs(argv);
  if (options.help) {
    process.stdout.write(HELP_TEXT);
    return 0;
  }

  if (options.promptOnly && options.reportOnly) {
    throw new CliError('Cannot combine --prompt-only and --report-only.');
  }

  if (options.latest && options.id !== null) {
    throw new CliError('Cannot combine --latest with an explicit run id.');
  }

  const record = await resolveRun({
    id: options.id,
    latest: options.latest,
  });

  if (!record) {
    const target =
      options.id !== null ? `matching "${options.id}"` : 'in the archive';
    throw new CliError(`No run found ${target}.`);
  }

  if (options.promptOnly) {
    const text = String(record.prompt ?? '');
    if (options.copy) {
      await copyToClipboard(text);
    }
    writeText(text);
    return 0;
  }

  const report = await loadRunReport(record);

  if (options.reportOnly) {
    if (report === null) {
      throw new CliError(`Report not found: ${record.reportFile}`);
    }
    if (options.copy) {
      await copyToClipboard(report);
    }
    writeText(report);
    return 0;
  }

  const output = formatRunShow(record, report);
  if (options.copy) {
    await copyToClipboard(output);
  }
  process.stdout.write(output);
  return 0;
}

export async function main(argv) {
  try {
    if (argv.length === 0) {
      process.stdout.write(HELP_TEXT);
      return 0;
    }

    const [command, ...rest] = argv;

    if (command === 'help' || command === '--help' || command === '-h') {
      process.stdout.write(HELP_TEXT);
      return 0;
    }

    if (command === 'run') {
      return await runCommand(rest);
    }

    if (command === 'list') {
      return await listCommand(rest);
    }

    if (command === 'show') {
      return await showCommand(rest);
    }

    if (command === 'export') {
      return await exportCommand(rest);
    }

    if (command === 'init') {
      return await initCommand(rest);
    }

    if (command === 'config') {
      return await configCommand(rest);
    }

    if (command === 'hook') {
      return await hookCommand(rest);
    }

    throw new CliError(`Unknown command: ${command}`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`agtive: ${message}\n`);
    if (error instanceof CliError) {
      process.stderr.write('Run "agtive help" for usage.\n');
    }
    return 1;
  }
}
