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

const HELP_TEXT = `agtive 0.1.0 - record CLI agent prompts and reports locally

Usage:
  agtive run --agent <cmd> [-- <agent-flags...>] "<prompt>"
  agtive run --agent <cmd> [-- <agent-flags...>] < prompt.txt
  agtive list [query] [--limit <n>] [--here] [--agent <name>] [--deep]
  agtive show [<id-or-prefix>] [--latest] [--prompt-only] [--report-only]
  agtive export [query] [--output <path> | -o <path>] [--stdout] [--limit <n>]
                [--here] [--agent <name>] [--deep] [--newest-first]
  agtive init [--agent <gemini|codex|claude|kilo|all>] [--all] [--global] [--remove]
  agtive help | --help | -h

Commands:
  run     Run an agent, stream its output live, and archive the run together
          with its ANSI-stripped Markdown report.
  list    List archived runs newest-first, with optional filtering.
  show    Show one archived run (metadata, prompt, and full report).
  export  Export matching archived runs into a single Markdown file.
  init    Install agtive background hooks into Gemini, Codex, and/or Claude
          config files, or install the opt-in Kilo plugin.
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
                     AGTIVE_DEFAULT_AGENT).
  list:
    --limit <n>       Maximum number of runs to display (default: 15).
    --here            Only show runs from the current working directory.
    --agent <name>    Only show runs for this exact agent name.
    --deep            Also search inside saved report files for the query.
  show:
    --latest          Show the most recent run (default when no ID is given).
    --prompt-only     Print only the raw prompt text.
    --report-only     Print only the raw Markdown report text.
  export:
    -o, --output <path>  Write the Markdown export to this path.
    --stdout             Print the Markdown export to stdout instead of a file.
    --limit <n>          Maximum number of runs to export (default: all).
    --here               Only export runs from the current working directory.
    --agent <name>       Only export runs for this exact agent name.
    --deep               Also search inside saved report files for the query.
    --newest-first       Order entries newest-first (default: oldest-first).
  init:
    --agent <name>    Configure one agent: gemini, codex, claude, kilo, or all.
                      Without --agent, init configures all supported agents by
                      default (gemini, codex, and claude). Kilo is opt-in via
                      --agent kilo.
    --all             Configure gemini, codex, and claude (same as the default).
    --global          Update user-global configs instead of project-local ones.
    --remove          Remove only agtive hook entries from the selected configs.
                      Without --agent, --remove cleans up gemini, codex, and claude.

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
  agtive export
  agtive export --stdout
  agtive export "failing test" --deep --output report.md
  agtive export --here --newest-first --limit 5
  agtive init
  agtive init --global --agent all
  agtive init --agent kilo
  agtive init --agent claude --global --remove
`;

class CliError extends Error {}

function parseRunArgs(argv) {
  let agent = null;
  let afterDoubleDash = false;
  const positional = [];
  const rest = [];

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];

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

  return { agent, positional, rest };
}

async function readStdinText() {
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function readStdinWithGrace(graceMs) {
  return new Promise((resolve) => {
    const chunks = [];
    let started = false;
    let settled = false;
    let timer;

    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      process.stdin.off('data', onData);
      process.stdin.off('end', onEnd);
      process.stdin.off('error', onEnd);
      if (started) {
        process.stdin.pause();
      } else {
        process.stdin.destroy();
      }
      resolve(Buffer.concat(chunks).toString('utf8'));
    };

    const onData = (chunk) => {
      started = true;
      chunks.push(Buffer.from(chunk));
    };

    const onEnd = () => finish();

    timer = setTimeout(() => {
      if (!started) finish();
    }, graceMs);

    process.stdin.on('data', onData);
    process.stdin.on('end', onEnd);
    process.stdin.on('error', onEnd);
  });
}

async function runCommand(argv) {
  const parsed = parseRunArgs(argv);
  if (parsed.help) {
    process.stdout.write(HELP_TEXT);
    return 0;
  }

  const agent = parsed.agent ?? process.env.AGTIVE_DEFAULT_AGENT;
  if (!agent || !agent.trim()) {
    throw new CliError(
      'No agent specified. Use --agent <cmd> or set AGTIVE_DEFAULT_AGENT.',
    );
  }

  let prompt;
  let args;

  if (parsed.positional.length > 0) {
    prompt = parsed.positional.join(' ');
    args = parsed.rest;
  } else {
    let stdinPrompt = '';
    if (!process.stdin.isTTY) {
      const stdinText =
        parsed.rest.length > 0
          ? await readStdinWithGrace(100)
          : await readStdinText();
      stdinPrompt = stdinText.trim();
    }

    if (stdinPrompt) {
      prompt = stdinPrompt;
      args = parsed.rest;
    } else if (parsed.rest.length > 0) {
      prompt = parsed.rest[parsed.rest.length - 1];
      args = parsed.rest.slice(0, -1);
    } else {
      throw new CliError(
        'No prompt provided. Pass a prompt argument or pipe text via stdin.',
      );
    }
  }

  if (typeof prompt !== 'string' || !prompt.trim()) {
    throw new CliError(
      'No prompt provided. Pass a prompt argument or pipe text via stdin.',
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

  const result = await exportRuns({
    query: options.query,
    output: options.output,
    stdout: options.stdout,
    limit: options.limit,
    here: options.here,
    agent: options.agent,
    deep: options.deep,
    newestFirst: options.newestFirst,
  });

  if (options.stdout) {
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
      if (!['gemini', 'codex', 'claude', 'kilo', 'all'].includes(value)) {
        throw new CliError(
          'Invalid value for --agent; expected gemini, codex, claude, kilo, or all.',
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

async function hookCommand(argv) {
  try {
    await executeHook(argv[0], argv[1]);
  } catch {
    return 0;
  } finally {
    process.stdout.write('{}\n');
  }
  return 0;
}

function parseShowArgs(argv) {
  let id = null;
  let latest = false;
  let promptOnly = false;
  let reportOnly = false;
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

    if (arg.startsWith('-') && arg !== '-') {
      throw new CliError(`Unknown option for show: ${arg}`);
    }

    if (id !== null) {
      throw new CliError(`Unexpected argument: ${arg}`);
    }
    id = arg;
  }

  return { id, latest, promptOnly, reportOnly };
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
    writeText(String(record.prompt ?? ''));
    return 0;
  }

  const report = await loadRunReport(record);

  if (options.reportOnly) {
    if (report === null) {
      throw new CliError(`Report not found: ${record.reportFile}`);
    }
    writeText(report);
    return 0;
  }

  process.stdout.write(formatRunShow(record, report));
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
