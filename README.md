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

## Background hooks (zero-friction workflow)

Install agtive hooks once, then keep using your agent normally. Every prompt and final response is captured in the background without changing the agent's behavior:

```bash
# configure the default agents globally (gemini, codex, claude)
agtive init --global
# configure the default agents for this project (default)
agtive init
# target one agent explicitly
agtive init --global --agent claude
# opt in to Kilo plugin support
agtive init --agent kilo
agtive init --agent kilo --global
```

Supported agents and config files:

| Agent | Global config | Project config | Hook events |
| --- | --- | --- | --- |
| Gemini CLI | `~/.gemini/settings.json` | `.gemini/settings.json` | `BeforeAgent` / `AfterAgent` |
| Codex | `~/.codex/hooks.json` | `.codex/hooks.json` | `UserPromptSubmit` / `Stop` |
| Claude | `~/.claude/settings.json` | `.claude/settings.json` | `UserPromptSubmit` / `Stop` |
| Kilo (opt-in) | `~/.config/kilo/plugin/agtive.js` | `.kilo/plugin/agtive.js` | `chat.message` / `session.idle` |

Running `agtive init` with no arguments configures all default agents (`gemini`, `codex`, and `claude`) in the chosen scope (project-local by default, or global with `--global`). It safely creates missing directories/files, merges its hooks into existing JSON configs, preserves other settings/hooks, and is idempotent (running it again does not duplicate entries). Use `--agent gemini|codex|claude|kilo|all` to target specific agents, and `--remove` to remove only agtive entries:

```bash
agtive init --agent claude --global
agtive init --global --remove
agtive init --remove --agent codex
agtive init --agent kilo --global
agtive init --agent kilo --global --remove
```

### Kilo plugin (opt-in)

Kilo is configured by generating a plain zero-dependency `.js` plugin rather than editing JSON hooks. It is opt-in: pass `--agent kilo` explicitly; default `agtive init`, `--all`, and `--agent all` remain Gemini/Codex/Claude only.

- Project install: `.kilo/plugin/agtive.js`
- Global install: `$XDG_CONFIG_HOME/kilo/plugin/agtive.js` or `~/.config/kilo/plugin/agtive.js`
- Restart Kilo after installing or removing the plugin.
- The plugin observes `chat.message` for prompts and `session.idle` for completion, fetching the final assistant turn through Kilo's SDK and falling back to accumulated text parts if the fetch fails.
- `--remove` deletes only a plugin file containing the agtive ownership marker; custom files are preserved. Empty `plugin/` and project `.kilo/` directories are cleaned up after removal when empty.
- Kilo may create a `package.json` or auto-install `@kilocode/plugin` in writable plugin config directories for type support; the generated agtive plugin does not import it and needs no npm dependencies.

**Workspace and folder trust:** Project-level hooks only fire after the agent trusts the folder:

- **Codex:** project-level hooks only load for trusted projects and require approval. After `agtive init`, make sure the project is trusted, then run `/hooks` inside Codex to review and trust the new `agtive` hooks (global hooks may also require review via `/hooks`).
- **Claude Code:** if project hooks do not fire, accept the workspace trust dialog when opening the folder.
- **Gemini CLI:** if project hooks do not fire, trust the folder via the folder trust prompt or `/permissions` inside Gemini CLI.
- **Kilo:** restart Kilo after installing or removing the generated plugin.

Generated hook commands use the resolved absolute `node` executable and `agtive` script path so they still work when hook subshells have a minimal `PATH`; the Kilo plugin embeds those same absolute paths, so rerun `agtive init --agent kilo` if the agtive checkout moves. `--remove` recognizes both legacy bare `agtive hook ...` entries and full-path commands.

The internal `agtive hook <agent> <prompt|response>` command reads the hook event JSON from `stdin`, stays silent (prints `{}` to `stdout` and exits `0`), and records the turn under `~/.agtive/`; supported hook agents are `gemini`, `codex`, `claude`, and `kilo`. Hook warnings/errors are written only to `~/.agtive/hook-errors.log` so they never interrupt your agent session. Pending turns are tracked under `~/.agtive/pending/`; stale pending files older than 24 hours are pruned automatically whenever a hook runs.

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

### Export archived runs

```bash
agtive export
agtive export --stdout
agtive export "failing test" --deep --output report.md
agtive export --here --newest-first --limit 5
agtive export --agent claude -o claude-history.md
```

`export` writes all matching runs into a single Markdown file, oldest-first by default. Pass `--newest-first` to reverse the order. Without `--output` / `-o`, it writes to `./agtive-history-<YYYY-MM-DD>.md`; the saved path is printed to `stderr`. Use `--stdout` to print the Markdown directly instead of writing a file. Filtering flags `--limit`, `--here`, `--agent`, and `--deep` behave like they do for `list`.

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
