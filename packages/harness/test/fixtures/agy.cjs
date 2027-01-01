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
let refused = false;
let resumed = false;
let afterDecision;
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
      if (scenario === "hang-init") return;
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
      if (scenario === "lost" && method !== "session/new")
        return send({ id, error: { code: -32002, message: "session not found" } });
      if (scenario === "signed-out")
        return send({ id, error: { code: -32000, message: "Authentication required" } });
      resumed = method !== "session/new";
      text("do not replay");
      send({ id, result: { sessionId, configOptions: configOptions() } });
      if (scenario === "commands")
        update({
          sessionUpdate: "available_commands_update",
          availableCommands: [
            { name: "swarm", description: "Start a\n  team." },
            { name: "/plan", description: "x".repeat(900) },
            { name: "two words", description: "" },
            { name: "swarm", description: "again" },
          ],
        });
      return;
    case "session/set_config_option":
      current[params.configId] = params.value;
      send({ id, result: { configOptions: configOptions() } });
      return;
    case "session/prompt":
      promptId = id;
      if (scenario === "malformed") {
        process.stdout.write("bad json\n");
        send({ id: 999, result: {} });
        text("still here");
        send({ id, result: { stopReason: "end_turn" } });
        return;
      }
      if (scenario === "fail-exit") return process.exit(7);
      if (scenario === "busy" && !refused) {
        refused = true;
        return send({ id, error: { code: -32603, message: "session_busy" } });
      }
      if (scenario === "quota") {
        text("\n\u26a0 Individual quota reached. Resets in 2h30m0s.\n");
        send({ id, result: { stopReason: "end_turn" } });
        return;
      }
      if (scenario === "notice-error") {
        text("\n\u26a0 Individual quota reached. Resets in 2h30m0s.\n");
        return send({ id, error: { code: -32603, message: "turn_failed" } });
      }
      if (scenario === "rebuild" && resumed) {
        text(
          "Agent connection was lost and could not be re-established: Failed to rebuild agent: x",
        );
        send({ id, result: { stopReason: "end_turn" } });
        return;
      }
      if (scenario === "pid") {
        text(String(process.pid));
        send({ id, result: { stopReason: "end_turn" } });
        return;
      }
      if (scenario === "children") {
        const child = (value) =>
          send({
            method: "orca/session/child_update",
            params: { rootSessionId: sessionId, childSessionId: "worker", ...value },
          });
        child({ type: "status", state: "working", label: "Audit" });
        const call = { toolCallId: "1", name: "run_command", rawInput: { command: "ls" } };
        child({ type: "update", update: { sessionUpdate: "tool_call", ...call } });
        send({
          id: 24,
          method: "session/request_permission",
          params: {
            sessionId: "worker",
            toolCall: call,
            options: [
              { kind: "allow_once", optionId: "once" },
              { kind: "reject_once", optionId: "deny" },
            ],
          },
        });
        afterDecision = () => {
          // The parent answers first; its child's result only arrives, and wakes it, afterwards.
          send({ id: promptId, result: { stopReason: "end_turn" } });
          setTimeout(() => {
            const update = { ...call, sessionUpdate: "tool_call_update", status: "completed" };
            child({ type: "update", update });
            const content = { type: "text", text: "All good" };
            child({ type: "update", update: { sessionUpdate: "agent_message_chunk", content } });
            child({ type: "status", state: "completed" });
            text("Worker finished");
          }, 300);
        };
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
      if (scenario === "question") {
        // Recorded from agy 1.6.5.
        send({
          id: 24,
          method: "elicitation/create",
          params: {
            sessionId,
            toolCallId: "ask",
            mode: "form",
            message: "The agent has a question.",
            requestedSchema: {
              type: "object",
              properties: {
                q1: {
                  type: "string",
                  title: "Do you prefer red or blue?",
                  oneOf: [
                    { const: "1", title: "Red" },
                    { const: "2", title: "Blue" },
                  ],
                },
                q1_other: { type: "string", title: "Other", description: "Optional answer" },
              },
            },
          },
        });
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
        if (afterDecision) return afterDecision();
        text("decision received");
        send({ id: promptId, result: { stopReason: "end_turn" } });
      }
  }
});
