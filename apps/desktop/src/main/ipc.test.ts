import { expect, test } from "vite-plus/test";
import { commandReply, dispatchCommand } from "./ipc.ts";
import type { DesktopApplication } from "./bootstrap.ts";
import { CoreError } from "@eta/core/service/errors";

test.each([
  { type: "skills", cwd: 123 },
  { type: "open-skills-directory", path: "" },
  { type: "open-skills-directory", path: "/skills", cwd: 123 },
  { type: "open-skills-directory", path: "/skills", create: true },
  { type: "unload-skill", id: "thread", name: "" },
  { type: "settings", patch: { skillDirectories: [""] } },
  { type: "settings", patch: { disabledSkills: "review" } },
  { type: "settings", patch: { skillsEnabled: "yes" } },
  { type: "settings", patch: { agentThinkingVariant: "unknown" } },
  { type: "settings", patch: { agentThinkingVariant: null } },
  { type: "settings", patch: { seasonalTheme: "monsoon" } },
  { type: "move-thread", id: "thread", projectId: "" },
  { type: "move-thread", id: "thread", projectId: { path: "/project" } },
  { type: "delete-thread", id: "" },
  { type: "operation", id: "thread", operationId: "" },
  { type: "operation", id: "", operationId: "42" },
  { type: "operation", id: "thread", operationId: 42 },
  { type: "operation", id: "thread", operationId: "42", path: "/arbitrary-path" },
  { type: "create", workspaceId: "", requestId: "request" },
  {
    type: "create",
    workspaceId: "workspace",
    requestId: "request",
    configuration: {
      provider: "test",
      modelId: "model",
      thinkingLevel: "off",
      sandboxMode: "unknown",
    },
  },
  { type: "register-project", rootPath: "", name: "Project" },
  { type: "register-project", rootPath: "/project", name: 42 },
  { type: "archive", id: "thread", archived: "yes" },
  { type: "credential", provider: 1, key: "do-not-echo-this-secret" },
  { type: "settings", patch: { defaultThinkingLevel: "not-a-level" } },
  { type: "settings", patch: { credentialsPath: "/arbitrary-path" } },
  { type: "login-start", provider: "openai", method: "password" },
  { type: "login-answer", id: "id", promptId: "prompt", value: { key: "do-not-echo-this-secret" } },
  { type: "logout", provider: "openai", method: "wrong" },
  { type: "login-cancel", id: "" },
  { type: "settings", patch: { disabledTools: ["unknown-tool"] } },
  { type: "settings", patch: { disabledTools: "bash" } },
  { type: "settings", patch: { titleModel: { provider: "test" } } },
  { type: "settings", patch: { titleModel: { provider: "", modelId: "small" } } },
  { type: "settings", patch: { titleModel: "small" } },
  { type: "settings", patch: { approvalReviewer: { mode: "unknown" } } },
  { type: "settings", patch: { approvalReviewer: { mode: "auto", model: { provider: "test" } } } },
  {
    type: "settings",
    patch: { approvalReviewer: { mode: "auto", model: { provider: "", modelId: "one" } } },
  },
  { type: "settings", patch: { approvalReviewer: { mode: "auto", thinkingLevel: "unknown" } } },
  { type: "settings", patch: { approvalReviewer: { mode: "auto", unexpected: true } } },
  { type: "submit", id: "thread", prompt: "Hello", requestId: "id", images: null },
  { type: "submit", id: "thread", prompt: "Hello", requestId: "id", images: "not-an-array" },
  { type: "prepare-image", source: { path: "shot.png" }, provider: 123 },
  { type: "not-a-command" },
  { type: "github-query", input: { projectId: "project", kind: "commits", state: "open" } },
  { type: "github-query", input: { projectId: "project", kind: "pulls", state: "merged" } },
  {
    type: "github-query",
    input: { projectId: "project", kind: "issues", state: "all", owner: "arbitrary" },
  },
  { type: "github-query", input: { projectId: "", kind: "issues", state: "open" } },
  { type: "workspace-changes", input: { workspaceId: "workspace", scope: "unknown" } },
  { type: "workspace-changes", input: { workspaceId: "", scope: "all" } },
  { type: "workspace-changes", input: { workspaceId: "workspace", scope: "all", path: "/secret" } },
  {
    type: "workspace-file-diff",
    input: { workspaceId: "workspace", scope: "all", entryId: "file" },
  },
  {
    type: "workspace-file-diff",
    input: { workspaceId: "workspace", scope: "staged", entryId: "", expectedRevision: "revision" },
  },
  {
    type: "workspace-file-diff",
    input: {
      workspaceId: "workspace",
      scope: "unstaged",
      entryId: "file",
      expectedRevision: "revision",
      path: "/secret",
    },
  },
  { type: "file-change-diff", input: { threadId: "thread", changeId: "" } },
  {
    type: "file-change-diff",
    input: { threadId: "thread", changeId: "change", workspaceId: "other" },
  },
  { type: "storage", path: "/arbitrary-path" },
  { type: "reveal-storage", target: { kind: "configuration", id: "" } },
  { type: "reveal-storage", target: { kind: "sessions", path: "/arbitrary-path" } },
  { type: "reveal-storage", target: { kind: "unknown" } },
  { type: "read-workspace-file", input: { path: "" } },
  { type: "read-workspace-file", input: { path: "src/main.ts", workspaceId: "" } },
  { type: "read-workspace-file", input: { path: "src/main.ts", extra: true } },
  { type: "ssh-snapshot", refresh: "yes" },
  { type: "ssh-probe", binding: { target: "-oProxyCommand=evil" } },
  { type: "ssh-probe", binding: { target: "prod", port: 0 } },
  { type: "ssh-probe", binding: { target: "prod", unexpected: true } },
  { type: "settings", patch: { sshMultiplex: "yes" } },
  { type: "settings", patch: { sshIncludeKnownHosts: 1 } },
  { type: "settings", patch: { sshExtraConfigPaths: [""] } },
  { type: "settings", patch: { sshSavedHosts: [{ target: "-oProxyCommand=evil" }] } },
  {
    type: "create",
    workspaceId: null,
    requestId: "request",
    environment: "ssh",
    configuration: {
      provider: "test",
      modelId: "model",
      thinkingLevel: "off",
      ssh: { target: "-oProxyCommand=evil" },
    },
  },
])(
  "untrusted command payloads fail before reaching application services: $type",
  async (command) => {
    const reply = await commandReply(() => dispatchCommand({} as DesktopApplication, command));
    expect(reply).toEqual({
      ok: false,
      error: { code: "InvalidInput", message: "请求参数无效", retryable: false },
    });
    expect(JSON.stringify(reply)).not.toContain("do-not-echo-this-secret");
  },
);
test("thread creation accepts the sandbox configuration sent by the composer", async () => {
  const configuration = {
    provider: "test",
    modelId: "model",
    thinkingLevel: "off",
    sandboxMode: "read-only",
  };
  const application = {
    createThread: async (...args: Parameters<DesktopApplication["createThread"]>) => {
      expect(args[2]).toEqual(configuration);
      throw new CoreError({ code: "ModelUnavailable", message: "模型尚未配置" });
    },
  } satisfies Pick<DesktopApplication, "createThread">;
  const reply = await commandReply(() =>
    dispatchCommand(application as unknown as DesktopApplication, {
      type: "create",
      workspaceId: "workspace",
      requestId: "request",
      configuration,
    }),
  );
  expect(reply).toEqual({
    ok: false,
    error: { code: "ModelUnavailable", message: "模型尚未配置", retryable: true },
  });
});
test.each(["Busy", "SandboxUnavailable"] as const)(
  "%s and retryability survive Electron's JSON boundary",
  async (code) => {
    const reply = await commandReply(async () => {
      throw new CoreError({ code, message: "当前执行环境不可用" });
    });
    expect(reply).toEqual({
      ok: false,
      error: { code, message: "当前执行环境不可用", retryable: true },
    });
  },
);

test("image preparation accepts Electron's undefined optional fields and returns a real image block", async () => {
  const { processImage } = await import("@eta/core/node/images");
  const data =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAX+XDSwAAAABJRU5ErkJggg==";
  const application = {
    prepareImage: async (source: { data: string; name: string }) =>
      processImage(Buffer.from(source.data, "base64"), source.name),
  } as DesktopApplication;
  const image = await dispatchCommand(
    application,
    structuredClone({
      type: "prepare-image",
      source: { data, name: "clipboard.png" },
      cwd: undefined,
      provider: undefined,
      modelId: undefined,
    }),
  );
  expect(image).toMatchObject({ type: "image", mimeType: "image/png", data });
});

test.each([
  { type: "github-identity" },
  { type: "github-identity", projectId: "" },
  { type: "list-worktrees" },
  { type: "list-worktrees", projectId: 42 },
  { type: "list-worktrees", projectId: "project", extra: true },
  { type: "reconcile-worktrees", projectId: "" },
  { type: "reconcile-worktrees", projectId: "project", path: "/arbitrary-path" },
])("project-scoped commands reject malformed payloads: %j", async (command) => {
  const reply = await commandReply(() => dispatchCommand({} as DesktopApplication, command));
  expect(reply).toEqual({
    ok: false,
    error: { code: "InvalidInput", message: "请求参数无效", retryable: false },
  });
});

test("project-scoped identity and worktree commands reach their services unchanged", async () => {
  const calls: unknown[][] = [];
  const identity = { login: "octocat" };
  const worktrees = [{ id: "worktree" }];
  const reconciled = [{ id: "reconciled" }];
  const application = {
    githubIdentity: async (projectId: string) => {
      calls.push(["githubIdentity", projectId]);
      return identity;
    },
    listWorktrees: async (projectId: string) => {
      calls.push(["listWorktrees", projectId]);
      return worktrees;
    },
    reconcileWorktrees: async (projectId: string) => {
      calls.push(["reconcileWorktrees", projectId]);
      return reconciled;
    },
  } as unknown as DesktopApplication;
  await expect(
    dispatchCommand(
      application,
      structuredClone({ type: "github-identity", projectId: "project" }),
    ),
  ).resolves.toBe(identity);
  await expect(
    dispatchCommand(application, structuredClone({ type: "list-worktrees", projectId: "project" })),
  ).resolves.toBe(worktrees);
  await expect(
    dispatchCommand(
      application,
      structuredClone({ type: "reconcile-worktrees", projectId: "project" }),
    ),
  ).resolves.toBe(reconciled);
  expect(calls).toEqual([
    ["githubIdentity", "project"],
    ["listWorktrees", "project"],
    ["reconcileWorktrees", "project"],
  ]);
});

test.each(["steer", "followUp"])(
  "IPC preserves streaming mode %s and attachment/request argument order",
  async (whenBusy) => {
    let received: unknown[] = [];
    const application = {
      submit: async (...args: unknown[]) => {
        received = args;
        return { operationId: "42", kind: "run", startedAt: 1, status: "queued" };
      },
    } as unknown as DesktopApplication;
    const images = [{ type: "image", data: "AA==", mimeType: "image/png", name: "constraint.png" }];
    expect(
      await dispatchCommand(application, {
        type: "submit",
        id: "thread",
        prompt: "later",
        requestId: "request",
        images,
        whenBusy,
      }),
    ).toMatchObject({ operationId: "42", status: "queued" });
    expect(received).toEqual(["thread", "later", "request", images, whenBusy]);
  },
);

test("IPC withdrawal returns the authoritative already-placed result", async () => {
  const application = {
    withdrawInput: async (id: string, operationId: string) => {
      expect([id, operationId]).toEqual(["thread", "42"]);
      return { status: "already_placed" };
    },
  } as unknown as DesktopApplication;
  expect(
    await dispatchCommand(application, { type: "withdraw-input", id: "thread", operationId: "42" }),
  ).toEqual({ status: "already_placed" });
});

test("IPC dispatches read-workspace-file inputs to the application service", async () => {
  const preview = {
    status: "ready",
    absolutePath: "/repo/src/main.ts",
    displayPath: "src/main.ts",
    name: "main.ts",
    content: "export {};",
    truncated: false,
    totalLines: 1,
    size: 10,
  };
  const application = {
    readWorkspaceFile: async (input: { workspaceId?: string; path: string }) => {
      expect(input).toEqual({ workspaceId: "ws-1", path: "src/main.ts" });
      return preview;
    },
  } as unknown as DesktopApplication;
  expect(
    await dispatchCommand(application, {
      type: "read-workspace-file",
      input: { workspaceId: "ws-1", path: "src/main.ts" },
    }),
  ).toEqual(preview);
});

test("IPC dispatches compute commands and rejects invalid compute payloads", async () => {
  const received: unknown[] = [];
  const application = {
    computeStartTunnel: async (input: unknown) => {
      received.push(input);
      return { id: "t-1", status: "starting" };
    },
    computeRunPlugin: async (input: unknown) => {
      received.push(input);
      return { id: "r-1", status: "succeeded" };
    },
  } as unknown as DesktopApplication;

  expect(
    await dispatchCommand(application, {
      type: "compute-start-tunnel",
      input: { sessionName: "train-gpu", localPort: 8080, remotePort: 8080 },
    }),
  ).toEqual({ id: "t-1", status: "starting" });

  expect(
    await dispatchCommand(application, {
      type: "compute-run-plugin",
      input: {
        sessionName: "train-gpu",
        pluginId: "deploy-gguf",
        params: { repoId: "Qwen/Qwen2.5-7B-Instruct-GGUF", port: 8080 },
        autoForwardPort: true,
        localPort: 18080,
      },
    }),
  ).toEqual({ id: "r-1", status: "succeeded" });

  expect(received).toHaveLength(2);
  await expect(
    dispatchCommand(application, {
      type: "compute-start-tunnel",
      input: { sessionName: "train-gpu", localPort: 8080.5, remotePort: 8080 },
    }),
  ).rejects.toThrow();

  const added: unknown[] = [];
  const started: unknown[] = [];
  const multiApp = {
    computeAddAccount: async (input: unknown) => {
      added.push(input);
      return { ok: true };
    },
    computeStartSession: async (accountId: string, sessionName: string) => {
      started.push({ accountId, sessionName });
      return { ok: true };
    },
  } as unknown as DesktopApplication;

  await dispatchCommand(multiApp, {
    type: "compute-add-account",
    input: { provider: "autodl", label: "AutoDL", authStrategy: "token", apiKey: "tok" },
  });
  await dispatchCommand(multiApp, {
    type: "compute-start-session",
    accountId: "autodl-1",
    sessionName: "pro-abc",
  });
  expect(added).toEqual([
    { provider: "autodl", label: "AutoDL", authStrategy: "token", apiKey: "tok" },
  ]);
  expect(started).toEqual([{ accountId: "autodl-1", sessionName: "pro-abc" }]);

  await expect(
    dispatchCommand(multiApp, {
      type: "compute-add-account",
      input: { provider: "unknown-cloud", label: "Bad" },
    }),
  ).rejects.toThrow();
});

test("SSH commands validate bindings and forward snapshot, probe, and create requests", async () => {
  const calls: Array<{ kind: string; payload: unknown }> = [];
  const application = {
    sshSnapshot: async (refresh?: boolean) => {
      calls.push({ kind: "snapshot", payload: refresh });
      return {
        targets: [],
        keys: [],
        agentKeys: [],
        agentAvailable: true,
        sshAvailable: true,
        scannedAt: 1,
        scannedSources: [],
      };
    },
    sshProbe: async (binding: unknown) => {
      calls.push({ kind: "probe", payload: binding });
      return { ok: true, target: "prod-api", latencyMs: 12, homeDir: "/home/deploy" };
    },
    createThread: async (...args: Parameters<DesktopApplication["createThread"]>) => {
      calls.push({ kind: "create", payload: args });
      throw new CoreError({ code: "ModelUnavailable", message: "模型尚未配置" });
    },
  } as unknown as DesktopApplication;

  await expect(
    dispatchCommand(application, { type: "ssh-snapshot", refresh: true }),
  ).resolves.toMatchObject({ sshAvailable: true });

  await expect(
    dispatchCommand(application, {
      type: "ssh-probe",
      binding: { target: "prod-api", port: 2222, user: "deploy", remoteCwd: "/srv/app" },
    }),
  ).resolves.toMatchObject({ ok: true, target: "prod-api" });

  const createReply = await commandReply(() =>
    dispatchCommand(application, {
      type: "create",
      workspaceId: null,
      requestId: "req-ssh",
      environment: "ssh",
      configuration: {
        provider: "openai",
        modelId: "gpt-5",
        thinkingLevel: "off",
        ssh: { target: "prod-api", host: "10.0.0.5", user: "deploy", port: 2222 },
      },
    }),
  );
  expect(createReply).toEqual({
    ok: false,
    error: { code: "ModelUnavailable", message: "模型尚未配置", retryable: true },
  });
  expect(calls.map((c) => c.kind)).toEqual(["snapshot", "probe", "create"]);
});
