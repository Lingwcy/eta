import { expect, test } from "vite-plus/test";
import { commandReply, dispatchCommand } from "./ipc.ts";
import type { DesktopApplication } from "./bootstrap.ts";
import { CoreError } from "@eta/core/service/errors";

test.each([
  { type: "skills", cwd: 123 },
  { type: "answer-question", id: "thread", requestId: "", answers: null },
  { type: "answer-question", id: "thread", requestId: "r" },
  {
    type: "answer-question",
    id: "thread",
    requestId: "r",
    answers: [{ questionId: "q", optionIds: "a" }],
  },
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
  { type: "search-workspace-files", input: { query: 123 } },
  { type: "search-workspace-files", input: { query: "app", workspaceId: "" } },
  { type: "search-workspace-files", input: { query: "app", threadId: "" } },
  { type: "search-workspace-files", input: { query: "app", limit: 0 } },
  { type: "search-workspace-files", input: { query: "app", limit: 1.5 } },
  { type: "search-workspace-files", input: { query: "app", extra: true } },
  { type: "prepare-attachment", input: { source: { path: "" } } },
  { type: "prepare-attachment", input: { source: { data: "AA==", name: "" } } },
  { type: "prepare-attachment", input: { source: { path: "/tmp/a.txt" }, workspaceId: "" } },
  { type: "prepare-attachment", input: { source: { path: "/tmp/a.txt" }, extra: true } },
  { type: "ssh-snapshot", configPath: "" },
  { type: "ssh-snapshot", configPath: 42 },
  { type: "ssh-probe", binding: { target: "-oProxyCommand=evil" } },
  { type: "ssh-probe", binding: { target: "prod", port: 0 } },
  { type: "ssh-probe", binding: { target: "prod", unexpected: true } },
  { type: "ssh-connect-start", binding: { target: "-oProxyCommand=evil" } },
  { type: "ssh-connect-state", id: "" },
  { type: "ssh-connect-answer", id: "s1", promptId: "", value: "pw" },
  { type: "ssh-connect-cancel", id: "" },
  { type: "ssh-list-dirs", binding: { target: "prod" }, path: "" },
  { type: "settings", patch: { sshConfigPath: "" } },
  { type: "settings", patch: { sshConfigPath: 123 } },
  { type: "settings", patch: { webSearch: { provider: "unknown" } } },
  { type: "settings", patch: { webSearch: { searxngUrl: "" } } },
  { type: "settings", patch: { webSearch: { models: { "openai-codex": "" } } } },
  { type: "settings", patch: { webSearch: { models: { deepseek: "deepseek-chat" } } } },
  { type: "web-search-set-key", providerId: "openai-codex", apiKey: "secret" },
  { type: "web-search-set-key", providerId: "tavily", apiKey: "" },
  { type: "web-search-remove-key", providerId: "unknown" },
  { type: "web-search-test", providerId: "unknown" },
  {
    type: "custom-provider-save",
    input: {
      name: "Bad",
      wireApi: "unknown-wire",
      baseUrl: "https://relay.example.com/v1",
      apiKey: "do-not-echo-this-secret",
    },
  },
  {
    type: "custom-provider-save",
    input: {
      name: "Excess",
      wireApi: "openai-responses",
      baseUrl: "https://relay.example.com/v1",
      unexpected: true,
    },
  },
  { type: "custom-provider-delete", id: "" },
  { type: "custom-provider-refresh", id: "" },
  {
    type: "custom-provider-test",
    input: {
      wireApi: "openai-responses",
      baseUrl: "https://relay.example.com/v1",
      mode: "invalid-mode",
      apiKey: "do-not-echo-this-secret",
    },
  },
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

test("IPC dispatches search-workspace-files and prepare-attachment including empty query and empty mimeType", async () => {
  const searchResult = {
    status: "ready" as const,
    items: [{ path: "README.md", name: "README.md", kind: "file" as const }],
    truncated: false,
  };
  const attachmentResult = {
    status: "ready" as const,
    kind: "text" as const,
    name: "empty.rs",
    content: "",
    truncated: false,
    totalLines: 0,
    size: 0,
  };
  const application = {
    searchWorkspaceFiles: async (input: unknown) => {
      expect(input).toEqual({
        workspaceId: "ws-1",
        threadId: undefined,
        query: "",
        limit: 40,
        includeDirs: true,
      });
      return searchResult;
    },
    prepareAttachment: async (input: unknown) => {
      expect(input).toEqual({
        source: { data: "", name: "empty.rs", mimeType: "" },
        workspaceId: undefined,
        cwd: "/repo",
      });
      return attachmentResult;
    },
  } as unknown as DesktopApplication;

  await expect(
    dispatchCommand(
      application,
      structuredClone({
        type: "search-workspace-files",
        input: {
          workspaceId: "ws-1",
          threadId: undefined,
          query: "",
          limit: 40,
          includeDirs: true,
        },
      }),
    ),
  ).resolves.toEqual(searchResult);

  await expect(
    dispatchCommand(
      application,
      structuredClone({
        type: "prepare-attachment",
        input: {
          source: { data: "", name: "empty.rs", mimeType: "" },
          workspaceId: undefined,
          cwd: "/repo",
        },
      }),
    ),
  ).resolves.toEqual(attachmentResult);
});

test("withBot blocks cloud workspace file searches and strips cloud workspaceId for local attachments", async () => {
  const { withBot, DesktopBot } = await import("./bot.ts");
  const receivedAttachments: unknown[] = [];
  const local = {
    searchWorkspaceFiles: async (input: unknown) => ({
      status: "ready" as const,
      items: [
        { path: String((input as { query: string }).query), name: "q", kind: "file" as const },
      ],
      truncated: false,
    }),
    prepareAttachment: async (input: unknown) => {
      receivedAttachments.push(input);
      return {
        status: "ready" as const,
        kind: "text" as const,
        name: "doc.txt",
        content: "ok",
        truncated: false,
        totalLines: 1,
        size: 2,
      };
    },
  } as unknown as import("./bootstrap.ts").LocalDesktopApplication;
  const wrapped = withBot(local, new DesktopBot("/tmp/eta-unused-bot"));

  await expect(
    wrapped.searchWorkspaceFiles({ workspaceId: "bot:abc123:ws-1", query: "app" }),
  ).resolves.toEqual({ status: "unavailable", reason: "cloud-unsupported" });
  await expect(
    wrapped.searchWorkspaceFiles({ threadId: "bot:abc123:th-1", query: "app" }),
  ).resolves.toEqual({ status: "unavailable", reason: "cloud-unsupported" });
  await expect(
    wrapped.searchWorkspaceFiles({ workspaceId: "local-ws", query: "app" }),
  ).resolves.toMatchObject({ status: "ready" });

  await wrapped.prepareAttachment({
    source: { path: "/tmp/doc.txt" },
    workspaceId: "bot:abc123:ws-1",
  });
  expect(receivedAttachments).toEqual([
    { source: { path: "/tmp/doc.txt" }, workspaceId: undefined },
  ]);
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
    sshSnapshot: async (configPath?: string) => {
      calls.push({ kind: "snapshot", payload: configPath });
      return {
        configPath: configPath ?? "/home/user/.ssh/config",
        defaultConfigPath: "/home/user/.ssh/config",
        isDefaultConfig: !configPath,
        targets: [],
        sshAvailable: true,
        scannedAt: 1,
      };
    },
    sshProbe: async (binding: unknown) => {
      calls.push({ kind: "probe", payload: binding });
      return { ok: true, target: "prod-api", latencyMs: 12, homeDir: "/home/deploy" };
    },
    sshConnectStart: async (binding: unknown) => {
      calls.push({ kind: "connect-start", payload: binding });
      return { id: "conn-1", status: "connecting", target: "prod-api" };
    },
    sshConnectState: async (id: string) => {
      calls.push({ kind: "connect-state", payload: id });
      return {
        id,
        status: "prompt",
        target: "prod-api",
        prompt: { id: "p-1", message: "Enter passphrase:", secret: true },
      };
    },
    sshConnectAnswer: async (id: string, promptId: string, value: string) => {
      calls.push({ kind: "connect-answer", payload: [id, promptId, value] });
      return { id, status: "connecting", target: "prod-api" };
    },
    sshConnectCancel: async (id: string) => {
      calls.push({ kind: "connect-cancel", payload: id });
      return { id, status: "cancelled", target: "prod-api" };
    },
    sshListDirs: async (binding: unknown, path?: string) => {
      calls.push({ kind: "list-dirs", payload: [binding, path] });
      return {
        path: "/srv/app",
        parent: "/srv",
        entries: [{ name: "web", path: "/srv/app/web", kind: "dir" as const, hidden: false }],
      };
    },
    createThread: async (...args: Parameters<DesktopApplication["createThread"]>) => {
      calls.push({ kind: "create", payload: args });
      throw new CoreError({ code: "ModelUnavailable", message: "模型尚未配置" });
    },
  } as unknown as DesktopApplication;

  await expect(
    dispatchCommand(application, { type: "ssh-snapshot", configPath: "/home/user/.ssh/work" }),
  ).resolves.toMatchObject({ sshAvailable: true, isDefaultConfig: false });

  await expect(
    dispatchCommand(application, {
      type: "ssh-probe",
      binding: { target: "prod-api", port: 2222, user: "deploy", remoteCwd: "/srv/app" },
    }),
  ).resolves.toMatchObject({ ok: true, target: "prod-api" });

  await expect(
    dispatchCommand(application, {
      type: "ssh-connect-start",
      binding: { target: "prod-api", port: 2222 },
    }),
  ).resolves.toMatchObject({ id: "conn-1", status: "connecting" });

  await expect(
    dispatchCommand(application, { type: "ssh-connect-state", id: "conn-1" }),
  ).resolves.toMatchObject({ status: "prompt" });

  await expect(
    dispatchCommand(application, {
      type: "ssh-connect-answer",
      id: "conn-1",
      promptId: "p-1",
      value: "secret",
    }),
  ).resolves.toMatchObject({ status: "connecting" });

  await expect(
    dispatchCommand(application, { type: "ssh-connect-cancel", id: "conn-1" }),
  ).resolves.toMatchObject({ status: "cancelled" });

  await expect(
    dispatchCommand(application, {
      type: "ssh-list-dirs",
      binding: { target: "prod-api" },
      path: "/srv/app",
    }),
  ).resolves.toMatchObject({ path: "/srv/app" });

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
  expect(calls.map((c) => c.kind)).toEqual([
    "snapshot",
    "probe",
    "connect-start",
    "connect-state",
    "connect-answer",
    "connect-cancel",
    "list-dirs",
    "create",
  ]);
});

test("dispatches web-search IPC commands and webSearch settings patches", async () => {
  const calls: Array<Record<string, unknown>> = [];
  const sampleStatus = { mode: "auto" as const, providers: [] };
  const application = {
    webSearchStatus: async () => {
      calls.push({ kind: "status" });
      return sampleStatus;
    },
    setWebSearchKey: async (providerId: string, apiKey: string) => {
      calls.push({ kind: "set-key", providerId, apiKey });
      return sampleStatus;
    },
    removeWebSearchKey: async (providerId: string) => {
      calls.push({ kind: "remove-key", providerId });
      return sampleStatus;
    },
    testWebSearch: async (providerId: string) => {
      calls.push({ kind: "test", providerId });
      return {
        ok: true,
        provider: providerId,
        providerName: providerId,
        resultCount: 2,
        durationMs: 120,
      };
    },
    updateSettings: async (patch: Record<string, unknown>) => {
      calls.push({ kind: "settings", patch });
      return patch;
    },
  } as unknown as DesktopApplication;

  await expect(dispatchCommand(application, { type: "web-search-status" })).resolves.toEqual(
    sampleStatus,
  );
  await expect(
    dispatchCommand(application, {
      type: "web-search-set-key",
      providerId: "tavily",
      apiKey: "tvly-1",
    }),
  ).resolves.toEqual(sampleStatus);
  await expect(
    dispatchCommand(application, { type: "web-search-remove-key", providerId: "tavily" }),
  ).resolves.toEqual(sampleStatus);
  await expect(
    dispatchCommand(application, { type: "web-search-test", providerId: "openai-codex" }),
  ).resolves.toMatchObject({ ok: true, provider: "openai-codex" });
  await expect(
    dispatchCommand(application, {
      type: "settings",
      patch: {
        webSearch: {
          provider: "tavily",
          searxngUrl: "http://localhost:8080",
          models: { "openai-codex": "gpt-5.6-luna", google: null },
        },
      },
    }),
  ).resolves.toEqual({
    webSearch: {
      provider: "tavily",
      searxngUrl: "http://localhost:8080",
      models: { "openai-codex": "gpt-5.6-luna", google: null },
    },
  });

  expect(calls.map((c) => c.kind)).toEqual(["status", "set-key", "remove-key", "test", "settings"]);
});

test("answers and skipped questions cross IPC unchanged", async () => {
  const received: unknown[][] = [];
  const application = {
    answerQuestion: async (...args: unknown[]) => {
      received.push(args);
    },
  } as unknown as DesktopApplication;
  const answers = [
    { questionId: "a", optionIds: ["0", "1"] },
    { questionId: "b", optionIds: [], text: "typed" },
  ];
  for (const value of [answers, null])
    await dispatchCommand(application, {
      type: "answer-question",
      id: "thread",
      requestId: "r",
      answers: value,
    });
  expect(received).toEqual([
    ["thread", "r", answers],
    ["thread", "r", null],
  ]);
});

test("dispatches custom-provider IPC commands unchanged", async () => {
  const calls: Array<{ kind: string; payload: unknown }> = [];
  const summary = {
    id: "acme-relay",
    name: "Acme Relay",
    wireApi: "openai-responses" as const,
    baseUrl: "https://relay.example.com/v1",
    hasApiKey: true,
    apiKeyPreview: "sk-f…9999",
    keyOptional: false,
    headers: [{ name: "x-relay-authorization", maskedValue: "fixt…oken", secret: true }],
    modelDiscovery: true,
    manualModels: [{ id: "gpt-6.1-sol" }],
    discoveredModels: [{ id: "gpt-6.1-sol", name: "GPT-6.1 Sol" }],
    availableModelCount: 1,
  };
  const testResult = {
    ok: true,
    latencyMs: 85,
    testedModelId: "gpt-6-luna",
    discoveredModels: [{ id: "gpt-6-luna", name: "GPT-6 Luna" }],
    discoveryOk: true,
    probeOk: true,
  };
  const application = {
    saveCustomProvider: async (input: unknown) => {
      calls.push({ kind: "save", payload: input });
      return summary;
    },
    deleteCustomProvider: async (id: string) => {
      calls.push({ kind: "delete", payload: id });
    },
    testCustomProvider: async (input: unknown) => {
      calls.push({ kind: "test", payload: input });
      return testResult;
    },
    refreshCustomProvider: async (id: string) => {
      calls.push({ kind: "refresh", payload: id });
      return summary;
    },
  } as unknown as DesktopApplication;

  const saveInput = {
    name: "Acme Relay",
    wireApi: "openai-responses",
    baseUrl: "https://relay.example.com/v1",
    apiKey: "sk-fixture-secret-key-9999",
    headers: [{ name: "x-relay-authorization", value: "fixture-header-token" }],
    modelDiscovery: true,
    manualModels: [{ id: "gpt-6.1-sol" }],
    enabledModelIds: null,
  };
  await expect(
    dispatchCommand(application, { type: "custom-provider-save", input: saveInput }),
  ).resolves.toEqual(summary);

  const testInput = {
    existingProviderId: "acme-relay",
    wireApi: "openai-responses",
    baseUrl: "https://relay.example.com/v1",
    headers: [{ name: "x-relay-authorization", preserveExisting: true }],
    mode: "probe",
    testModelId: "gpt-6-luna",
  };
  await expect(
    dispatchCommand(application, { type: "custom-provider-test", input: testInput }),
  ).resolves.toEqual(testResult);

  await expect(
    dispatchCommand(application, { type: "custom-provider-refresh", id: "acme-relay" }),
  ).resolves.toEqual(summary);

  await expect(
    dispatchCommand(application, { type: "custom-provider-delete", id: "acme-relay" }),
  ).resolves.toBeUndefined();

  expect(calls).toEqual([
    { kind: "save", payload: saveInput },
    { kind: "test", payload: testInput },
    { kind: "refresh", payload: "acme-relay" },
    { kind: "delete", payload: "acme-relay" },
  ]);
});
