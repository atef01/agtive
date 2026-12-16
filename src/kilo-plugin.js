import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const KILO_PLUGIN_MARKER = 'agtive-kilo-plugin-v1';

const AGTIVE_SCRIPT_PATH = fileURLToPath(
  new URL('../bin/agtive.js', import.meta.url),
);

export function resolveKiloPluginPath({
  global = false,
  cwd = process.cwd(),
  home = '',
  env = process.env,
} = {}) {
  if (global) {
    const configRoot =
      typeof env.XDG_CONFIG_HOME === 'string' && env.XDG_CONFIG_HOME.trim()
        ? env.XDG_CONFIG_HOME
        : path.join(home, '.config');
    return path.join(configRoot, 'kilo', 'plugin', 'agtive.js');
  }
  return path.join(cwd, '.kilo', 'plugin', 'agtive.js');
}

export function isAgtiveKiloPlugin(content) {
  return (
    typeof content === 'string' && content.includes(KILO_PLUGIN_MARKER)
  );
}

export function buildKiloPlugin({
  nodePath = process.execPath,
  scriptPath = AGTIVE_SCRIPT_PATH,
} = {}) {
  return `import { execFileSync } from "node:child_process";

const AGTIVE_GENERATED_MARKER = ${JSON.stringify(KILO_PLUGIN_MARKER)};
const AGTIVE_NODE = ${JSON.stringify(nodePath)};
const AGTIVE_SCRIPT = ${JSON.stringify(scriptPath)};
const MAX_TRACKED_SESSIONS = 50;

function invoke(stage, payload) {
  try {
    execFileSync(AGTIVE_NODE, [AGTIVE_SCRIPT, "hook", "kilo", stage], {
      input: JSON.stringify(payload),
      encoding: "utf8",
      stdio: ["pipe", "ignore", "ignore"],
      timeout: 10000,
    });
  } catch {
    return;
  }
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function extractPartsText(parts) {
  if (!Array.isArray(parts)) return "";
  const texts = [];
  for (const part of parts) {
    if (!isPlainObject(part)) continue;
    if (part.type !== "text") continue;
    if (part.ignored || part.synthetic) continue;
    if (typeof part.text !== "string") continue;
    if (!part.text.trim()) continue;
    texts.push(part.text);
  }
  return texts.join("\\n");
}

function createSession() {
  return { pending: true, assistantIds: new Set(), parts: new Map() };
}

function touchSession(sessions, sessionId) {
  sessions.delete(sessionId);
  const entry = createSession();
  sessions.set(sessionId, entry);
  while (sessions.size > MAX_TRACKED_SESSIONS) {
    const oldest = sessions.keys().next().value;
    if (oldest === undefined) break;
    sessions.delete(oldest);
  }
  return entry;
}

function refreshSession(sessions, sessionId) {
  const entry = sessions.get(sessionId);
  if (!entry) return null;
  sessions.delete(sessionId);
  sessions.set(sessionId, entry);
  return entry;
}

function extractAccumulated(entry) {
  const texts = [];
  for (const part of entry.parts.values()) {
    if (part.ignored || part.synthetic) continue;
    if (typeof part.text !== "string") continue;
    if (!part.text.trim()) continue;
    texts.push(part.text);
  }
  return texts.join("\\n\\n");
}

function toMessages(result) {
  if (Array.isArray(result)) return result;
  if (isPlainObject(result) && Array.isArray(result.data)) return result.data;
  return [];
}

function extractLatestAssistantTurn(result) {
  const messages = toMessages(result);
  if (!messages.length) return "";
  let lastUserIndex = -1;
  for (let index = 0; index < messages.length; index += 1) {
    if (messages[index]?.info?.role === "user") lastUserIndex = index;
  }
  const texts = [];
  if (lastUserIndex >= 0) {
    for (let index = lastUserIndex + 1; index < messages.length; index += 1) {
      const message = messages[index];
      if (message?.info?.role !== "assistant") continue;
      const text = extractPartsText(message.parts);
      if (text.trim()) texts.push(text);
    }
  }
  if (texts.length) return texts.join("\\n\\n");
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.info?.role !== "assistant") continue;
    const text = extractPartsText(message.parts);
    if (text.trim()) return text;
  }
  return "";
}

function sessionIdFrom(input, output) {
  const candidates = [
    input?.sessionID,
    input?.sessionId,
    output?.message?.sessionID,
    output?.parts?.[0]?.sessionID,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate) return candidate;
  }
  return "";
}

const server = async ({ client, directory }) => {
  const sessions = new Map();
  const cwd =
    typeof directory === "string" && directory ? directory : process.cwd();

  return {
    "chat.message": async (input, output) => {
      try {
        const sessionId = sessionIdFrom(input, output);
        if (!sessionId) return;
        const prompt = extractPartsText(output?.parts);
        if (!prompt.trim()) return;
        touchSession(sessions, sessionId);
        invoke("prompt", {
          session_id: sessionId,
          cwd,
          prompt,
        });
      } catch {
        return;
      }
    },
    event: async ({ event }) => {
      try {
        if (!isPlainObject(event)) return;
        const props = isPlainObject(event.properties)
          ? event.properties
          : {};
        if (event.type === "message.updated") {
          const sessionId = props.sessionID ?? props.info?.sessionID;
          if (!sessionId) return;
          const entry = refreshSession(sessions, sessionId);
          if (!entry) return;
          if (props.info?.role === "assistant" && props.info?.id) {
            entry.assistantIds.add(props.info.id);
          }
          return;
        }
        if (event.type === "message.part.updated") {
          const part = props.part;
          if (!isPlainObject(part)) return;
          const sessionId = part.sessionID ?? props.sessionID;
          if (!sessionId) return;
          const entry = refreshSession(sessions, sessionId);
          if (!entry) return;
          const partId = part.id ?? part.partID ?? props.partID;
          if (
            part.type !== "text" ||
            !partId ||
            !part.messageID ||
            !entry.assistantIds.has(part.messageID)
          ) {
            return;
          }
          entry.parts.set(partId, {
            messageId: part.messageID,
            text: typeof part.text === "string" ? part.text : "",
            ignored: Boolean(part.ignored),
            synthetic: Boolean(part.synthetic),
          });
          return;
        }
        if (event.type === "message.part.delta") {
          const sessionId = props.sessionID ?? props.part?.sessionID;
          const messageId = props.messageID ?? props.part?.messageID;
          const partId = props.partID ?? props.part?.id;
          const delta =
            typeof props.delta === "string"
              ? props.delta
              : typeof props.text === "string"
                ? props.text
                : "";
          if (!sessionId || !messageId || !partId || !delta) return;
          const entry = refreshSession(sessions, sessionId);
          if (!entry || !entry.assistantIds.has(messageId)) return;
          const existing = entry.parts.get(partId);
          if (existing) {
            existing.text += delta;
            existing.messageId = messageId;
            entry.parts.set(partId, existing);
          } else {
            entry.parts.set(partId, {
              messageId,
              text: delta,
              ignored: false,
              synthetic: false,
            });
          }
          return;
        }
        if (event.type === "session.idle") {
          const sessionId = props.sessionID ?? props.sessionId;
          if (!sessionId) return;
          const entry = sessions.get(sessionId);
          if (!entry?.pending) return;
          sessions.delete(sessionId);
          let response = "";
          try {
            const result = await client.session.messages(
              { sessionID: sessionId, directory: cwd, limit: 100 },
              { throwOnError: true },
            );
            response = extractLatestAssistantTurn(result);
          } catch {
            response = "";
          }
          if (!response.trim()) response = extractAccumulated(entry);
          invoke("response", {
            session_id: sessionId,
            cwd,
            response,
          });
        }
      } catch {
        return;
      }
    },
  };
};

export { AGTIVE_GENERATED_MARKER };
export default { id: "agtive", server };
`;
}
