import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const AGENT_ORDER = ['gemini', 'codex', 'claude'];

const AGENT_DEFS = {
  gemini: {
    directory: '.gemini',
    fileName: 'settings.json',
    container: 'settings',
    registrations: [
      { event: 'BeforeAgent', command: 'agtive hook gemini prompt' },
      { event: 'AfterAgent', command: 'agtive hook gemini response' },
    ],
  },
  codex: {
    directory: '.codex',
    fileName: 'hooks.json',
    container: 'codex',
    registrations: [
      { event: 'UserPromptSubmit', command: 'agtive hook codex prompt' },
      { event: 'Stop', command: 'agtive hook codex response' },
    ],
  },
  claude: {
    directory: '.claude',
    fileName: 'settings.json',
    container: 'settings',
    registrations: [
      { event: 'UserPromptSubmit', command: 'agtive hook claude prompt' },
      { event: 'Stop', command: 'agtive hook claude response' },
    ],
  },
};

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isAgtiveHookCommand(command) {
  return typeof command === 'string' && /\bagtive\s+hook\s+/.test(command);
}

function valueContainsCommand(value, command) {
  if (Array.isArray(value)) {
    return value.some((item) => valueContainsCommand(item, command));
  }
  if (isPlainObject(value)) {
    if (value.command === command) return true;
    return Object.values(value).some((item) =>
      valueContainsCommand(item, command),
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
  if (!AGENT_ORDER.includes(agent)) {
    throw new Error(
      `Unsupported agent "${agent}". Expected gemini, codex, claude, or all.`,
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
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(
    filePath,
    `${JSON.stringify(config, null, 2)}\n`,
    'utf8',
  );
}

function containerFor(config, def) {
  if (def.container === 'settings' || def.container === 'codex') {
    if (!isPlainObject(config.hooks)) config.hooks = {};
    return config.hooks;
  }
  return config;
}

function migrateCodexRootEvents(config, def) {
  let changed = false;

  if (!isPlainObject(config.hooks)) {
    config.hooks = {};
    changed = true;
  }

  for (const { event } of def.registrations) {
    if (!Object.prototype.hasOwnProperty.call(config, event)) continue;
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

  for (const { event, command } of def.registrations) {
    let list = container[event];
    if (list === undefined) {
      list = [];
      container[event] = list;
    } else if (!Array.isArray(list)) {
      list = [list];
      container[event] = list;
    }

    if (valueContainsCommand(list, command)) continue;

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

export async function initConfigs({
  agent = null,
  all = false,
  global = false,
  remove = false,
  cwd = process.cwd(),
  home = os.homedir(),
} = {}) {
  const agents = resolveInitAgents({ agent, all });
  const results = [];

  for (const name of agents) {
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
      const changed = removeRegistrations(config, def);
      if (changed) await writeJsonConfig(filePath, config);
      results.push({ agent: name, filePath, changed, missing: false });
      continue;
    }

    const config = await readJsonConfig(filePath);
    const changed = addRegistrations(config, def);
    if (changed) await writeJsonConfig(filePath, config);
    results.push({ agent: name, filePath, changed, missing: false });
  }

  return results;
}
