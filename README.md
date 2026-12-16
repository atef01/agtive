# agtive

A lightweight CLI wrapper and local task archive that records every prompt sent to a CLI agent alongside its full Markdown report. It uses only Node.js built-in modules and has no build step or external dependencies.

## Requirements

- Node.js 18 or newer (Node.js 22 recommended)

## Installation

From a checkout of this repository:

```bash
npm link
```

This makes the `agtive` command available globally. To unlink later, run `npm unlink -g agtive`.

## Storage

By default, everything is stored under `~/.agtive/`:

- `index.jsonl` — append-only metadata log, one JSON record per run
- `reports/<id>.md` — full captured agent output with ANSI escape sequences stripped

Each index record includes `id`, `timestamp`, `agent`, `args`, `cwd`, `gitBranch`, `exitCode`, `durationMs`, `prompt`, and `reportFile`.

## Configuration

| Variable | Description | Default |
| --- | --- | --- |
| `AGTIVE_HOME` | Directory where the archive is stored | `~/.agtive` |
| `AGTIVE_DEFAULT_AGENT` | Agent command used when `--agent` is omitted | _(none)_ |

## Usage

### Run an agent and archive the result

```bash
agtive run --agent claude "Summarize this repository"
agtive run --agent codex -- --model gpt-5 "Fix the failing test"
echo "Explain src/cli.js" | agtive run --agent claude
```

- Arguments before `--` are for `agtive`; arguments after `--` (except the trailing prompt, when provided) are passed to the agent. The prompt is appended after those flags.
- When no prompt argument is given and `stdin` is piped, the prompt is read from `stdin`.
- If `--agent` is omitted, `AGTIVE_DEFAULT_AGENT` is used.
- Output from the agent is streamed live to the terminal while being captured.
- The report is saved with ANSI escape codes stripped.
- The process exits with the agent's exact exit code, and a confirmation footer with the saved run ID is printed to `stderr`.

### List archived runs

```bash
agtive list
agtive list --limit 5
agtive list --here
agtive list --agent claude
agtive list "failing test"
agtive list "secret phrase" --deep
```

Runs are displayed newest-first (default limit: 15) with ID, agent, exit code, duration, working directory/git branch, and a one-line prompt preview. `--deep` also searches inside saved report files.

### Show a run

```bash
agtive show --latest
agtive show 2026-12-16T12-30-00Z_a1b2c3
agtive show 2026-12-16 --prompt-only
agtive show --latest --report-only
```

`show` accepts a full ID or a unique prefix. With no ID it shows the latest run. By default it prints a metadata header, the full prompt, and the full report. `--prompt-only` outputs raw prompt text, and `--report-only` outputs raw report text.

### Help

```bash
agtive help
agtive --help
agtive -h
```

## Development

Run the test suite with the built-in Node.js test runner:

```bash
node --test
```
