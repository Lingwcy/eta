import type { HarnessToolCallUpdate } from "../types.ts";
import {
  antigravityLaunch,
  antigravityToolOwner,
  contentText,
  grokSubagentReport,
  type ChildReport,
} from "./children.ts";
import {
  antigravityQuestion,
  cursorQuestion,
  grokQuestion,
  permissionQuestion,
  type AcpQuestion,
} from "./questions.ts";
import { AcpAgentError, objects, record, string, type Fields } from "./peer.ts";

/** Where one agent departs from plain ACP. Everything is optional; most agents need little. */
export interface AcpDialect {
  readonly clientCapabilities?: Fields;
  /** Children reported in the agent's own update kinds. */
  readonly child?: (update: Fields) => ChildReport | undefined;
  /** The child that owns a tool call sent on the root session. */
  readonly toolOwner?: (rootId: string, toolCallId: string) => string | undefined;
  /** Rewrites a tool call onto the shared rawInput/rawOutput fields. */
  readonly tool?: (update: Fields) => Fields;
  /** Fixed answers to requests that need no decision. */
  readonly settle?: (method: string, params: Fields) => Fields | undefined;
  /** The name of the child a call starts, so that both show as one step. */
  readonly launch?: (tool: HarnessToolCallUpdate) => string | undefined;
  /** Requests that are questions for the user; never answered on their behalf. */
  readonly question?: (method: string, params: Fields) => AcpQuestion | undefined;
  /** A reply chunk that is the agent's own failure notice, as the failure to report. */
  readonly failureNotice?: (text: string) => string | undefined;
  /** Better words for a rejected prompt. */
  readonly promptError?: (error: AcpAgentError) => string | undefined;
  /** The agent can no longer continue the saved session. */
  readonly sessionLost?: (words: string) => boolean;
}

/** The saved conversation is gone; only a new one can continue the chat. */
export class SessionLostError extends Error {}

const SESSION_LOST =
  /\b(?:session|conversation)\b[^\n]{0,120}\bnot found\b|\b(?:unknown|unsupported acp|no such) session\b|\bno (?:session|conversation) found\b/i;

/** Whether a failure notice inside a reply says the same. */
export function isLostNotice(dialect: AcpDialect, text: string): boolean {
  return dialect.sessionLost?.(text) === true;
}

export function isSessionLost(dialect: AcpDialect, error: unknown): boolean {
  if (!(error instanceof AcpAgentError)) return false;
  return [error.message, error.detail].some(
    (words) => SESSION_LOST.test(words) || dialect.sessionLost?.(words) === true,
  );
}

/** Only refusals the agent makes before starting work; anything else may already have had effects. */
export function isBusy(error: unknown): boolean {
  if (!(error instanceof AcpAgentError)) return false;
  const data = record(error.data);
  return (
    data?.reason === "session_busy" ||
    error.message === "session_busy" ||
    ["ServerUnavailable", "CatalogNotReady"].includes(String(data?.errorName)) ||
    /\bwhen the session is idle\b/i.test(error.message)
  );
}

export function isAuthRequired(error: unknown): boolean {
  return (
    error instanceof AcpAgentError &&
    (error.code === -32000 ||
      error.code === 401 ||
      /\bauthentication required\b|\bnot (?:logged|signed) in\b|^No API key found for /i.test(
        error.detail,
      ))
  );
}

// --- Antigravity ---

const WARNING = /^\r?\n\u26a0 ([\s\S]*?)\r?\n$/;
const AGY_FAILURE =
  /^(?:agent executor error|failed to construct executor|request failed (?:\(code \d{3}\)|with (?:status \d{3}|empty body))|There was a network issue connecting to the server|(?:CANCELLED|UNKNOWN|INVALID_ARGUMENT|DEADLINE_EXCEEDED|NOT_FOUND|ALREADY_EXISTS|PERMISSION_DENIED|RESOURCE_EXHAUSTED|FAILED_PRECONDITION|ABORTED|OUT_OF_RANGE|UNIMPLEMENTED|INTERNAL|UNAVAILABLE|DATA_LOSS|UNAUTHENTICATED) \(code \d+\))/;
const AGY_QUOTA =
  /^(?:(?:Individual|Third-party|Weekly) quota reached|(?:5-hour|Weekly) (?:third-party )?(?:(?:usage|quota) )?limit reached|(?:Third-party (?:usage|quota)|Usage|Quota) limit reached|You have exhausted your (?:quota|capacity) on this model|Your organization's prepaid balance is insufficient|Your usage limit has been reached|Your AI credits balance is too low to continue)\b/;
const AGY_BARE_FAILURE =
  /^(?:API key not valid\. Please pass a valid API key\.|Agent execution error: failed to create Gemini client: |Agent connection was lost and could not be re-established: )/;
const AGY_API_ERROR = /Error (\d{3}), Message: ([^\n]*?), Status: ([A-Z_]+)/;
const AGY_LOST =
  /Failed to rebuild agent: |plan model not specified|\bunknown model key MODEL_PLACEHOLDER_|request inline media budget exceeded|Corrupted thought signature/;
const MAX_NOTICE = 16_384;

function antigravityWords(words: string): string {
  if (/\bVALIDATION_REQUIRED\b/.test(words))
    return "Google asks this account to verify itself. Run `agy` in a terminal and follow its instructions.";
  if (/request inline media budget exceeded/.test(words))
    return "The images or videos already in this chat exceed Antigravity's limit for one request. Send your message again to continue in a new conversation without them.";
  if (AGY_LOST.test(words))
    return "Antigravity can no longer continue its saved conversation. Send your message again to continue in a new one.";
  const api = AGY_API_ERROR.exec(words);
  return api?.[2]?.trim() ? `Google returned an error: ${api[2].trim()}` : words;
}

/** Agents offer their question tool only to clients that can show a form. */
const FORMS = { elicitation: { form: {} } };

const antigravity: AcpDialect = {
  toolOwner: antigravityToolOwner,
  // Without forms agy sends its questions as permissions, which cannot carry typed text.
  clientCapabilities: FORMS,
  question: antigravityQuestion,
  launch: antigravityLaunch,
  // agy ends such a turn normally, with the failure as its only reply. Its own warnings are framed by
  // newlines; the same words inside a longer reply are the model's.
  failureNotice: (text) => {
    if (text.length > MAX_NOTICE) return;
    const framed = WARNING.exec(text)?.[1];
    if (framed && !/\n\s*\n/.test(framed) && (AGY_FAILURE.test(framed) || AGY_QUOTA.test(framed)))
      return antigravityWords(framed);
    const line = text.trim();
    if (AGY_BARE_FAILURE.test(line)) return antigravityWords(line);
    const quota = /^\u26a0 ([^\n]+)$/.exec(line)?.[1];
    return quota && AGY_QUOTA.test(quota) ? quota : undefined;
  },
  promptError: (error) => {
    const words = antigravityWords(error.detail);
    if (words !== error.detail) return words;
    const body = /^Cloud Code Assist API error \(\d{3}\):\s*([\s\S]*)$/.exec(error.detail)?.[1];
    if (!body) return;
    try {
      return string(record(record(JSON.parse(body))?.error)?.message);
    } catch {
      return;
    }
  },
  sessionLost: (words) => AGY_LOST.test(words),
};

// --- Others ---

/** OpenCode keeps a command's output and exit code in `metadata`. */
function openCodeTool(update: Fields): Fields {
  const raw = record(update.rawOutput);
  const metadata = record(raw?.metadata);
  if (!raw || !metadata) return update;
  const stdout = raw.stdout ?? raw.output ?? metadata.output;
  return {
    ...update,
    rawOutput: {
      ...raw,
      ...(typeof stdout === "string" ? { stdout } : {}),
      ...(typeof metadata.exit === "number" ? { exitCode: metadata.exit } : {}),
    },
  };
}

const openCode: AcpDialect = {
  clientCapabilities: { ...FORMS, _meta: { "opencode/child-session-updates": true } },
  tool: openCodeTool,
};

const TERMINAL_RESULT =
  /^terminal result\n(?:- \*\*output:\*\* ([\s\S]*?)\n)?- \*\*exit_code:\*\* (-?\d+)(?:\n- \*\*(?:approval|error):\*\* [^\n]*)*$/;

/** Hermes sends no arguments: a command is in its `$ …` preview, a target in the title. */
function hermesTool(update: Fields): Fields {
  const title = /^([a-z][a-z0-9_]*)(?::\s+([\s\S]+)|$)/.exec(string(update.title) ?? "");
  const named = title && !update.name ? { ...update, name: title[1] } : update;
  const text = contentText(update.content);
  const result = TERMINAL_RESULT.exec(text);
  if (result)
    return {
      ...named,
      rawOutput: { stdout: result[1] ?? "", exitCode: Number(result[2]) },
      content: undefined,
    };
  if (update.rawInput !== undefined) return named;
  const command = update.kind === "execute" ? /^\$ ([\s\S]+)$/.exec(text)?.[1] : undefined;
  if (command) return { ...named, rawInput: { command }, content: undefined };
  return title?.[2] && !objects(update.locations).length
    ? { ...named, rawInput: { description: title[2] } }
    : named;
}

const HERMES_NO_PROVIDER = /^(?:\u26a0\ufe0f )?Hermes is not connected to any AI provider yet\./;

const hermes: AcpDialect = {
  clientCapabilities: { subagents: {} },
  tool: hermesTool,
  question: (method, params) =>
    method === "session/request_permission" &&
    /^(?:clarify|model-confirm)-/.test(String(record(params.toolCall)?.toolCallId))
      ? permissionQuestion(params)
      : undefined,
  failureNotice: (text) => (HERMES_NO_PROVIDER.test(text.trim()) ? text.trim() : undefined),
};

const CURSOR_REPORTS = ["cursor/update_todos", "cursor/task", "cursor/generate_image"];
const CURSOR_FAILURE =
  /^\n\n(?:(?:Upgrade your plan|Add a payment method) to continue|Error: RetriableError: [^\n]+)$/;

const cursor: AcpDialect = {
  settle: (method) => {
    if (CURSOR_REPORTS.includes(method)) return {};
  },
  question: cursorQuestion,
  failureNotice: (text) => (CURSOR_FAILURE.test(text) ? text.trim() : undefined),
};

const grok: AcpDialect = {
  child: grokSubagentReport,
  question: grokQuestion,
  tool: (update) => {
    const name = string(record(record(update._meta)?.["x.ai/tool"])?.name);
    return name ? { ...update, name } : update;
  },
  promptError: (error) => string(record(error.data)?.message),
};

const qwen: AcpDialect = {
  settle: (method) => {
    if (method === "craft/drainMidTurnQueue") return { messages: [], hasQueuedPrompt: false };
    if (method === "_qwencode/start_turn") return { accepted: true };
  },
};

/** OMP echoes the command in `content` and keeps the output in the raw result. */
const omp: AcpDialect = {
  clientCapabilities: FORMS,
  tool: (update) => {
    const raw = record(update.rawOutput);
    const text = contentText(raw?.content);
    if (!raw || !text || !contentText(update.content).startsWith("$ ")) return update;
    const exitCode = record(raw.details)?.exitCode;
    return {
      ...update,
      rawOutput: {
        ...raw,
        stdout: text.replace(/\n\nCommand exited with code -?\d+$/, ""),
        ...(typeof exitCode === "number" ? { exitCode } : {}),
      },
    };
  },
  sessionLost: (words) => words === "ACP cancel cleanup timed out",
};

/** Plain ACP with question forms. */
const forms: AcpDialect = { clientCapabilities: FORMS };

export const DIALECTS = { forms, antigravity, openCode, hermes, cursor, grok, qwen, omp } as const;
