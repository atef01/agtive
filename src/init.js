import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildKiloPlugin,
  isAgtiveKiloPlugin,
  resolveKiloPluginPath,
} from './kilo-plugin.js';
import { writeFileAtomic } from './storage.js';

const AGENT_ORDER = ['gemini', 'codex', 'claude'];
const SUPPORTED_AGENTS = [...AGENT_ORDER, 'kilo', 'copilot'];
const AGTIVE_SCRIPT_PATH = fileURLToPath(
  new URL('../bin/agtive.js', import.meta.url),
);

function shellQuote(value) {
  const text = String(value);
  if (/^[A-Za-z0-9_\/.:=+@%-]+$/.test(text)) return text;
  return `'${text.replace(/'/g, `'\\''`)}'`;
}

function buildHookCommand(agent, stage) {
  return `${shellQuote(process.execPath)} ${shellQuote(AGTIVE_SCRIPT_PATH)} hook ${agent} ${stage}`;
}

function makeRegistration(agent, event, stage) {
  return {
    event,
    agent,
    stage,
    command: buildHookCommand(agent, stage),
  };
}

const AGENT_DEFS = {
  gemini: {
    directory: '.gemini',
    fileName: 'settings.json',
    container: 'settings',
    registrations: [
      makeRegistration('gemini', 'BeforeAgent', 'prompt'),
      makeRegistration('gemini', 'AfterAgent', 'response'),
    ],
  },
  codex: {
    directory: '.codex',
    fileName: 'hooks.json',
    container: 'codex',
    registrations: [
      makeRegistration('codex', 'UserPromptSubmit', 'prompt'),
      makeRegistration('codex', 'Stop', 'response'),
    ],
  },
  claude: {
    directory: '.claude',
    fileName: 'settings.json',
    container: 'settings',
    registrations: [
      makeRegistration('claude', 'UserPromptSubmit', 'prompt'),
      makeRegistration('claude', 'Stop', 'response'),
      makeRegistration('claude', 'Interrupt', 'response'),
    ],
  },
};

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isAgtiveHookCommand(command) {
  return (
    typeof command === 'string' &&
    /\bagtive(?:\.js)?\b["']?\s+hook\s+/.test(command)
  );
}

function isAgtiveHookFor(command, agent, stage) {
  if (typeof command !== 'string') return false;
  if (!isAgtiveHookCommand(command)) return false;
  const pattern = new RegExp(`\\bhook\\s+${agent}\\s+${stage}(?:\\s|$)`);
  return pattern.test(command);
}

function hookCommandOf(item) {
  if (!isPlainObject(item)) return null;
  if (typeof item.command === 'string') return item.command;
  if (Array.isArray(item.hooks)) {
    for (const hook of item.hooks) {
      if (isPlainObject(hook) && typeof hook.command === 'string') {
        return hook.command;
      }
    }
  }
  return null;
}

function findAgtiveHookEntry(list, agent, stage) {
  for (const item of list) {
    const command = hookCommandOf(item);
    if (command && isAgtiveHookFor(command, agent, stage)) {
      return { item, command };
    }
  }
  return null;
}

function valueContainsCommand(value, command, agent, stage) {
  if (Array.isArray(value)) {
    return value.some((item) =>
      valueContainsCommand(item, command, agent, stage),
    );
  }
  if (isPlainObject(value)) {
    if (typeof value.command === 'string') {
      if (value.command === command) return true;
      if (
        agent &&
        stage &&
        isAgtiveHookFor(value.command, agent, stage)
      ) {
        return true;
      }
    }
    return Object.values(value).some((item) =>
      valueContainsCommand(item, command, agent, stage),
    );
  }
  return false;
}

function configFileFor(agent, { global = false, cwd, home } = {}) {
  const def = AGENT_DEFS[agent];
  const root = global ? home : cwd;
  return path.join(root, def.directory, def.fileName);
}

export function resolveInitAgents({ agent = null, all = false } = {}) {
  if (all || agent === 'all' || !agent) return [...AGENT_ORDER];
  if (!SUPPORTED_AGENTS.includes(agent)) {
    throw new Error(
      `Unsupported agent "${agent}". Expected gemini, codex, claude, kilo, copilot, or all.`,
    );
  }
  return [agent];
}

async function readJsonConfig(filePath) {
  let raw;
  try {
    raw = await fs.readFile(filePath, 'utf8');
  } catch (error) {
    if (error && error.code === 'ENOENT') return {};
    throw error;
  }
  if (!raw.trim()) return {};
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(`Invalid JSON in ${filePath}: ${error.message}`);
  }
  if (!isPlainObject(parsed)) {
    throw new Error(`Expected a JSON object in ${filePath}`);
  }
  return parsed;
}

async function writeJsonConfig(filePath, config) {
  await writeFileAtomic(filePath, `${JSON.stringify(config, null, 2)}\n`);
}

function validateHooksShape(config, filePath) {
  if (config.hooks !== undefined && !isPlainObject(config.hooks)) {
    throw new Error(`Expected "hooks" to be a JSON object in ${filePath}`);
  }
}

function containerFor(config, def) {
  if (def.container === 'settings' || def.container === 'codex') {
    if (config.hooks === undefined) config.hooks = {};
    return config.hooks;
  }
  return config;
}

function migrateCodexRootEvents(config, def) {
  let changed = false;
  const presentEvents = def.registrations.filter(({ event }) =>
    Object.prototype.hasOwnProperty.call(config, event),
  );
  if (!presentEvents.length) return false;

  if (config.hooks === undefined) {
    config.hooks = {};
    changed = true;
  }

  for (const { event } of presentEvents) {
    const rootValue = config[event];
    const rootItems =
      rootValue === undefined
        ? []
        : Array.isArray(rootValue)
          ? rootValue
          : [rootValue];

    let target = config.hooks[event];
    if (target === undefined) {
      target = [];
    } else if (!Array.isArray(target)) {
      target = [target];
    }

    const seen = new Set(target.map((item) => JSON.stringify(item)));
    for (const item of rootItems) {
      const serialized = JSON.stringify(item);
      if (seen.has(serialized)) continue;
      seen.add(serialized);
      target.push(item);
    }

    config.hooks[event] = target;
    delete config[event];
    changed = true;
  }

  return changed;
}

function addRegistrations(config, def) {
  let changed = false;
  if (def.container === 'codex') {
    changed = migrateCodexRootEvents(config, def) || changed;
  }
  const container = containerFor(config, def);

  for (const { event, command, agent, stage } of def.registrations) {
    let list = container[event];
    if (list === undefined) {
      list = [];
      container[event] = list;
    } else if (!Array.isArray(list)) {
      list = [list];
      container[event] = list;
    }

    const existing = findAgtiveHookEntry(list, agent, stage);
    if (existing) {
      if (existing.command === command) continue;
      // Replace a legacy bare `agtive hook <agent> <stage>` command with the
      // current absolute-path command in place, without adding a duplicate.
      if (typeof existing.item.command === 'string') {
        existing.item.command = command;
      } else if (Array.isArray(existing.item.hooks)) {
        const hook = existing.item.hooks.find(
          (h) =>
            isPlainObject(h) && isAgtiveHookFor(h.command, agent, stage),
        );
        if (hook) hook.command = command;
      }
      changed = true;
      continue;
    }

    list.push({
      hooks: [
        {
          type: 'command',
          command,
        },
      ],
    });
    changed = true;
  }

  return changed;
}

function filterAgtiveHooks(list) {
  let removed = false;
  const kept = [];

  for (const item of list) {
    if (!isPlainObject(item)) {
      kept.push(item);
      continue;
    }

    if (
      typeof item.command === 'string' &&
      isAgtiveHookCommand(item.command) &&
      !Array.isArray(item.hooks)
    ) {
      removed = true;
      continue;
    }

    if (Array.isArray(item.hooks)) {
      const remainingHooks = [];
      for (const hook of item.hooks) {
        if (
          isPlainObject(hook) &&
          isAgtiveHookCommand(hook.command)
        ) {
          removed = true;
          continue;
        }
        remainingHooks.push(hook);
      }

      if (remainingHooks.length === 0 && item.hooks.length > 0) {
        continue;
      }

      if (remainingHooks.length !== item.hooks.length) {
        kept.push({ ...item, hooks: remainingHooks });
      } else {
        kept.push(item);
      }
      continue;
    }

    kept.push(item);
  }

  return { kept, removed };
}

function removeRegistrations(config, def) {
  let changed = false;
  const containers = [];

  if (def.container === 'codex') {
    changed = migrateCodexRootEvents(config, def) || changed;
  }

  if (isPlainObject(config.hooks)) {
    containers.push(config.hooks);
  }

  for (const container of containers) {
    for (const key of Object.keys(container)) {
      if (!Array.isArray(container[key])) continue;
      const { kept, removed } = filterAgtiveHooks(container[key]);
      if (!removed) continue;
      changed = true;
      if (kept.length > 0) {
        container[key] = kept;
      } else {
        delete container[key];
      }
    }
  }

  if (
    def.container === 'settings' &&
    isPlainObject(config.hooks) &&
    Object.keys(config.hooks).length === 0
  ) {
    delete config.hooks;
  }
  if (
    def.container === 'codex' &&
    isPlainObject(config.hooks) &&
    Object.keys(config.hooks).length === 0
  ) {
    delete config.hooks;
  }

  return changed;
}

async function readOptionalFile(filePath) {
  try {
    return await fs.readFile(filePath, 'utf8');
  } catch (error) {
    if (error && error.code === 'ENOENT') return null;
    throw error;
  }
}

async function removeEmptyDirectory(dirPath) {
  try {
    await fs.rmdir(dirPath);
    return true;
  } catch (error) {
    if (
      error &&
      (error.code === 'ENOENT' ||
        error.code === 'ENOTEMPTY' ||
        error.code === 'EEXIST')
    ) {
      return false;
    }
    throw error;
  }
}

async function initKiloPlugin({
  global = false,
  remove = false,
  cwd = process.cwd(),
  home = os.homedir(),
  env = process.env,
} = {}) {
  const filePath = resolveKiloPluginPath({ global, cwd, home, env });
  const existing = await readOptionalFile(filePath);

  if (remove) {
    if (existing === null) {
      return {
        agent: 'kilo',
        filePath,
        changed: false,
        missing: true,
      };
    }
    if (!isAgtiveKiloPlugin(existing)) {
      return {
        agent: 'kilo',
        filePath,
        changed: false,
        missing: false,
        preserved: true,
      };
    }
    await fs.rm(filePath, { force: true });
    await removeEmptyDirectory(path.dirname(filePath));
    if (!global) {
      await removeEmptyDirectory(path.dirname(path.dirname(filePath)));
    }
    return {
      agent: 'kilo',
      filePath,
      changed: true,
      missing: false,
    };
  }

  if (existing !== null && !isAgtiveKiloPlugin(existing)) {
    throw new Error(
      `Refusing to overwrite non-agtive Kilo plugin at ${filePath}`,
    );
  }

  const content = buildKiloPlugin();
  const changed = existing !== content;
  if (changed) await writeFileAtomic(filePath, content);
  return {
    agent: 'kilo',
    filePath,
    changed,
    missing: false,
  };
}

const COPILOT_EVENT_STAGES = [
  ['userPromptSubmitted', 'prompt'],
  ['agentStop', 'response'],
];

async function initCopilot({
  global = false,
  remove = false,
  cwd = process.cwd(),
  home = os.homedir(),
  env = process.env,
} = {}) {
  const root = global ? home : cwd;
  const directory = global ? '.copilot' : path.join('.github', 'copilot');
  const filePath = path.join(root, directory, 'settings.json');

  if (remove) {
    let exists = true;
    try {
      await fs.access(filePath);
    } catch (error) {
      if (error && error.code === 'ENOENT') {
        return {
          agent: 'copilot',
          filePath,
          changed: false,
          missing: true,
        };
      }
      throw error;
    }
    const config = await readJsonConfig(filePath);
    let changed = false;
    if (isPlainObject(config.hooks)) {
      for (const key of Object.keys(config.hooks)) {
        if (!Array.isArray(config.hooks[key])) continue;
        const { kept, removed } = filterAgtiveHooks(config.hooks[key]);
        if (!removed) continue;
        changed = true;
        if (kept.length > 0) {
          config.hooks[key] = kept;
        } else {
          delete config.hooks[key];
        }
      }
      if (isPlainObject(config.hooks) && Object.keys(config.hooks).length === 0) {
        delete config.hooks;
      }
    }
    if (changed) await writeJsonConfig(filePath, config);
    return {
      agent: 'copilot',
      filePath,
      changed,
      missing: false,
    };
  }

  const config = await readJsonConfig(filePath);
  validateHooksShape(config, filePath);

  const hooks = isPlainObject(config.hooks) ? config.hooks : {};
  config.hooks = hooks;
  if (typeof config.version !== 'number' || config.version !== 1) {
    config.version = 1;
  }

  let changed = false;
  for (const [event, stage] of COPILOT_EVENT_STAGES) {
    let list = hooks[event];
    if (list === undefined) {
      list = [];
      hooks[event] = list;
    } else if (!Array.isArray(list)) {
      list = [list];
      hooks[event] = list;
    }
    const command = buildHookCommand('copilot', stage);
    if (
      list.some(
        (entry) => isPlainObject(entry) && entry.command === command,
      )
    ) {
      continue;
    }
    list.push({ type: 'command', command });
    changed = true;
  }

  if (changed) await writeJsonConfig(filePath, config);
  return {
    agent: 'copilot',
    filePath,
    changed,
    missing: false,
  };
}

export async function initConfigs({
  agent = null,
  all = false,
  global = false,
  remove = false,
  cwd = process.cwd(),
  home = os.homedir(),
  env = process.env,
} = {}) {
  const agents = resolveInitAgents({ agent, all });
  const results = [];

  for (const name of agents) {
    if (name === 'kilo') {
      results.push(
        await initKiloPlugin({ global, remove, cwd, home, env }),
      );
      continue;
    }

    if (name === 'copilot') {
      results.push(
        await initCopilot({ global, remove, cwd, home, env }),
      );
      continue;
    }

    const def = AGENT_DEFS[name];
    const filePath = configFileFor(name, { global, cwd, home });

    if (remove) {
      let exists = true;
      try {
        await fs.access(filePath);
      } catch (error) {
        if (error && error.code === 'ENOENT') exists = false;
        else throw error;
      }
      if (!exists) {
        results.push({ agent: name, filePath, changed: false, missing: true });
        continue;
      }
      const config = await readJsonConfig(filePath);
      validateHooksShape(config, filePath);
      const changed = removeRegistrations(config, def);
      if (changed) await writeJsonConfig(filePath, config);
      results.push({ agent: name, filePath, changed, missing: false });
      continue;
    }

    const config = await readJsonConfig(filePath);
    validateHooksShape(config, filePath);
    const changed = addRegistrations(config, def);
    if (changed) await writeJsonConfig(filePath, config);
    results.push({ agent: name, filePath, changed, missing: false });
  }

  return results;
}
