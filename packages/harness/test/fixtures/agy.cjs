#!/usr/bin/env node
const fs = require("node:fs");
const { createInterface } = require("node:readline");
const scenario = process.argv[1].split(/[\\/]/).at(-1);
const sessionId = "native";
const current = { model: "other", thought_level: "medium", mode: "default" };
function configOptions() {
  return Object.entries(current).map(([id, currentValue]) => ({
    id,
    currentValue,
    options: [{ value: "neon" }],
  }));
}
function send(message) {
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
}
function update(value, id = sessionId) {
  send({ method: "session/update", params: { sessionId: id, update: value } });
}
function text(text, id) {
  update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } }, id);
}
let promptId;
const tool = {
  toolCallId: "native-call",
  name: "run_command",
  kind: "execute",
  rawInput: { command_line: "echo hi", working_dir: "/project" },
};
fs.appendFileSync("trace", JSON.stringify({ argv: process.argv.slice(2) }) + "\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  fs.appendFileSync("trace", line + "\n");
  const { id, method, params } = JSON.parse(line);
  switch (method) {
    case "initialize":
      send({
        id,
        result: {
          protocolVersion: 1,
          agentCapabilities: {
            promptCapabilities: {
              image: scenario !== "text-only",
              embeddedContext: scenario !== "text-only" && scenario !== "no-embedded-context",
            },
            loadSession: true,
            sessionCapabilities: scenario === "legacy" ? {} : { resume: {} },
          },
        },
      });
      return;
    case "session/new":
    case "session/load":
    case "session/resume":
      if (scenario === "lost")
        return send({ id, error: { code: -32002, message: "session not found" } });
      text("do not replay");
      send({ id, result: { sessionId, configOptions: configOptions() } });
      return;
    case "session/set_config_option":
      current[params.configId] = params.value;
      send({ id, result: { configOptions: configOptions() } });
      return;
    case "session/prompt":
      promptId = id;
      if (scenario === "malformed") return process.stdout.write("bad json\n");
      if (scenario === "fail-exit") {
        send({ id, result: { stopReason: "end_turn" } });
        process.exitCode = 7;
        return;
      }
      if (scenario === "stay-alive") {
        text("completed before teardown");
        send({ id, result: { stopReason: "end_turn" } });
        // Keep the event loop alive past stdin EOF until parent teardown sends SIGTERM.
        setInterval(() => {}, 10_000);
        return;
      }
      if (scenario === "trap-sigterm") {
        text("completed before trapped sigterm");
        send({ id, result: { stopReason: "end_turn" } });
        process.on("SIGTERM", () => process.exit(143));
        setInterval(() => {}, 10_000);
        return;
      }
      if (scenario === "cancel") {
        text("ready");
        return;
      }
      if (scenario === "edit") {
        update({
          sessionUpdate: "tool_call",
          toolCallId: "edit",
          name: "multi_replace_file_content",
          rawInput: { TargetFile: "script.js" },
          status: "in_progress",
        });
        update({
          sessionUpdate: "tool_call_update",
          toolCallId: "edit",
          rawInput: { ReplacementChunks: [{ TargetContent: "a", ReplacementContent: "b" }] },
          content: [{ type: "diff", path: "script.js", oldText: "a", newText: "b" }],
          status: "completed",
        });
        update({
          sessionUpdate: "tool_call",
          toolCallId: "find",
          name: "find_by_name",
          rawInput: { Pattern: "*.js", SearchDirectory: "src" },
          status: "completed",
        });
        update({
          sessionUpdate: "tool_call",
          toolCallId: "pending",
          kind: "execute",
          status: "pending",
        });
        send({ id, result: { stopReason: "end_turn" } });
        return;
      }
      if (scenario === "permission") {
        send({
          id: 24,
          method: "session/request_permission",
          params: {
            sessionId,
            toolCall: tool,
            options: [
              { kind: "allow_always", optionId: "always" },
              { kind: "allow_once", optionId: "once" },
              { kind: "reject_once", optionId: "deny" },
            ],
          },
        });
        return;
      }
      text("wrong session", "other");
      update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Checking" } });
      update({ sessionUpdate: "tool_call", ...tool, status: "in_progress" });
      update({
        sessionUpdate: "tool_call_update",
        toolCallId: tool.toolCallId,
        status: "completed",
        rawOutput: { combined_output: "hi\n", exit_code: 0 },
      });
      update({
        sessionUpdate: "tool_call",
        toolCallId: "read",
        kind: "read",
        locations: [{ path: "missing.txt" }],
        status: "pending",
      });
      update({
        sessionUpdate: "tool_call_update",
        toolCallId: "read",
        status: "failed",
        content: [{ type: "content", content: { type: "text", text: "Missing file" } }],
      });
      text("Hello ");
      text("世界");
      const usage = { inputTokens: 10, outputTokens: 5, cachedReadTokens: 2 };
      update({ sessionUpdate: "usage_update", _meta: { antigravity: { turnUsage: usage } } });
      send({ id, result: { stopReason: "end_turn", usage } });
      return;
    case "session/cancel":
      send({ id: promptId, result: { stopReason: "cancelled" } });
      return;
    default:
      if (id === 24) {
        text("decision received");
        send({ id: promptId, result: { stopReason: "end_turn" } });
      }
  }
});
