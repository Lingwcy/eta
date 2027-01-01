import { expect, test, vi } from "vite-plus/test";
import type { AgentEvent } from "../../../src/bridge.ts";
import type { AgentSnapshot } from "@eta/core/agent/protocol";
import {
  classifyThreadActivity,
  detectCommandBadge,
  detectFileBadge,
  hasThreadActivity,
  ThreadActivity,
} from "./thread-activity";

function snapshot(patch: Partial<AgentSnapshot> = {}): AgentSnapshot {
  return {
    configuration: { model: { provider: "test", modelId: "test" }, thinkingLevel: "off" },
    transcript: [],
    operation: null,
    lastResult: null,
    faulted: false,
    ...patch,
  };
}
const active = snapshot({
  operation: {
    id: "run",
    kind: "run",
    startedAt: 1,
    status: "running",
    fromTipId: null,
    runningTools: [],
  },
});

function fixture() {
  const listeners = new Map<string, (event: AgentEvent) => void>();
  const unsubscribed: string[] = [];
  const subscribe = vi.fn((id: string, listener: (event: AgentEvent) => void) => {
    listeners.set(id, listener);
    return () => {
      unsubscribed.push(id);
    };
  });
  const activity = new ThreadActivity({ subscribe });
  const emit = (id: string, value: AgentSnapshot) =>
    listeners.get(id)?.({ type: "snapshot", value: { snapshot: value, contextTokens: 0 } });
  return { activity, subscribe, listeners, unsubscribed, emit };
}

test("tracks concurrent tasks independently until their completion events arrive", () => {
  const { activity, emit, unsubscribed } = fixture();
  activity.watch("first");
  activity.watch("second");
  emit("first", active);
  emit("second", active);
  expect([...activity.getSnapshot()]).toEqual(["first", "second"]);
  emit("first", snapshot());
  expect([...activity.getSnapshot()]).toEqual(["second"]);
  emit("second", snapshot());
  expect(activity.getSnapshot().size).toBe(0);
  expect(unsubscribed).toEqual(["first", "second"]);
});

test("streaming revisions do not re-render the activity list or duplicate watchers", () => {
  const { activity, subscribe, emit } = fixture();
  const changed = vi.fn();
  activity.subscribe(changed);
  activity.watch("thread");
  const initial = activity.getSnapshot();
  activity.watch("thread");
  emit("thread", active);
  emit("thread", active);
  expect(subscribe).toHaveBeenCalledTimes(1);
  expect(activity.getSnapshot()).toBe(initial);
  expect(changed).toHaveBeenCalledTimes(1);
});

test("compaction is active, while interrupted recovery and faults are not running", () => {
  expect(hasThreadActivity(snapshot({ compacting: true }))).toBe(true);
  expect(hasThreadActivity({ ...active, recoveryRequired: true })).toBe(false);
  expect(hasThreadActivity({ ...active, faulted: true })).toBe(false);
  expect(hasThreadActivity(snapshot())).toBe(false);
});

test("keeps watching an idle root until background children and their final synthesis finish", () => {
  const { activity, emit, unsubscribed } = fixture();
  activity.watch("thread");
  const child = {
    path: "/worker",
    parent: "/root",
    conversationId: 2,
    fork: false,
    depth: 1,
    status: "running" as const,
  };
  emit("thread", snapshot({ subagents: [child] }));
  expect(activity.getSnapshot().has("thread")).toBe(true);
  expect(unsubscribed).toEqual([]);
  emit("thread", { ...active, subagents: [{ ...child, status: "completed" }] });
  expect(activity.getSnapshot().has("thread")).toBe(true);
  emit("thread", snapshot({ subagents: [{ ...child, status: "completed" }] }));
  expect(activity.getSnapshot().size).toBe(0);
  expect(unsubscribed).toEqual(["thread"]);
});

test("transport errors retain activity and observation until a recovered snapshot confirms completion", () => {
  const { activity, subscribe, emit, listeners, unsubscribed } = fixture();
  const changed = vi.fn();
  activity.subscribe(changed);
  activity.watch("thread");
  emit("thread", active);
  const running = activity.getSnapshot();
  listeners.get("thread")?.({ type: "error", message: "502 Bad Gateway" });
  listeners.get("thread")?.({ type: "error", message: "Disconnected" });
  expect(activity.getSnapshot()).toBe(running);
  expect(unsubscribed).toEqual([]);
  expect(changed).toHaveBeenCalledTimes(1);
  activity.watch("thread");
  expect(subscribe).toHaveBeenCalledTimes(1);
  emit("thread", active);
  expect(activity.getSnapshot()).toBe(running);
  emit("thread", snapshot());
  expect(activity.getSnapshot().size).toBe(0);
  expect(unsubscribed).toEqual(["thread"]);
  expect(changed).toHaveBeenCalledTimes(2);
});

test.each([{ recoveryRequired: true }, { faulted: true }])(
  "a recovered snapshot with %j clears activity even with an interrupted operation",
  (terminal) => {
    const { activity, emit, listeners, unsubscribed } = fixture();
    activity.watch("thread");
    listeners.get("thread")?.({ type: "error", message: "Disconnected" });
    emit("thread", { ...active, ...terminal });
    expect(activity.getSnapshot().size).toBe(0);
    expect(unsubscribed).toEqual(["thread"]);
  },
);

test("disposing after a transport error still releases the retained subscription", () => {
  const { activity, listeners, unsubscribed } = fixture();
  activity.watch("thread");
  const stale = listeners.get("thread");
  stale?.({ type: "error", message: "Disconnected" });
  expect(unsubscribed).toEqual([]);
  activity.dispose();
  expect(activity.getSnapshot().size).toBe(0);
  expect(unsubscribed).toEqual(["thread"]);
  activity.watch("thread");
  stale?.({ type: "error", message: "Disconnected" });
  stale?.({ type: "snapshot", value: { snapshot: snapshot(), contextTokens: 0 } });
  expect(activity.getSnapshot().has("thread")).toBe(true);
  activity.dispose();
});

test("a synchronous transport error keeps the returned observation alive", () => {
  const unsubscribe = vi.fn();
  const activity = new ThreadActivity({
    subscribe: (_id, listener) => {
      listener({ type: "error", message: "Disconnected" });
      return unsubscribe;
    },
  });
  activity.watch("thread");
  expect(activity.getSnapshot().has("thread")).toBe(true);
  expect(unsubscribe).not.toHaveBeenCalled();
  activity.dispose();
  expect(unsubscribe).toHaveBeenCalledTimes(1);
});

test("disposed and replaced subscriptions cannot clear a newly running task", () => {
  const { activity, listeners, emit, unsubscribed } = fixture();
  activity.watch("thread");
  const stale = listeners.get("thread");
  activity.dispose();
  expect(activity.getSnapshot().size).toBe(0);
  activity.watch("thread");
  stale?.({ type: "snapshot", value: { snapshot: snapshot(), contextTokens: 0 } });
  expect(activity.getSnapshot().has("thread")).toBe(true);
  emit("thread", snapshot());
  expect(activity.getSnapshot().size).toBe(0);
  expect(unsubscribed).toEqual(["thread", "thread"]);
});

test("a synchronous terminal snapshot still cleans up the returned subscription", () => {
  const unsubscribe = vi.fn();
  const activity = new ThreadActivity({
    subscribe: (_id, listener) => {
      listener({ type: "snapshot", value: { snapshot: snapshot(), contextTokens: 0 } });
      return unsubscribe;
    },
  });
  activity.watch("thread");
  expect(activity.getSnapshot().size).toBe(0);
  expect(activity.getActivities().size).toBe(0);
  expect(unsubscribe).toHaveBeenCalledTimes(1);
});

test("detectCommandBadge recognizes specific runtimes without matching plain arguments", () => {
  expect(detectCommandBadge("python3 train.py")).toBe("python");
  expect(detectCommandBadge("cd apps/api && uv run pytest -q")).toBe("python");
  expect(detectCommandBadge("FOO=1 timeout 30 .venv/bin/python3.12 -m unittest")).toBe("python");
  expect(detectCommandBadge("./scripts/migrate.py")).toBe("python");
  expect(detectCommandBadge("git diff --stat | head -n 20")).toBe("git");
  expect(detectCommandBadge("docker compose up -d")).toBe("docker");
  expect(detectCommandBadge("npx -y tsc --noEmit")).toBe("typescript");
  expect(detectCommandBadge("vp test run apps/desktop")).toBe("node");
  expect(detectCommandBadge("cargo test --lib")).toBe("rust");
  expect(detectCommandBadge("go test ./...")).toBe("go");
  expect(detectCommandBadge("curl -s https://example.com")).toBe("web_fetch");

  // Generic shell utilities and tool names passed as arguments stay generic bash.
  expect(detectCommandBadge("ls -la")).toBeUndefined();
  expect(detectCommandBadge('echo "python docker git"')).toBeUndefined();
  expect(detectCommandBadge("grep python README.md")).toBeUndefined();
});

test("detectFileBadge maps common file types and ignores unknown extensions", () => {
  expect(detectFileBadge("src/train.py")).toBe("python");
  expect(detectFileBadge("apps/desktop/src/App.tsx")).toBe("react");
  expect(detectFileBadge("packages/core/src/index.ts")).toBe("typescript");
  expect(detectFileBadge("scripts/build.mjs")).toBe("javascript");
  expect(detectFileBadge("crates/core/src/lib.rs")).toBe("rust");
  expect(detectFileBadge("cmd/server/main.go")).toBe("go");
  expect(detectFileBadge("package.json")).toBe("json");
  expect(detectFileBadge("src/style.css")).toBe("css");
  expect(detectFileBadge("README.md")).toBe("markdown");
  expect(detectFileBadge("infra/Dockerfile")).toBe("docker");
  expect(detectFileBadge("docker-compose.yml")).toBe("docker");
  expect(detectFileBadge("Makefile")).toBeUndefined();
  expect(detectFileBadge("notes.txt")).toBeUndefined();
});

test("classifyThreadActivity tracks tool transitions, codemode children, approval, and streaming phases", () => {
  expect(classifyThreadActivity(active)).toEqual({ badge: "thinking" });

  // Generic bash command -> bash (>_), then python command -> python.
  expect(
    classifyThreadActivity(
      snapshot({
        operation: {
          ...active.operation!,
          runningTools: [
            {
              status: "running",
              toolCallId: "c1",
              toolName: "bash",
              args: { command: "ls -la" },
            },
          ],
        },
      }),
    ),
  ).toEqual({ badge: "bash", summary: "ls -la" });

  expect(
    classifyThreadActivity(
      snapshot({
        operation: {
          ...active.operation!,
          runningTools: [
            {
              status: "settled",
              toolCallId: "c1",
              toolName: "bash",
              args: { command: "ls -la" },
            },
            {
              status: "running",
              toolCallId: "c2",
              toolName: "bash",
              args: { command: "python3 train.py" },
            },
          ],
        },
      }),
    ),
  ).toEqual({ badge: "python", summary: "python3 train.py" });

  // Codemode parent prefers its active nested child call over the wrapper.
  expect(
    classifyThreadActivity(
      snapshot({
        operation: {
          ...active.operation!,
          runningTools: [
            {
              status: "running",
              toolCallId: "parent",
              toolName: "codemode",
              args: { code: "edit(...)" },
            },
            {
              status: "running",
              toolCallId: "child",
              parentToolCallId: "parent",
              toolName: "edit",
              args: { preview: JSON.stringify({ path: "src/App.tsx" }) },
            },
          ],
        },
      }),
    ),
  ).toEqual({ badge: "react", summary: "src/App.tsx" });

  // Generating tool args do not churn summary or sub-badges until the call is admitted.
  expect(
    classifyThreadActivity(
      snapshot({
        operation: {
          ...active.operation!,
          runningTools: [
            {
              status: "generating",
              toolCallId: "c3",
              toolName: "bash",
              args: { command: "python3 partial" },
            },
          ],
        },
      }),
    ),
  ).toEqual({ badge: "bash" });

  // Approval waiting takes precedence over running tools.
  expect(
    classifyThreadActivity(
      snapshot({
        operation: {
          ...active.operation!,
          waitingForApproval: true,
          runningTools: [
            {
              status: "waiting",
              toolCallId: "c4",
              toolName: "bash",
              description: "Run rm -rf dist",
              args: { command: "rm -rf dist" },
            },
          ],
        },
      }),
    ),
  ).toEqual({ badge: "approval", summary: "Run rm -rf dist" });

  // Streaming text and compacting / subagents map to dedicated non-tool badges.
  expect(
    classifyThreadActivity(
      snapshot({
        operation: {
          ...active.operation!,
          streamingMessage: {
            role: "assistant",
            api: "openai-responses",
            provider: "test",
            model: "test",
            usage: {
              input: 0,
              output: 0,
              cacheRead: 0,
              cacheWrite: 0,
              totalTokens: 0,
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
            },
            stopReason: "stop",
            timestamp: 2,
            content: [{ type: "text", text: "Done updating the file." }],
          },
        },
      }),
    ),
  ).toEqual({ badge: "writing" });

  expect(classifyThreadActivity(snapshot({ compacting: true }))).toEqual({ badge: "compacting" });
  expect(
    classifyThreadActivity(
      snapshot({
        subagents: [
          {
            path: "/worker",
            parent: "/root",
            conversationId: 2,
            fork: false,
            depth: 1,
            status: "running",
          },
        ],
      }),
    ),
  ).toEqual({ badge: "subagent" });
});

test("activity transitions notify activity subscribers without re-notifying running-id subscribers", () => {
  const { activity, emit } = fixture();
  const runningChanged = vi.fn();
  const activityChanged = vi.fn();
  activity.subscribe(runningChanged);
  activity.subscribeActivities(activityChanged);

  activity.watch("thread");
  expect(runningChanged).toHaveBeenCalledTimes(1);
  expect(activityChanged).toHaveBeenCalledTimes(1);
  expect(activity.getActivities().get("thread")).toEqual({ badge: "thinking" });

  // Repeated thinking snapshots do not fire either listener.
  emit("thread", active);
  emit("thread", active);
  expect(runningChanged).toHaveBeenCalledTimes(1);
  expect(activityChanged).toHaveBeenCalledTimes(1);

  // Switching to bash notifies activity listeners once, not running-id listeners.
  const bashSnap = snapshot({
    operation: {
      ...active.operation!,
      runningTools: [
        { status: "running", toolCallId: "t1", toolName: "bash", args: { command: "ls" } },
      ],
    },
  });
  emit("thread", bashSnap);
  emit("thread", bashSnap);
  expect(runningChanged).toHaveBeenCalledTimes(1);
  expect(activityChanged).toHaveBeenCalledTimes(2);
  expect(activity.getActivities().get("thread")).toEqual({ badge: "bash", summary: "ls" });

  // Switching to python updates the activity map again.
  emit(
    "thread",
    snapshot({
      operation: {
        ...active.operation!,
        runningTools: [
          {
            status: "running",
            toolCallId: "t2",
            toolName: "bash",
            args: { command: "python3 main.py" },
          },
        ],
      },
    }),
  );
  expect(runningChanged).toHaveBeenCalledTimes(1);
  expect(activityChanged).toHaveBeenCalledTimes(3);
  expect(activity.getActivities().get("thread")).toEqual({
    badge: "python",
    summary: "python3 main.py",
  });

  // External thread IDs matching Object.prototype properties are tracked safely.
  activity.watch("__proto__");
  activity.watch("constructor");
  expect(activity.getActivities().get("__proto__")).toEqual({ badge: "thinking" });
  expect(activity.getActivities().get("constructor")).toEqual({ badge: "thinking" });

  emit("thread", snapshot());
  expect(activity.getActivities().has("thread")).toBe(false);
  activity.dispose();
  expect(activity.getActivities().size).toBe(0);
});

test("activity events emit for completion, failure, user approvals, and questions without false alarms", () => {
  const { activity, emit } = fixture();
  const events: import("./thread-activity").ThreadActivityEvent[] = [];
  const off = activity.subscribeEvents((event) => events.push(event));

  // 1. Auto-reviewing approval stays silent; once escalated it notifies once per approval ID.
  activity.watch("t1");
  const priorResult = {
    operationId: "op-old",
    kind: "run" as const,
    startedAt: 1,
    endedAt: 2,
    status: "completed" as const,
    fromTipId: null,
    tipId: null,
  };
  emit(
    "t1",
    snapshot({
      operation: { ...active.operation!, id: "op-1", waitingForApproval: true },
      lastResult: priorResult,
      approvals: [
        {
          id: "apr-1",
          toolTaskId: "task-1",
          conversationId: "t1",
          tool: "bash",
          args: { command: "rm -rf build" },
          reason: "Needs approval outside workspace",
          mode: "workspace-write",
          revision: 1,
          networkAccess: false,
          readableRoots: [],
          writableRoots: [],
          status: "pending",
          review: { status: "reviewing" },
        },
      ],
    }),
  );
  expect(events).toEqual([]);

  const escalatedApproval = snapshot({
    operation: { ...active.operation!, id: "op-1", waitingForApproval: true },
    lastResult: priorResult,
    approvals: [
      {
        id: "apr-1",
        toolTaskId: "task-1",
        conversationId: "t1",
        tool: "bash",
        args: { command: "rm -rf build" },
        reason: "Needs approval outside workspace",
        mode: "workspace-write",
        revision: 1,
        networkAccess: false,
        readableRoots: [],
        writableRoots: [],
        status: "pending",
        review: { status: "escalated" },
      },
    ],
  });
  emit("t1", escalatedApproval);
  emit("t1", escalatedApproval);
  expect(events).toEqual([
    {
      kind: "approval",
      threadId: "t1",
      requestId: "apr-1",
      summary: "Needs approval outside workspace",
    },
  ]);

  // 2. Question emits once per request ID.
  const questionSnap = snapshot({
    operation: { ...active.operation!, id: "op-1", waitingForApproval: true },
    lastResult: priorResult,
    questions: [
      {
        id: "q-1",
        questions: [{ id: "choice", question: "Ship now?", options: [] }],
      },
    ],
  });
  emit("t1", questionSnap);
  emit("t1", questionSnap);
  expect(events).toHaveLength(2);
  expect(events[1]).toEqual({
    kind: "question",
    threadId: "t1",
    requestId: "q-1",
    summary: "Ship now?",
  });

  // 3. Completion emits with the last assistant message of the current turn.
  emit(
    "t1",
    snapshot({
      operation: null,
      lastResult: {
        operationId: "op-1",
        kind: "run",
        startedAt: 10,
        endedAt: 20,
        status: "completed",
        fromTipId: null,
        tipId: null,
      },
      transcript: [
        {
          id: "m1",
          type: "message",
          message: { role: "user", content: "Deploy", timestamp: 10 },
        },
        {
          id: "m2",
          type: "message",
          message: {
            role: "assistant",
            content: [{ type: "text", text: "Deployed successfully." }],
            api: "openai-responses",
            provider: "openai",
            model: "gpt-5",
            usage: {
              input: 1,
              output: 1,
              cacheRead: 0,
              cacheWrite: 0,
              totalTokens: 2,
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
            },
            stopReason: "stop",
            timestamp: 20,
          },
        },
      ],
    }),
  );
  expect(events[2]).toEqual({
    kind: "completed",
    threadId: "t1",
    operationId: "op-1",
    replyText: "Deployed successfully.",
  });

  // 4. User-aborted run does not emit any notification.
  activity.watch("t2");
  emit("t2", snapshot({ operation: { ...active.operation!, id: "op-2" } }));
  emit(
    "t2",
    snapshot({
      operation: null,
      lastResult: {
        operationId: "op-2",
        kind: "run",
        startedAt: 10,
        endedAt: 15,
        status: "aborted",
        fromTipId: null,
        tipId: null,
      },
    }),
  );
  expect(events).toHaveLength(3);

  // 5. Compaction finishing with an older lastResult does not falsely notify completion.
  activity.watch("t3");
  emit("t3", snapshot({ compacting: true, lastResult: priorResult }));
  emit("t3", snapshot({ compacting: false, lastResult: priorResult }));
  expect(events).toHaveLength(3);

  // 6. Fast settlement right after submit (before an active snapshot arrives) still emits failure.
  activity.watch("t4", { previousLastResultId: "op-prev" });
  emit(
    "t4",
    snapshot({
      operation: null,
      lastResult: {
        operationId: "op-fast-fail",
        kind: "run",
        startedAt: 10,
        endedAt: 11,
        status: "failed",
        fromTipId: null,
        tipId: null,
        error: { message: "Rate limited" },
      },
    }),
  );
  expect(events[3]).toEqual({
    kind: "failed",
    threadId: "t4",
    operationId: "op-fast-fail",
    errorMessage: "Rate limited",
  });

  off();
  activity.dispose();
});
