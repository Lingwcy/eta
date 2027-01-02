import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { createAcpAdapter } from "../src/acp/adapter.ts";
import { parseKiroModels, parseModelRows, parseOpenCodeModels } from "../src/acp/agents.ts";
import { childSessionReport, standardSubagentReport } from "../src/acp/children.ts";
import { TurnEvents } from "../src/acp/events.ts";
import { DIALECTS } from "../src/acp/dialects.ts";
import { createCommandCache } from "../src/acp/model-cache.ts";
import { AcpPeer, type Fields } from "../src/acp/peer.ts";
import { createAntigravityAdapter } from "../src/adapters/antigravity.ts";
import { buildHarnessPrompt } from "../src/handoff.ts";
import type { HarnessAdapter, HarnessRunRequest, HarnessStreamEvent } from "../src/types.ts";
import { agyFixture } from "./agy-fixture.ts";

const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  while (cleanup.length) await cleanup.pop()!();
});

async function setup(scenario: string) {
  const cwd = await mkdtemp(join(tmpdir(), "eta-acp-test-"));
  cleanup.push(() => rm(cwd, { recursive: true, force: true }));
  const adapter = createAntigravityAdapter();
  cleanup.push(async () => adapter.dispose?.());
  const events: HarnessStreamEvent[] = [];
  const { bin, trace } = await agyFixture(cwd, scenario);
  return {
    adapter,
    events,
    trace,
    turn: (request: Partial<HarnessRunRequest> = {}, target: HarnessAdapter = adapter) =>
      target.runTurn(
        bin,
        { cwd, modelId: "neon", prompt: "go", sandboxMode: "workspace-write", ...request },
        (event) => events.push(event),
      ),
    bin,
    cwd,
  };
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe("slash commands", () => {
  const listed = [
    { name: "swarm", description: "Start a team." },
    { name: "plan", description: "x".repeat(200) },
  ];

  it("asks the agent once and remembers the answer across restarts", async () => {
    const { adapter, bin, cwd } = await setup("commands");
    const commandCache = createCommandCache(cwd);
    const first = createAntigravityAdapter({ commandCache });
    cleanup.push(async () => first.dispose?.());
    expect(await Promise.all([first.listCommands!(bin), first.listCommands!(bin)])).toEqual([
      listed,
      listed,
    ]);
    const saved = createAntigravityAdapter({ commandCache });
    expect(await saved.listCommands!("/missing/agy")).toEqual(listed);
    expect(await adapter.listCommands!("/missing/agy")).toEqual([]);
  });

  it("learns them from a turn", async () => {
    const { adapter, turn } = await setup("commands");
    await turn({ sessionKey: "thread" });
    await expect.poll(() => adapter.listCommands!("/missing/agy")).toEqual(listed);
  });

  it("keeps a command at the start of a handed-off chat", () => {
    const prompt = (text: string) =>
      buildHarnessPrompt(
        {
          messages: [
            { role: "user", content: "earlier", timestamp: 1 },
            { role: "user", content: text, timestamp: 2 },
          ],
        },
        { hasNativeSession: false },
      );
    expect(prompt("/swarm two workers")).toMatch(/^\/swarm two workers\n[^]*User: earlier$/);
    expect(prompt("/usr/bin is empty")).toMatch(/^Previous conversation/);
  });
});

describe("ACP turns", () => {
  it("survives noise on stdout and answers to requests it never made", async () => {
    const { turn } = await setup("malformed");
    expect((await turn()).finalText).toBe("still here");
  });

  it("repeats a prompt the agent refused before starting it", async () => {
    const { turn, trace } = await setup("busy");
    expect((await turn()).finalText).toBe("Hello 世界");
    expect((await trace()).filter((row) => row.method === "session/prompt")).toHaveLength(2);
  });

  it.each(["quota", "notice-error"])(
    "reports a failure the agent sent as its reply (%s)",
    async (s) => {
      const { turn, events } = await setup(s);
      await expect(turn()).rejects.toThrow(/^Individual quota reached/);
      expect(events.some((event) => event.type === "text_delta")).toBe(false);
    },
  );

  it.each(["lost", "rebuild"])(
    "continues in a new conversation with the history (%s)",
    async (s) => {
      const { turn, trace, events } = await setup(s);
      await turn({ nativeSessionId: "native", freshPrompt: "history and go" });
      const prompts = (await trace()).filter((row) => row.method === "session/prompt");
      expect((prompts.at(-1)!.params as Fields).prompt).toEqual([
        { type: "text", text: "history and go" },
      ]);
      expect(events).toContainEqual({ type: "session", sessionId: "native" });
    },
  );

  it("shows a subagent's work, asks for its permissions and waits for its result", async () => {
    const { turn, events } = await setup("children");
    const asked: string[] = [];
    const result = await turn({
      requestPermission: async (tool, _signal, agentName) => {
        asked.push(`${agentName}:${tool.parentCallId}:${String(tool.args.command)}`);
        return true;
      },
    });
    expect(asked).toEqual(["Antigravity:agent:worker:ls"]);
    expect(result.finalText).toBe("Worker finished");
    const tools = new Map(
      events.flatMap((event) =>
        event.type === "tool_call" ? [[event.tool.callId, event.tool] as const] : [],
      ),
    );
    expect(tools.get("agent:worker")).toMatchObject({
      name: "subagent",
      description: "Audit",
      status: "settled",
      output: "All good",
    });
    expect(tools.get("worker:1")).toMatchObject({
      name: "bash",
      status: "settled",
      parentCallId: "agent:worker",
    });
  }, 15_000);
});

describe("ACP process reuse", () => {
  it("keeps one process per chat, replaces it when its access changes and ends it on close", async () => {
    const { turn, trace, adapter } = await setup("pid");
    const chat = { sessionKey: "thread", nativeSessionId: "native" };
    const first = Number((await turn(chat)).finalText);
    const second = Number((await turn(chat)).finalText);
    expect(second).toBe(first);
    expect((await trace()).filter((row) => row.argv)).toHaveLength(1);

    const third = Number((await turn({ ...chat, sandboxMode: "danger-full-access" })).finalText);
    expect(third).not.toBe(first);
    expect(alive(first)).toBe(false);

    const other = Number((await turn({ ...chat, sessionKey: "thread-2" })).finalText);
    await adapter.closeSessions!("thread");
    expect(alive(third)).toBe(false);
    expect(alive(other)).toBe(true);
    await adapter.dispose!();
    expect(alive(other)).toBe(false);
  }, 20_000);

  it("ends an idle process and resumes its conversation in a new one", async () => {
    const { turn, trace, cwd, bin } = await setup("pid");
    const adapter = createAcpAdapter(
      { id: "gemini", name: "Test", command: "x", args: () => [], login: "x" },
      { idleMs: 20 },
    );
    cleanup.push(async () => adapter.dispose?.());
    const chat = { sessionKey: "thread", nativeSessionId: "native" };
    const first = Number((await turn(chat, adapter)).finalText);
    await expect.poll(() => alive(first), { timeout: 10_000 }).toBe(false);
    await turn(chat, adapter);
    expect((await trace()).filter((row) => row.method === "session/resume")).toHaveLength(2);
    expect([cwd, bin].every(Boolean)).toBe(true);
  }, 20_000);

  it("does not keep a process for a thread closed during its first turn", async () => {
    const { turn, adapter, events } = await setup("pid");
    const running = turn({ sessionKey: "thread" });
    running.catch(() => {});
    await adapter.closeSessions!("thread");
    await running.catch(() => {});
    const reply = events.find((event) => event.type === "text_delta");
    if (reply) expect(alive(Number(reply.delta))).toBe(false);
  });

  it("rejects queued turns without spawning a new process after closeSessions", async () => {
    const { turn, trace, adapter, events } = await setup("cancel");
    const first = turn({ sessionKey: "thread" });
    first.catch(() => {});
    await expect
      .poll(() => events.some((event) => event.type === "text_delta" && event.delta === "ready"))
      .toBe(true);

    const second = turn({ sessionKey: "thread", prompt: "second" });
    second.catch(() => {});
    await adapter.closeSessions!("thread");

    await expect(first).rejects.toThrow();
    await expect(second).rejects.toThrow(/shutting down/);
    expect((await trace()).filter((row) => row.argv)).toHaveLength(1);
  }, 15_000);

  it("aborts in-flight startup on closeSessions and handles already-aborted listModels", async () => {
    const { turn, bin } = await setup("hang-init");
    const adapter = createAcpAdapter({
      id: "gemini",
      name: "Test",
      command: "x",
      args: () => [],
      login: "x",
    });
    cleanup.push(async () => adapter.dispose?.());

    const pending = turn({ sessionKey: "thread" }, adapter);
    pending.catch(() => {});
    await new Promise((resolve) => setTimeout(resolve, 40));
    await adapter.closeSessions!("thread");
    await expect(pending).rejects.toThrow();

    const startedAt = Date.now();
    const models = await adapter.listModels(bin, AbortSignal.abort());
    expect(Date.now() - startedAt).toBeLessThan(400);
    expect(models.map((item) => item.id)).toEqual(["default"]);
    await adapter.dispose!();
  }, 15_000);

  it("aborts in-flight command/model probes and version checks promptly on dispose or turn cancel", async () => {
    // 1. dispose() must abort probeCommands' 5s wait loop promptly instead of hanging.
    const { bin } = await setup("normal");
    let cacheWrites = 0;
    const commandAdapter = createAcpAdapter(
      { id: "gemini", name: "Test", command: "x", args: () => [], login: "x" },
      {
        commandCache: {
          read: async () => [],
          write: async () => {
            cacheWrites++;
          },
        },
      },
    );
    const probing = commandAdapter.listCommands!(bin);
    await new Promise((resolve) => setTimeout(resolve, 120));
    const disposeStart = Date.now();
    await commandAdapter.dispose!();
    await probing;
    expect(Date.now() - disposeStart).toBeLessThan(1500);
    expect(cacheWrites).toBe(0);

    // 2. checkVersion and listing commands receive abort signals on turn cancellation and dispose().
    const seenSignals: AbortSignal[] = [];
    const hangingRunCmd = (
      _binary: string,
      _args: readonly string[],
      opts?: { signal?: AbortSignal },
    ) =>
      new Promise<{ exitCode: number; stdout: string; stderr: string }>((_resolve, reject) => {
        if (opts?.signal) seenSignals.push(opts.signal);
        if (opts?.signal?.aborted) {
          reject(new Error("Command aborted"));
          return;
        }
        opts?.signal?.addEventListener("abort", () => reject(new Error("Command aborted")), {
          once: true,
        });
      });

    let modelCacheWrites = 0;
    const listingAdapter = createAcpAdapter(
      {
        id: "gemini",
        name: "Test",
        command: "x",
        args: () => [],
        login: "x",
        minVersion: "1.0.0",
        listing: {
          args: ["models"],
          parse: () => [
            {
              id: "m1",
              name: "M1",
              contextWindow: 128_000,
              maxTokens: 16_384,
              input: ["text"],
              reasoning: false,
              thinkingLevels: [],
            },
          ],
        },
      },
      {
        runCmd: hangingRunCmd,
        modelCache: {
          read: async () => [],
          write: async () => {
            modelCacheWrites++;
          },
        },
      },
    );

    const turnController = new AbortController();
    const pendingTurn = listingAdapter.runTurn(
      bin,
      {
        cwd: tmpdir(),
        modelId: "default",
        prompt: "hi",
        sandboxMode: "workspace-write",
        signal: turnController.signal,
      },
      () => {},
    );
    await new Promise((resolve) => setTimeout(resolve, 30));
    turnController.abort();
    await expect(pendingTurn).rejects.toThrow("Aborted");

    const listPromise = listingAdapter.listModels(bin);
    await new Promise((resolve) => setTimeout(resolve, 30));
    const listDisposeStart = Date.now();
    await listingAdapter.dispose!();
    await listPromise;
    expect(Date.now() - listDisposeStart).toBeLessThan(1000);
    expect(seenSignals.length).toBeGreaterThanOrEqual(2);
    expect(seenSignals.every((s) => s.aborted)).toBe(true);
    expect(modelCacheWrites).toBe(0);
  }, 15_000);

  it("does not send a second session/prompt when aborted during busy retry backoff", async () => {
    const { turn, trace } = await setup("busy");
    const controller = new AbortController();
    const running = turn({ signal: controller.signal });
    running.catch(() => {});
    await expect
      .poll(async () => {
        try {
          return (await trace()).filter((row) => row.method === "session/prompt").length;
        } catch {
          return 0;
        }
      })
      .toBe(1);
    controller.abort();
    await expect(running).rejects.toThrow("Aborted");
    await new Promise((resolve) => setTimeout(resolve, 350));
    expect((await trace()).filter((row) => row.method === "session/prompt")).toHaveLength(1);
  }, 15_000);
});

describe("AcpPeer", () => {
  async function peer(script: string, onRequest = async () => ({})) {
    const updates: string[] = [];
    const cwd = await mkdtemp(join(tmpdir(), "eta-peer-test-"));
    const connection = new AcpPeer({
      name: "Fake",
      binary: process.execPath,
      args: ["-e", script],
      cwd,
      onNotification: (method) => updates.push(method),
      onRequest,
    });
    cleanup.push(() => rm(cwd, { recursive: true, force: true }));
    cleanup.push(() => connection.close());
    return { connection, updates };
  }
  const reader = (body: string) =>
    `require("node:readline").createInterface({input:process.stdin}).on("line",(l)=>{const m=JSON.parse(l);const send=(v)=>process.stdout.write(JSON.stringify({jsonrpc:"2.0",...v})+"\\n");${body}})`;

  it("matches concurrent answers out of order", async () => {
    const { connection } = await peer(
      reader(
        `(globalThis.q??=[]).push(m.id);if(q.length===2)for(const id of q.reverse())send({id,result:{id}})`,
      ),
    );
    const answers = await Promise.all([connection.request("a", {}), connection.request("b", {})]);
    expect(answers).toEqual([{ id: 1 }, { id: 2 }]);
  });

  it("times out one call without ending the connection", async () => {
    const { connection } = await peer(reader(`if(m.method==="fast")send({id:m.id,result:{}})`));
    await expect(connection.request("slow", {}, 30)).rejects.toThrow(/did not answer slow/);
    await expect(connection.request("fast", {})).resolves.toEqual({});
  });

  it("fails only the request whose answer is too large", async () => {
    const { connection } = await peer(
      reader(`send({id:m.id,result:{x:m.method==="big"?"a".repeat(33*1024*1024):"ok"}})`),
    );
    await expect(connection.request("big", {})).rejects.toThrow(/over 32 MiB/);
    await expect(connection.request("small", {})).resolves.toEqual({ x: "ok" });
  }, 15_000);

  it("reports the agent's last words when it exits", async () => {
    const { connection } = await peer(
      `process.stdin.once("data",()=>{console.error("no license");process.exit(3)})`,
    );
    await expect(connection.request("a", {})).rejects.toThrow(/Fake .*no license/);
    expect(connection.closed).toBe(true);
  });

  it("isolates synchronous onRequest and onNotification throws without dropping sibling frames or leaking incoming slots", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "eta-peer-throw-"));
    const script = reader(`
      if (m.method === "trigger") {
        // Emit a throwing notification, a throwing incoming request, and the answer in one stdout write.
        process.stdout.write(
          JSON.stringify({ jsonrpc: "2.0", method: "boom/notify", params: {} }) + "\\n" +
          JSON.stringify({ jsonrpc: "2.0", id: "req-1", method: "boom/req", params: {} }) + "\\n" +
          JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { ok: true } }) + "\\n"
        );
      } else if (m.id === "req-1") {
        globalThis.reqError = m.error;
      } else if (m.method === "check") {
        send({ id: m.id, result: { reqError: globalThis.reqError ?? null } });
      }
    `);
    const connection = new AcpPeer({
      name: "Fake",
      binary: process.execPath,
      args: ["-e", script],
      cwd,
      onNotification: () => {
        throw new Error("sync notification boom");
      },
      onRequest: () => {
        throw new Error("sync request boom");
      },
    });
    cleanup.push(() => rm(cwd, { recursive: true, force: true }));
    cleanup.push(() => connection.close());

    await expect(connection.request("trigger", {})).resolves.toEqual({ ok: true });
    await expect
      .poll(() => connection.request("check", {}))
      .toEqual({ reqError: { code: -32603, message: "The client could not handle this request" } });
  });
});

describe("agent dialects", () => {
  it("reads subagents from vendor envelopes and the standard update", () => {
    const base = { rootSessionId: "r", childSessionId: "c", parentSessionId: "p", title: "Docs" };
    expect(
      childSessionReport("opencode/session/child_update", {
        ...base,
        type: "update",
        update: { sessionUpdate: "tool_call", title: "Docs: Read a.md" },
      }),
    ).toEqual({
      id: "c",
      parentId: "p",
      label: "Docs",
      update: { sessionUpdate: "tool_call", title: "Read a.md" },
    });
    expect(
      childSessionReport("_hermes/session/child_update", {
        ...base,
        type: "status",
        state: "constructor",
      }),
    ).toBeUndefined();
    expect(
      standardSubagentReport({
        sessionUpdate: "subagent_update",
        sessionId: "c",
        state: { state: "idle", stopReason: "refusal", message: "No" },
      }),
    ).toEqual({ id: "c", state: "failed", error: "No" });
  });

  it("does not take a reply that quotes a failure for one", () => {
    const { failureNotice } = DIALECTS.antigravity;
    expect(failureNotice!("The log says \u26a0 Weekly quota reached, so wait.")).toBeUndefined();
    expect(failureNotice!("\n\u26a0 agent executor error: x\n\nHere is why:\n")).toBeUndefined();
    expect(
      failureNotice!(
        "\n\u26a0 agent executor error: Error 400, Message: Bad input, Status: INVALID_ARGUMENT\n",
      ),
    ).toBe("Google returned an error: Bad input");
  });

  it("reads Hermes commands and results out of its prose", () => {
    const tool = DIALECTS.hermes.tool!;
    const content = (text: string) => [{ type: "content", content: { type: "text", text } }];
    expect(
      tool({ title: "terminal: ls", kind: "execute", content: content("$ ls -la") }),
    ).toMatchObject({ name: "terminal", rawInput: { command: "ls -la" } });
    expect(
      tool({ content: content("terminal result\n- **output:** hi\n- **exit_code:** 2") }),
    ).toMatchObject({ rawOutput: { stdout: "hi", exitCode: 2 } });
  });
});

describe("model listings", () => {
  it("parses OpenCode, Kiro and row listings", () => {
    const models = parseOpenCodeModels(
      [
        "Loading…",
        "acme/one",
        "{",
        '  "name": "One",',
        '  "limit": { "context": 64000 },',
        '  "variants": { "high": {}, "low": {} }',
        "}",
        "acme/two — window 1M",
        "{}",
      ].join("\n"),
    );
    expect(models).toMatchObject([
      { id: "acme/one", name: "acme/One", contextWindow: 64000, thinkingLevels: ["low", "high"] },
      { id: "acme/two", name: "acme/two", thinkingLevels: [] },
    ]);
    expect(
      parseKiroModels('{"models":[{"model_id":"auto"},{"model_id":"m1"},{}]}').map((m) => m.id),
    ).toEqual(["auto", "m1"]);
    expect(parseKiroModels("Not logged in")).toEqual([]);
    expect(
      parseModelRows(
        "MODEL\n-----\nFast One (acme/fast)\nplain\nCut (acme/lo…)\nPlease log in.",
      ).map((m) => [m.id, m.name]),
    ).toEqual([
      ["acme/fast", "Fast One"],
      ["plain", "plain"],
    ]);
  });
});

describe("agy children", () => {
  const start = () => {
    const events: HarnessStreamEvent[] = [];
    const turn = new TurnEvents("root", DIALECTS.antigravity, (event) => events.push(event));
    const root = (update: Fields) =>
      turn.notification("session/update", { sessionId: "root", update });
    const child = (id: string, value: Fields) =>
      turn.notification("orca/session/child_update", {
        rootSessionId: "root",
        childSessionId: id,
        ...value,
      });
    const steps = () =>
      new Map(
        events.flatMap((event) =>
          event.type === "tool_call" ? [[event.tool.callId, event.tool] as const] : [],
        ),
      );
    return { root, child, steps };
  };
  const launch = (toolCallId: string, name: string, rawInput: Fields) => ({
    sessionUpdate: "tool_call",
    toolCallId,
    name,
    rawInput,
    status: "completed",
  });

  it("shows a child in the step that started it", () => {
    const { root, child, steps } = start();
    root(launch("1", "invoke_subagent", { Role: "Inspector", Prompt: "Look" }));
    root(launch("2", "swarm", { action: "add", name: "worker-a", brief: "Echo" }));
    child("a", { type: "status", state: "working", label: "Inspector" });
    child("b", { type: "status", state: "working", label: "worker-a (gemini-high)" });
    root({ sessionUpdate: "tool_call_update", toolCallId: "1", status: "completed" });
    expect(steps().get("1")).toMatchObject({ status: "running", description: "Inspector" });
    child("a", {
      type: "update",
      update: launch("s1", "send_message", { Message: "It is\nempty" }),
    });
    child("a", { type: "status", state: "completed" });
    expect([...steps().keys()]).toEqual(["1", "2", "a:s1"]);
    expect(steps().get("1")).toMatchObject({ status: "settled", args: { Prompt: "Look" } });
    expect(steps().get("2")).toMatchObject({
      status: "running",
      description: "worker-a (gemini-high)",
    });
    expect(steps().get("a:s1")).toMatchObject({
      parentCallId: "1",
      description: "send_message: It is empty",
    });
  });

  it("keeps a finished member finished when the swarm is cleared away", () => {
    const { child, steps } = start();
    for (const state of ["working", "idle", "stopped"])
      child("a", { type: "status", state, label: "done" });
    for (const state of ["working", "stopped"])
      child("b", { type: "status", state, label: "cut short" });
    expect(steps().get("agent:a")?.status).toBe("settled");
    expect(steps().get("agent:b")?.status).toBe("stopped");
  });

  it("names team calls by what they do", () => {
    const { root, steps } = start();
    root(launch("1", "swarm", { action: "kill", name: "worker-a" }));
    root(launch("2", "read_board", { since: 3 }));
    expect(steps().get("1")?.description).toBe("swarm: kill worker-a");
    expect(steps().get("2")?.description).toBe("read_board");
  });
});
