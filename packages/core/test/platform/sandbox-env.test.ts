import { EventEmitter } from "node:events";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";

const mocked = vi.hoisted(() => ({
  spawn: vi.fn(),
  prepareSandboxLaunch: vi.fn(),
}));

vi.mock("node:child_process", () => ({
  spawn: mocked.spawn,
}));
vi.mock("../../src/platform/sandbox/backend.ts", () => ({
  prepareSandboxLaunch: mocked.prepareSandboxLaunch,
}));

import { SandboxedExecutionEnv } from "../../src/platform/sandbox/environment.ts";

class FakeChild extends EventEmitter {
  pid: number | undefined = 1;
  connected = true;
  stderr = new EventEmitter();
  send = vi.fn((_msg: unknown, cb?: (error: Error | null) => void) => {
    cb?.(null);
    return true;
  });
  kill = vi.fn(() => true);
  disconnect = vi.fn(() => {
    this.connected = false;
  });
}

afterEach(() => {
  vi.restoreAllMocks();
  mocked.spawn.mockReset();
  mocked.prepareSandboxLaunch.mockReset();
});

test("SandboxedExecutionEnv.open runs launch.cleanup when spawn throws synchronously", async () => {
  const cleanup = vi.fn(async () => {});
  mocked.prepareSandboxLaunch.mockResolvedValue({
    command: "/usr/bin/node",
    args: ["worker.mjs"],
    cwd: "/tmp/workspace",
    env: {},
    status: { mode: "workspace-write", backend: "seatbelt", available: true },
    cleanup,
  });
  mocked.spawn.mockImplementation(() => {
    throw new Error("spawn EACCES");
  });

  await expect(
    SandboxedExecutionEnv.open({ mode: "workspace-write", workspaceRoot: "/tmp/workspace" }),
  ).rejects.toThrow("spawn EACCES");
  expect(cleanup).toHaveBeenCalledOnce();
});

test("SandboxedExecutionEnv guards cancel IPC send errors and never signals process group for pid <= 1", async () => {
  const child = new FakeChild();
  const cleanup = vi.fn(async () => {});
  mocked.prepareSandboxLaunch.mockResolvedValue({
    command: "/usr/bin/node",
    args: ["worker.mjs"],
    cwd: "/tmp/workspace",
    env: {},
    status: { mode: "workspace-write", backend: "seatbelt", available: true },
    cleanup,
  });
  mocked.spawn.mockImplementation(() => {
    queueMicrotask(() => child.emit("message", { id: 0, event: "ready" }));
    return child;
  });

  const killSpy = vi.spyOn(process, "kill").mockImplementation(() => true);
  const env = await SandboxedExecutionEnv.open({
    mode: "workspace-write",
    workspaceRoot: "/tmp/workspace",
  });

  // 1) Aborting a non-exec request when cancel IPC throws synchronously must not throw.
  let sendCalls = 0;
  child.send.mockImplementation((msg: unknown, cb?: (error: Error | null) => void) => {
    sendCalls++;
    if (sendCalls === 2) {
      throw new Error("ERR_IPC_CHANNEL_CLOSED");
    }
    if ((msg as { method?: string }).method === "cleanup") {
      queueMicrotask(() =>
        child.emit("message", { id: (msg as { id: number }).id, event: "result" }),
      );
    }
    cb?.(null);
    return true;
  });

  const controller = new AbortController();
  const pendingRead = env.readTextFile(
    "/tmp/workspace/a.txt",
    withAbortSignal(controller.signal, BACKGROUND_CONTEXT),
  );
  expect(() => controller.abort()).not.toThrow();

  // 2) Aborting an exec request when pid === 1 must never call process.kill(-1) and must isolate child.kill throws.
  child.kill.mockImplementation(() => {
    throw new Error("ESRCH");
  });
  const execController = new AbortController();
  const pendingExec = env.exec(
    "echo hi",
    {},
    withAbortSignal(execController.signal, BACKGROUND_CONTEXT),
  );
  expect(() => execController.abort()).not.toThrow();
  expect(killSpy).not.toHaveBeenCalled();

  const [readResult, execResult] = await Promise.all([pendingRead, pendingExec]);
  expect(readResult.ok).toBe(false);
  expect(execResult.ok).toBe(false);
  await env.cleanup(BACKGROUND_CONTEXT);
});
