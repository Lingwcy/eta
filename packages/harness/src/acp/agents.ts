import { stripVTControlCharacters } from "node:util";
import type { HarnessModelSpec } from "../types.ts";
import { DIALECTS } from "./dialects.ts";
import { modelSpec, thinkingLevels } from "./options.ts";
import { record, string, type Fields } from "./peer.ts";
import type { AcpAgentSpec } from "./spec.ts";

/** `opencode models --verbose`: a `provider/model` line, then the model's indented JSON. */
export function parseOpenCodeModels(stdout: string): HarnessModelSpec[] {
  const models = new Map<string, HarnessModelSpec>();
  const lines = stdout.split(/\r?\n/);
  for (let index = 0; index < lines.length; index++) {
    // MiMo Code appends the context window: `<id> — window 1M`.
    const id = lines[index]!.split(" — ")[0]!.trim();
    if (!/^[^\s/{]+\/\S+$/.test(id) || models.has(id)) continue;
    let meta: Fields | undefined;
    if (lines[index + 1]?.startsWith("{")) {
      const start = index + 1;
      let end = start;
      while (end < lines.length && !/^(\{\s*)?\}\s*$/.test(lines[end]!)) end++;
      index = end;
      try {
        meta = record(JSON.parse(lines.slice(start, end + 1).join("\n")));
      } catch {
        // The ID alone is enough to run the model.
      }
    }
    const context = record(meta?.limit)?.context;
    const name = string(meta?.name);
    models.set(
      id,
      modelSpec(
        id,
        name ? `${id.slice(0, id.indexOf("/"))}/${name}` : id,
        thinkingLevels(Object.keys(record(meta?.variants) ?? {})),
        typeof context === "number" && Number.isSafeInteger(context) && context > 0
          ? context
          : undefined,
      ),
    );
  }
  return [...models.values()];
}

/** `kiro-cli chat --list-models --format json`. */
export function parseKiroModels(stdout: string): HarnessModelSpec[] {
  let listed: unknown;
  try {
    listed = record(JSON.parse(stdout))?.models;
  } catch {
    return [];
  }
  if (!Array.isArray(listed)) return [];
  return listed.flatMap((item) => {
    const id = string(record(item)?.model_id);
    if (!id) return [];
    // "auto" picks a model per prompt and has no effort of its own.
    return [modelSpec(id, id, id === "auto" ? [] : ["low", "medium", "high", "xhigh", "max"])];
  });
}

const OPENCODE_LISTING = { args: ["models", "--verbose"], parse: parseOpenCodeModels };

/**
 * `Display Name (model-id)` rows, or bare IDs. A row cut off with an ellipsis names no usable model,
 * and prose or flags in the output are messages from the CLI.
 */
export function parseModelRows(stdout: string): HarnessModelSpec[] {
  const models = new Map<string, HarnessModelSpec>();
  for (const line of stripVTControlCharacters(stdout).split(/\r?\n/)) {
    const row = line.trim();
    if (!row || row === "MODEL" || /^-+$/.test(row)) continue;
    const named = /^(.*\S)\s+\(([^()\s]+)\)$/.exec(row);
    const id = named?.[2] ?? row;
    if (/\s|^-|…$/.test(id) || (!named && /[:.,;]$/.test(id)) || models.has(id)) continue;
    models.set(id, modelSpec(id, named?.[1]?.trim() ?? id));
  }
  return [...models.values()];
}

/**
 * ACP agents besides Antigravity. Commands, version floors, install directories and mode names follow
 * Orca's launch specs (MIT, see antigravity/NOTICE.md).
 */
export const ACP_AGENTS: readonly AcpAgentSpec[] = [
  {
    id: "gemini",
    name: "Gemini CLI",
    command: "gemini",
    args: () => ["--acp", "--approval-mode", "default"],
    env: { NO_BROWSER: "true" },
    minVersion: "0.68.0",
    login: "gemini",
  },
  {
    id: "copilot",
    name: "GitHub Copilot",
    command: "copilot",
    args: () => ["--acp"],
    // Either variable would approve requests before Eta sees them.
    env: { COPILOT_ALLOW_ALL: undefined, COPILOT_ASSISTED_APPROVAL: undefined },
    minVersion: "1.0.88",
    dialect: DIALECTS.forms,
    login: "copilot login",
    settings: { allow_all: "off" },
    modes: {
      plan: "https://agentclientprotocol.com/protocol/session-modes#plan",
      ask: "https://agentclientprotocol.com/protocol/session-modes#agent",
    },
  },
  {
    id: "cursor",
    name: "Cursor",
    command: "cursor-agent",
    args: () => ["--disable-auto-update", "acp"],
    login: "cursor-agent login",
    dialect: DIALECTS.cursor,
  },
  {
    id: "opencode-cli",
    name: "OpenCode",
    command: "opencode",
    directories: [".opencode/bin"],
    args: () => ["acp"],
    env: { OPENCODE_CLIENT: "acp", OPENCODE_ENABLE_QUESTION_TOOL: "false" },
    minVersion: "1.18.31",
    login: "opencode auth login",
    listing: OPENCODE_LISTING,
    dialect: DIALECTS.openCode,
    modes: { plan: "plan", ask: "build" },
  },
  {
    id: "kilo",
    name: "Kilo Code",
    command: "kilo",
    directories: [".kilo/bin"],
    args: () => ["acp"],
    env: { KILO_ENABLE_QUESTION_TOOL: "false" },
    login: "kilo auth login",
    listing: OPENCODE_LISTING,
    dialect: DIALECTS.openCode,
    modes: { plan: "plan", ask: "code" },
  },
  {
    id: "mimo-code",
    name: "MiMo Code",
    command: "mimo",
    directories: [".mimocode/bin"],
    args: () => ["acp"],
    env: { MIMOCODE_ENABLE_QUESTION_TOOL: "false" },
    login: "mimo auth login",
    listing: OPENCODE_LISTING,
    dialect: DIALECTS.openCode,
  },
  {
    id: "grok",
    name: "Grok",
    command: "grok",
    directories: [".grok/bin"],
    args: ({ full }) => ["agent", ...(full ? ["--always-approve"] : []), "stdio"],
    login: "grok login",
    authMethod: () => (process.env.XAI_API_KEY ? "xai.api_key" : "cached_token"),
    dialect: DIALECTS.grok,
  },
  {
    id: "hermes",
    name: "Hermes",
    command: "hermes",
    args: () => ["acp"],
    minVersion: "0.23.0",
    versionArgs: ["acp", "--version"],
    login: "hermes model",
    dialect: DIALECTS.hermes,
    modes: { ask: "ask", edit: "workspace_session", full: "session" },
  },
  {
    id: "kimi",
    name: "Kimi Code",
    command: "kimi",
    directories: [".kimi-code/bin"],
    args: () => ["acp"],
    env: { KIMI_CODE_NO_AUTO_UPDATE: "1" },
    minVersion: "2.5.0",
    login: "kimi login",
    modes: { ask: "default", full: "auto" },
  },
  {
    id: "qwen-code",
    name: "Qwen Code",
    command: "qwen",
    args: () => ["--acp"],
    minVersion: "0.16.0",
    login: "qwen",
    dialect: DIALECTS.qwen,
    modes: { plan: "plan", ask: "default", edit: "auto-edit", full: "yolo" },
  },
  {
    id: "kiro",
    name: "Kiro",
    command: "kiro-cli",
    args: () => ["acp", "--agent-engine", "v3", "--auth-method", "cli"],
    minVersion: "3.1.0",
    login: "kiro-cli login",
    listing: { args: ["chat", "--list-models", "--format", "json"], parse: parseKiroModels },
  },
  {
    id: "goose",
    name: "Goose",
    command: "goose",
    args: () => ["acp"],
    minVersion: "1.42.0",
    login: "goose configure",
    modes: { ask: "approve", full: "auto" },
  },
  {
    id: "droid",
    name: "Factory Droid",
    command: "droid",
    args: () => ["exec", "--output-format", "acp"],
    env: { DROID_DISABLE_AUTO_UPDATE: "true", FACTORY_DROID_AUTO_UPDATE_ENABLED: "false" },
    minVersion: "0.236.0",
    login: "droid",
    modes: { ask: "normal", full: "auto-high" },
  },
  {
    id: "auggie",
    name: "Auggie",
    command: "auggie",
    args: () => ["--acp"],
    minVersion: "1.2.0",
    login: "auggie auth login --headless",
  },
  {
    id: "cline",
    name: "Cline",
    command: "cline",
    args: () => ["--acp"],
    env: { CLINE_SESSION_BACKEND_MODE: "local" },
    minVersion: "3.0.66",
    login: "cline auth",
  },
  {
    id: "devin",
    name: "Devin",
    command: "devin",
    args: () => ["acp", "--process-model", "in-process"],
    minVersion: "3000.14.30821",
    dialect: DIALECTS.forms,
    login: "devin auth login",
    // Devin's own "ask" cannot edit at all.
    modes: { plan: "ask", edit: "accept-edits", full: "bypass" },
  },
  {
    id: "codebuddy",
    name: "CodeBuddy",
    command: "codebuddy",
    args: () => ["--acp"],
    minVersion: "2.121.0",
    login: "codebuddy",
    modes: { ask: "default", edit: "acceptEdits", full: "fullAccess" },
  },
  {
    id: "qoder-cn",
    name: "Qoder CN",
    command: "qoderclicn",
    args: () => ["--acp"],
    login: "qoderclicn",
    listing: { args: ["--list-models"], parse: parseModelRows },
  },
  {
    id: "minimax-code",
    name: "MiniMax Code",
    command: "mcode",
    directories: [".minimax-code/bin"],
    args: () => ["acp"],
    minVersion: "0.8.5",
    login: "mcode login",
    modes: { ask: "default", full: "bypassPermissions" },
  },
  {
    id: "omp",
    name: "Oh My Pi",
    command: "omp",
    args: () => ["acp"],
    env: { PI_NO_PTY: "1" },
    minVersion: "17.0.5",
    login: "omp",
    dialect: DIALECTS.omp,
  },
];
