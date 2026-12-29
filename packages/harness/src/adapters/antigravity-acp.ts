import { MAX_ACP_BYTES, record, withAcpProcess, type AcpCall, type Fields } from "../acp.ts";
import { buildHarnessToolCallUpdate, normalizeHarnessToolArgs } from "../tool-normalizer.ts";
import type {
  HarnessRunRequest,
  HarnessStreamEvent,
  HarnessUsage,
  HarnessToolCallUpdate,
} from "../types.ts";

type Emit = (event: HarnessStreamEvent) => void;
type FixedEffort = { family: string; level: string };

function fullAccess(request: HarnessRunRequest) {
  return !request.ephemeral && request.sandboxMode === "danger-full-access";
}

export function buildAntigravityArgs(request: HarnessRunRequest) {
  return ["acp", "--stdio", ...(fullAccess(request) ? ["--dangerously-skip-permissions"] : [])];
}

function objects(values: unknown) {
  return Array.isArray(values) ? values.map(record).filter((item) => item !== undefined) : [];
}

const MAX_ATTACHMENT_BASE64_BYTES = Math.ceil((20 * 1024 * 1024) / 3) * 4;
const SUPPORTED_IMAGE_MIME_RE = /^image\/(png|jpeg|webp|gif)$/;
const SUPPORTED_VIDEO_MIME_RE = /^video\/mp4$/;

function isVideoAttachment(mimeType: string) {
  return SUPPORTED_VIDEO_MIME_RE.test(mimeType);
}

function promptBlocks(request: HarnessRunRequest) {
  const images = request.images ?? [];
  if (!request.prompt.trim() && !images.length) throw new Error("Empty Antigravity prompt");
  let size = Buffer.byteLength(request.prompt);
  if (size > MAX_ACP_BYTES) throw new Error("Antigravity prompt is too large");
  if (images.length > 20) throw new Error("Too many Antigravity images (maximum 20)");
  let videoIndex = 0;
  return [
    ...(request.prompt ? [{ type: "text", text: request.prompt }] : []),
    ...images.map(({ data, mimeType }) => {
      size += data.length + 128;
      const isVideo = isVideoAttachment(mimeType);
      if (size > MAX_ACP_BYTES || data.length > MAX_ATTACHMENT_BASE64_BYTES)
        throw new Error(
          isVideo
            ? "Antigravity video attachments are too large"
            : "Antigravity image attachments are too large",
        );
      const validBase64 = Boolean(data) && Buffer.from(data, "base64").toString("base64") === data;
      if (isVideo) {
        if (!validBase64) throw new Error("Invalid Antigravity video attachment");
        videoIndex += 1;
        return {
          type: "resource",
          resource: {
            uri: `attachment://video-${videoIndex}.mp4`,
            mimeType,
            blob: data,
          },
        };
      }
      if (!SUPPORTED_IMAGE_MIME_RE.test(mimeType) || !validBase64)
        throw new Error("Invalid Antigravity image attachment");
      return { type: "image", mimeType, data };
    }),
  ];
}

async function configure(
  call: AcpCall,
  sessionId: string,
  session: Fields,
  request: HarnessRunRequest,
  fixed?: FixedEffort,
) {
  let options = objects(session.configOptions);
  const option = (id: string) => options.find((item) => item.id === id);
  const set = async (configId: string, value: string) => {
    const current = option(configId);
    if (current?.currentValue === value) return;
    if (!current)
      throw new Error(`Antigravity ACP does not offer ${configId}. Update agy and retry.`);
    const response = await call("session/set_config_option", { sessionId, configId, value });
    options = objects(response.configOptions);
    if (option(configId)?.currentValue !== value)
      throw new Error(`Antigravity did not select ${configId} ${value}`);
  };
  // The CLI lists suffixed IDs, but ACP normally splits the family and effort into two options.
  const exact = objects(option("model")?.options).some((item) => item.value === request.modelId);
  const variant = exact ? undefined : fixed;
  await set("model", variant?.family ?? request.modelId);
  const effort = variant?.level ?? (fixed ? undefined : request.thinkingLevel);
  if (effort) await set("thought_level", effort);
  const mode =
    request.ephemeral || request.sandboxMode === "read-only"
      ? "plan"
      : fullAccess(request)
        ? "default"
        : "accept-edits";
  await set("mode", mode);
}

function parseUsage(raw: unknown): HarnessUsage | undefined {
  const usage = record(raw);
  if (!usage) return;
  const count = (n: unknown) =>
    typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? n : 0;
  return {
    input: count(usage.inputTokens),
    output: count(usage.outputTokens),
    cacheRead: count(usage.cachedReadTokens),
    cacheWrite: count(usage.cachedWriteTokens),
  };
}

function toolOutput(update: Fields) {
  const raw = record(update.rawOutput);
  const output = raw?.combinedOutput ?? raw?.combined_output ?? raw?.stdout ?? raw?.output;
  if (typeof output === "string") return output;
  const text = objects(update.content)
    .flatMap((part) => {
      const content = record(part.content);
      if (content?.type === "text" && typeof content.text === "string") return [content.text];
      if (part.type === "diff" && typeof part.newText === "string")
        return [
          [
            part.path,
            typeof part.oldText === "string" ? part.oldText.replace(/^/gm, "- ") : undefined,
            part.newText.replace(/^/gm, "+ "),
          ]
            .filter(Boolean)
            .join("\n"),
        ];
      return [];
    })
    .join("\n");
  if (text) return text;
  if (typeof update.rawOutput === "string") return update.rawOutput;
  if (update.rawOutput != null && !Array.isArray(update.content))
    return JSON.stringify(update.rawOutput);
  return undefined;
}

function toolUpdate(value: Fields, previous?: HarnessToolCallUpdate) {
  const callId = value.toolCallId;
  if (typeof callId !== "string" || !callId) return;
  const name = [value.name, previous?.rawName, value.kind, value.title].find(
    (v) => typeof v === "string" && v,
  );
  const rawName = typeof name === "string" ? name : "tool";
  const args = record(value.rawInput) ?? record(value.args);
  const path =
    objects(value.locations)[0]?.path ??
    objects(value.content).find((part) => part.type === "diff")?.path;
  const rawArgs = { ...previous?.args, ...normalizeHarnessToolArgs(args) };
  if (typeof path === "string" && !rawArgs.path) rawArgs.path = path;
  const raw = record(value.rawOutput);
  const exit = raw?.exitCode ?? raw?.exit_code;
  const failed = value.status === "failed" || (typeof exit === "number" && exit !== 0);
  const status = failed
    ? "error"
    : value.status === "completed"
      ? "settled"
      : value.status === "pending"
        ? "pending"
        : value.status === "in_progress"
          ? "running"
          : (previous?.status ?? "running");
  const tool = buildHarnessToolCallUpdate({
    callId,
    rawName,
    status,
    rawArgs,
    output: toolOutput(value) ?? previous?.output,
  });
  if (tool.description === rawName) {
    const title = typeof value.title === "string" ? value.title.trim() : "";
    return { ...tool, description: title || previous?.description || rawName };
  }
  return tool;
}

function turnEvents(emit: Emit) {
  const tools = new Map<string, HarnessToolCallUpdate>();
  let finalText = "";
  let usage: HarnessUsage | undefined;
  const onUsage = (value: unknown) => {
    const next = parseUsage(value);
    if (
      next &&
      (usage?.input !== next.input ||
        usage.output !== next.output ||
        usage.cacheRead !== next.cacheRead ||
        usage.cacheWrite !== next.cacheWrite)
    ) {
      usage = next;
      emit({ type: "usage", usage });
    }
  };
  const update = (value: Fields) => {
    switch (value.sessionUpdate) {
      case "agent_message_chunk":
      case "agent_thought_chunk": {
        const content = record(value.content);
        if (content?.type !== "text" || typeof content.text !== "string" || !content.text) return;
        if (value.sessionUpdate === "agent_thought_chunk")
          emit({ type: "thinking_delta", delta: content.text });
        else {
          finalText += content.text;
          emit({ type: "text_delta", delta: content.text });
        }
        return;
      }
      case "usage_update":
        onUsage(record(record(value._meta)?.antigravity)?.turnUsage);
        return;
      case "tool_call":
      case "tool_call_update": {
        if (typeof value.toolCallId !== "string") return;
        const tool = toolUpdate(value, tools.get(value.toolCallId));
        if (!tool) return;
        tools.set(tool.callId, tool);
        emit({ type: "tool_call", tool });
      }
    }
  };
  return {
    update,
    permissionTool(value: Fields) {
      if (typeof value.toolCallId !== "string") return;
      const tool = toolUpdate(value, tools.get(value.toolCallId));
      if (tool && !tools.has(tool.callId))
        update({ ...value, sessionUpdate: "tool_call", status: "pending" });
      return tool;
    },
    finish(result: Fields) {
      if (result.stopReason !== "end_turn")
        throw new Error(
          `Antigravity stopped: ${typeof result.stopReason === "string" ? result.stopReason : "missing stop reason"}`,
        );
      // A prompt can return while a permission or tool is still pending. That is not success.
      for (const tool of tools.values()) {
        if (tool.status === "pending" || tool.status === "running")
          emit({ type: "tool_call", tool: { ...tool, status: "stopped" } });
      }
      onUsage(result.usage);
      return { finalText, usage };
    },
  };
}

export async function runAntigravityTurn(
  binary: string,
  request: HarnessRunRequest,
  emit: Emit,
  fixed?: FixedEffort,
) {
  const { cwd, signal } = request;
  const prompt = promptBlocks(request);
  const events = turnEvents(emit);
  return withAcpProcess(
    binary,
    buildAntigravityArgs(request),
    {
      cwd,
      signal,
      update: events.update,
      async permission(params, lifetime) {
        const options = objects(params.options);
        const once = (kind: string) => {
          const matches = options.filter((option) => option.kind === kind);
          const id = matches[0]?.optionId;
          return matches.length === 1 &&
            typeof id === "string" &&
            id &&
            options.filter((option) => option.optionId === id).length === 1
            ? id
            : undefined;
        };
        const allow = once("allow_once");
        const deny = once("reject_once");
        const raw = record(params.toolCall);
        const tool = raw && events.permissionTool(raw);
        // Approval is scoped to this RPC, never an "always" grant or an answer to a question.
        const accepted =
          allow &&
          tool &&
          !/^ask(_user)?_question$/i.test(tool.rawName) &&
          !request.ephemeral &&
          (fullAccess(request) || (await request.requestPermission?.(tool, lifetime)));
        if (!accepted && tool && !lifetime.aborted)
          events.update({
            sessionUpdate: "tool_call_update",
            toolCallId: tool.callId,
            status: "failed",
          });
        const option = accepted ? allow : deny;
        return {
          outcome: option ? { outcome: "selected", optionId: option } : { outcome: "cancelled" },
        };
      },
    },
    async (call) => {
      const init = await call("initialize", {
        protocolVersion: 1,
        clientCapabilities: {},
        clientInfo: { name: "eta", version: "1" },
      });
      if (init.protocolVersion !== 1) throw new Error("Incompatible Antigravity ACP version");
      const capabilities = record(init.agentCapabilities);
      const promptCapabilities = record(capabilities?.promptCapabilities);
      const hasImages = Boolean(request.images?.some((item) => !isVideoAttachment(item.mimeType)));
      const hasVideos = Boolean(request.images?.some((item) => isVideoAttachment(item.mimeType)));
      if (hasImages && promptCapabilities?.image !== true)
        throw new Error(
          "Antigravity ACP does not support image attachments. Update agy and retry.",
        );
      if (hasVideos && promptCapabilities?.embeddedContext !== true)
        throw new Error(
          "Antigravity ACP does not support video attachments. Update agy and retry.",
        );
      const existing = request.ephemeral ? undefined : request.nativeSessionId;
      const params = { cwd, mcpServers: [] };
      let session: Fields;
      if (!existing) session = await call("session/new", params);
      else {
        const resume = record(capabilities?.sessionCapabilities)?.resume;
        if (!resume && capabilities?.loadSession !== true)
          throw new Error("Antigravity ACP cannot resume this session");
        session = await call(resume ? "session/resume" : "session/load", {
          ...params,
          sessionId: existing,
        });
      }
      const sessionId = session.sessionId ?? existing;
      if (
        typeof sessionId !== "string" ||
        !sessionId.trim() ||
        (existing && existing !== sessionId)
      )
        throw new Error("Invalid Antigravity ACP session ID");
      await configure(call, sessionId, session, request, fixed);
      signal?.throwIfAborted();
      emit({ type: "session", sessionId });
      const result = await call("session/prompt", { sessionId, prompt });
      return { nativeSessionId: sessionId, ...events.finish(result) };
    },
  );
}
