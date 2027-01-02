import { execFile } from "node:child_process";
import {
  access,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { promisify } from "node:util";
import { Effect } from "effect";
import {
  createModels,
  fauxProvider,
  fauxAssistantMessage,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import { afterEach, expect, test } from "vite-plus/test";
import { createCore } from "../../../src/client.ts";
import type { CoreClient } from "../../../src/client.ts";
import { worktreeBranchName } from "../../../src/shared/git.ts";

const run = promisify(execFile);
const git = async (cwd: string, ...args: string[]) =>
  (await run("git", ["-c", "user.name=Eta", "-c", "user.email=eta@example.com", ...args], { cwd }))
    .stdout;

const directories: string[] = [];
const clients: CoreClient[] = [];
afterEach(async () => {
  for (const client of clients.splice(0)) await client.close();
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

async function fixture(
  options: {
    empty?: boolean;
    subdirectory?: boolean;
    defaultRoot?: boolean;
    managedName?: string;
  } = {},
) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "eta-worktrees-")));
  directories.push(directory);
  const root = join(directory, "repo");
  await mkdir(join(root, "app"), { recursive: true });
  await git(root, "init", "-q", "-b", "main");
  if (!options.empty) {
    await writeFile(join(root, "README.md"), "hello\n");
    await git(root, "add", ".");
    await git(root, "commit", "-q", "-m", "init");
    await writeFile(join(root, "app", "index.ts"), "export {};\n");
    await git(root, "add", ".");
    await git(root, "commit", "-q", "-m", "app");
  }
  const models = createModels();
  const agent = fauxProvider({
    provider: "core-test",
    models: [{ id: "one" }],
    tokensPerSecond: 10000,
  });
  const titles = fauxProvider({
    provider: "core-test",
    models: [{ id: "one" }],
    tokensPerSecond: 10000,
  });
  models.setProvider({
    ...agent.provider,
    streamSimple: (model, context, options) =>
      options?.sessionId?.endsWith(":title")
        ? titles.provider.streamSimple(model, context, options)
        : agent.provider.streamSimple(model, context, options),
  });
  const core = await createCore({
    dataRoot: join(directory, "data"),
    home: directory,
    models,
    settings: {
      read: Effect.succeed({
        agentMode: "standard" as const,
        defaultThinkingLevel: "off",
        approvalReviewer: { mode: "user" },
      }),
      subscribe: () => () => {},
    },
    environment: {
      userAgent: "eta-core-test",
      shutdown: "preserve",
      ...(options.defaultRoot
        ? {}
        : { worktreeRoot: join(directory, options.managedName ?? "managed") }),
    },
  });
  clients.push(core);
  const project = await core.registerProject(options.subdirectory ? join(root, "app") : root);
  const base = (await core.workspaces(project.id))[0]!;
  return { core, directory, root, project, base, agent };
}

test("a new worktree is an isolated checkout registered as its own workspace", async () => {
  const { core, root, project, base } = await fixture();
  const created = await core.createWorktree({
    projectId: project.id,
    baseWorkspaceId: base.id,
    branch: { kind: "new", name: "eta/feature-1" },
    requestId: "create-1",
  });
  expect(created).toMatchObject({
    status: "ready",
    branch: "eta/feature-1",
    createdBranch: true,
    managed: true,
  });
  const workspace = (await core.workspaces(project.id)).find(
    (value) => value.id === created.workspaceId,
  );
  expect(workspace).toMatchObject({ kind: "worktree", cwd: created.cwd });
  await writeFile(join(created.cwd, "only-here.txt"), "x");
  await expect(access(join(root, "only-here.txt"))).rejects.toMatchObject({ code: "ENOENT" });
  expect(await core.gitRepository(created.workspaceId!)).toMatchObject({
    linkedWorktree: true,
    head: { kind: "branch", name: "eta/feature-1" },
  });
  const thread = await core.createThread(created.workspaceId!);
  expect(thread.thread.workspaceId).toBe(created.workspaceId);
});

test.skipIf(process.platform === "win32")(
  "managed worktrees under a newline path stay ready through replay and removal",
  async () => {
    const { core, project, base } = await fixture({
      managedName: "managed" + String.fromCharCode(10) + "checkouts",
    });
    const input = {
      projectId: project.id,
      baseWorkspaceId: base.id,
      branch: { kind: "new" as const, name: "eta/newline-location" },
      requestId: "newline-location",
    };
    const created = await core.createWorktree(input);
    expect(created.status).toBe("ready");
    expect(await core.listWorktrees(project.id)).toEqual([created]);
    expect(await core.createWorktree(input)).toEqual(created);
    expect(await core.gitRepository(created.workspaceId!)).toMatchObject({
      status: "ready",
      root: created.path,
      linkedWorktree: true,
    });
    expect(
      await core.removeWorktree(created.workspaceId!, "remove-newline-location"),
    ).toMatchObject({ status: "removed" });
    await expect(access(created.path)).rejects.toMatchObject({ code: "ENOENT" });
  },
);

test("creation is idempotent per request and refuses to reuse a request for other parameters", async () => {
  const { core, project, base } = await fixture();
  const input = {
    projectId: project.id,
    baseWorkspaceId: base.id,
    branch: { kind: "new" as const, name: "eta/once" },
    requestId: "same-request",
  };
  const first = await core.createWorktree(input);
  expect(await core.createWorktree(input)).toMatchObject({ workspaceId: first.workspaceId });
  await expect(
    core.createWorktree({ ...input, branch: { kind: "new", name: "eta/other" } }),
  ).rejects.toMatchObject({ code: "InvalidInput" });
  expect(
    (await core.workspaces(project.id)).filter((value) => value.kind === "worktree"),
  ).toHaveLength(1);
});

test("concurrent copies of one worktree creation share their durable receipt", async () => {
  const { core, project, base } = await fixture();
  const input = {
    projectId: project.id,
    baseWorkspaceId: base.id,
    branch: { kind: "new" as const, name: "eta/concurrent-once" },
    requestId: "concurrent-request",
  };
  const results = await Promise.allSettled([
    core.createWorktree(input),
    core.createWorktree(input),
  ]);
  expect(results.map((result) => result.status)).toEqual(["fulfilled", "fulfilled"]);
  if (results[0]!.status !== "fulfilled" || results[1]!.status !== "fulfilled") return;
  const first = results[0]!.value;
  expect(results[1]!.value).toEqual(first);
  expect(first.status).toBe("ready");
  expect(await core.listWorktrees(project.id)).toEqual([first]);
  expect(await core.createWorktree(input)).toEqual(first);
});

test("concurrent reuse of a worktree request for different branches cannot overwrite its receipt", async () => {
  const { core, project, base } = await fixture();
  const common = {
    projectId: project.id,
    baseWorkspaceId: base.id,
    requestId: "concurrent-conflict",
  };
  const results = await Promise.allSettled([
    core.createWorktree({ ...common, branch: { kind: "new", name: "eta/first" } }),
    core.createWorktree({ ...common, branch: { kind: "new", name: "eta/second" } }),
  ]);
  const successes = results.filter((result) => result.status === "fulfilled");
  const failures = results.filter((result) => result.status === "rejected");
  expect(successes).toHaveLength(1);
  expect(failures).toHaveLength(1);
  expect(failures[0]!.reason).toMatchObject({ code: "InvalidInput" });
  expect(await core.listWorktrees(project.id)).toEqual([successes[0]!.value]);
  expect(
    (await core.workspaces(project.id)).filter((value) => value.kind === "worktree"),
  ).toHaveLength(1);
});

test("a failed worktree creation releases its request for a later retry", async () => {
  const { core, root, project, base } = await fixture({ empty: true });
  const input = {
    projectId: project.id,
    baseWorkspaceId: base.id,
    branch: { kind: "new" as const, name: "eta/after-commit" },
    requestId: "retry-after-commit",
  };
  await expect(core.createWorktree(input)).rejects.toMatchObject({ code: "InvalidInput" });
  await writeFile(join(root, "README.md"), "first commit");
  await git(root, "add", ".");
  await git(root, "commit", "-q", "-m", "initial commit");
  expect(await core.createWorktree(input)).toMatchObject({ status: "ready" });
});

test.each(["toString", "constructor", "__proto__"])(
  "worktree request ID %s is not an inherited receipt",
  async (requestId) => {
    const { core, project, base } = await fixture();
    await core.createWorktree({
      projectId: project.id,
      baseWorkspaceId: base.id,
      branch: { kind: "new", name: "eta/warmup" },
      requestId: "warmup",
    });
    const input = {
      projectId: project.id,
      baseWorkspaceId: base.id,
      branch: { kind: "new" as const, name: "eta/special-request" },
      requestId,
    };
    const created = await core.createWorktree(input);
    expect(created).toMatchObject({ status: "ready", requestId });
    expect(await core.createWorktree(input)).toEqual(created);
  },
);

test.each(["toString", "constructor", "__proto__"])(
  "worktree removal request ID %s is not an inherited fingerprint",
  async (requestId) => {
    const { core, project, base } = await fixture();
    const created = await core.createWorktree({
      projectId: project.id,
      baseWorkspaceId: base.id,
      branch: { kind: "new", name: "eta/remove-special-request" },
      requestId: "create-before-special-removal",
    });
    const removed = await core.removeWorktree(created.workspaceId!, requestId);
    expect(removed.status).toBe("removed");
    expect(await core.removeWorktree(created.workspaceId!, requestId)).toEqual(removed);
    await expect(
      core.createWorktree({
        projectId: project.id,
        baseWorkspaceId: base.id,
        branch: { kind: "new", name: "eta/conflicting-request" },
        requestId,
      }),
    ).rejects.toMatchObject({ code: "InvalidInput" });
  },
);

test("branch rules: new names must be free, existing branches must not be checked out", async () => {
  const { core, root, project, base } = await fixture();
  await git(root, "branch", "existing");
  await expect(
    core.createWorktree({
      projectId: project.id,
      baseWorkspaceId: base.id,
      branch: { kind: "new", name: "existing" },
      requestId: "dupe",
    }),
  ).rejects.toMatchObject({ code: "InvalidInput" });
  await expect(
    core.createWorktree({
      projectId: project.id,
      baseWorkspaceId: base.id,
      branch: { kind: "existing", name: "main" },
      requestId: "busy",
    }),
  ).rejects.toMatchObject({ code: "Busy" });
  await expect(
    core.createWorktree({
      projectId: project.id,
      baseWorkspaceId: base.id,
      branch: { kind: "new", name: "bad..name" },
      requestId: "invalid",
    }),
  ).rejects.toMatchObject({ code: "InvalidInput" });
  expect(
    await core.createWorktree({
      projectId: project.id,
      baseWorkspaceId: base.id,
      branch: { kind: "existing", name: "existing" },
      requestId: "reuse",
    }),
  ).toMatchObject({ status: "ready", createdBranch: false });
});

test("repositories without a commit cannot create worktrees", async () => {
  const { core, project, base } = await fixture({ empty: true });
  await expect(
    core.createWorktree({
      projectId: project.id,
      baseWorkspaceId: base.id,
      branch: { kind: "new", name: "eta/x" },
      requestId: "empty",
    }),
  ).rejects.toMatchObject({ message: expect.stringContaining("还没有提交") });
});

test("a subdirectory project keeps its subdirectory and never falls back to the repository root", async () => {
  const { core, root, project, base } = await fixture({ subdirectory: true });
  const created = await core.createWorktree({
    projectId: project.id,
    baseWorkspaceId: base.id,
    branch: { kind: "new", name: "eta/sub" },
    requestId: "sub",
  });
  expect(created.cwd).toBe(join(created.path, "app"));
  const first = (await git(root, "rev-list", "--max-parents=0", "HEAD")).trim();
  await expect(
    core.createWorktree({
      projectId: project.id,
      baseWorkspaceId: base.id,
      branch: { kind: "new", name: "eta/before-app", baseRef: first },
      requestId: "before",
    }),
  ).rejects.toMatchObject({ message: expect.stringContaining("基线中不存在项目目录 app") });
  // Only the main checkout and the first worktree remain; the failed attempt was cleaned up.
  expect((await git(root, "worktree", "list")).trim().split("\n")).toHaveLength(2);
});

test("removal refuses unsaved work, keeps the branch and leaves a readable tombstone", async () => {
  const { core, root, project, base } = await fixture();
  const created = await core.createWorktree({
    projectId: project.id,
    baseWorkspaceId: base.id,
    branch: { kind: "new", name: "eta/remove-me" },
    requestId: "to-remove",
  });
  const thread = await core.createThread(created.workspaceId!);
  await writeFile(join(created.cwd, "draft.txt"), "unsaved");
  await expect(core.removeWorktree(created.workspaceId!, "remove-1")).rejects.toMatchObject({
    message: expect.stringContaining("未提交或未跟踪"),
  });
  await rm(join(created.cwd, "draft.txt"));
  await expect(core.removeWorktree(base.id, "remove-root")).rejects.toMatchObject({
    code: "InvalidInput",
  });
  const removed = await core.removeWorktree(created.workspaceId!, "remove-2");
  expect(removed).toMatchObject({ status: "removed", branch: "eta/remove-me" });
  expect(await core.removeWorktree(created.workspaceId!, "remove-2")).toMatchObject({
    status: "removed",
  });
  await expect(access(created.path)).rejects.toMatchObject({ code: "ENOENT" });
  expect(await git(root, "branch", "--list", "eta/remove-me")).toContain("eta/remove-me");
  expect((await core.threads(created.workspaceId!)).map((value) => value.id)).toContain(
    thread.thread.id,
  );
  await expect(core.createThread(created.workspaceId!)).rejects.toMatchObject({
    code: "WorkspaceUnavailable",
  });
  const resumed = await core.createWorktree({
    projectId: project.id,
    baseWorkspaceId: base.id,
    branch: { kind: "existing", name: "eta/remove-me" },
    continuesWorkspaceId: created.workspaceId!,
    requestId: "resume",
  });
  expect(resumed).toMatchObject({ status: "ready", continues: created.workspaceId });
});

test("reconcile reports external deletion and verifies worktrees registered outside Eta", async () => {
  const { core, directory, root, project, base } = await fixture();
  const created = await core.createWorktree({
    projectId: project.id,
    baseWorkspaceId: base.id,
    branch: { kind: "new", name: "eta/gone" },
    requestId: "gone",
  });
  await rm(created.path, { recursive: true, force: true });
  const external = join(directory, "external");
  await git(root, "worktree", "add", "-q", "-b", "outside", external);
  await core.registerWorkspace(project.id, external);
  const stranger = join(directory, "stranger");
  await mkdir(stranger);
  await git(stranger, "init", "-q");
  await core.registerWorkspace(project.id, stranger);
  const results = await core.reconcileWorktrees(project.id);
  expect(results).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ requestId: "gone", status: "needs_reconciliation" }),
      expect.objectContaining({ path: external, managed: false, status: "ready" }),
      expect.objectContaining({ managed: false, status: "needs_reconciliation" }),
    ]),
  );
  const adopted = results.find((value) => value.path === external)!;
  await expect(core.removeWorktree(adopted.workspaceId!, "remove-external")).rejects.toMatchObject({
    message: expect.stringContaining("不是由 Eta 创建的"),
  });
  expect(await readFile(join(external, "README.md"), "utf8")).toBe("hello\n");
});

test("default branch names are valid Git refs", () => {
  expect(worktreeBranchName("Fix login bug!", "a1b2")).toBe("eta/fix-login-bug-a1b2");
  expect(worktreeBranchName("修复登录", "a1b2")).toBe("eta/work-a1b2");
});

test("a removed workspace remains blocked if an unrelated directory appears at its old path", async () => {
  const { core, project, base } = await fixture();
  const created = await core.createWorktree({
    projectId: project.id,
    baseWorkspaceId: base.id,
    branch: { kind: "new", name: "eta/tombstone" },
    requestId: "tombstone",
  });
  const thread = await core.createThread(created.workspaceId!);
  await core.removeWorktree(created.workspaceId!, "remove-tombstone");
  await mkdir(created.path);
  expect((await core.openThread(thread.id)).snapshot.blockedReason).toContain("已移除");
  await expect(core.submit(thread.id, "Continue")).rejects.toMatchObject({
    code: "WorkspaceUnavailable",
  });
  await expect(core.createThread(created.workspaceId!)).rejects.toMatchObject({
    code: "WorkspaceUnavailable",
  });
});

test("an unrelated repository registered as a workspace cannot become this project's worktree base", async () => {
  const { core, directory, project } = await fixture();
  const other = join(directory, "unrelated");
  await mkdir(other);
  await git(other, "init", "-q");
  await git(other, "commit", "--allow-empty", "-qm", "initial");
  const workspace = await core.registerWorkspace(project.id, other);
  expect(await core.gitRepository(workspace.id)).toMatchObject({
    status: "unavailable",
    message: expect.stringContaining("不属于"),
  });
  await expect(
    core.createWorktree({
      projectId: project.id,
      baseWorkspaceId: workspace.id,
      branch: { kind: "new", name: "eta/wrong" },
      requestId: "wrong-repository",
    }),
  ).rejects.toMatchObject({ code: "InvalidInput", message: expect.stringContaining("不属于") });
});

test("a Core-created worktree supports editing and committing in the native workspace sandbox", async () => {
  const { core, directory, root, project, base, agent } = await fixture({ defaultRoot: true });
  const created = await core.createWorktree({
    projectId: project.id,
    baseWorkspaceId: base.id,
    branch: { kind: "new", name: "eta/native" },
    requestId: "native",
  });
  const thread = await core.createThread(created.workspaceId!);
  expect(created.path.startsWith(join(directory, "data-worktrees"))).toBe(true);
  agent.setResponses([
    fauxAssistantMessage(
      fauxToolCall("bash", {
        command:
          "echo proof > proof.txt && git add proof.txt && git -c user.name=Eta -c user.email=eta@example.com commit -qm native-proof",
        sandbox: { gitMetadata: true, reason: "Commit this task" },
      }),
      { stopReason: "toolUse" },
    ),
    fauxAssistantMessage("Done"),
  ]);
  const operation = await core.submit(thread.id, "Create and commit proof.txt");
  await expect
    .poll(async () => (await core.openThread(thread.id)).snapshot.approvals?.length, {
      timeout: 15000,
    })
    .toBe(1);
  const approval = (await core.openThread(thread.id)).snapshot.approvals![0]!;
  await expect(
    core.removeWorktree(created.workspaceId!, "busy-native-remove"),
  ).rejects.toMatchObject({ code: "Busy" });
  await core.decideApproval(thread.id, approval.id, true);
  await expect
    .poll(async () => (await core.operation(thread.id, operation.operationId)).status, {
      timeout: 15000,
    })
    .toBe("completed");
  expect(await readFile(join(created.cwd, "proof.txt"), "utf8")).toBe("proof\n");
  expect((await git(created.cwd, "log", "-1", "--format=%s")).trim()).toBe("native-proof");
  await expect(access(join(root, "proof.txt"))).rejects.toMatchObject({ code: "ENOENT" });
}, 30000);

test("removal retains the live branch after external checkout and refuses detached commits", async () => {
  const { core, project, base } = await fixture();
  const created = await core.createWorktree({
    projectId: project.id,
    baseWorkspaceId: base.id,
    branch: { kind: "new", name: "eta/original" },
    requestId: "live-branch",
  });
  await git(created.cwd, "switch", "-c", "eta/current");
  expect(await core.listWorktrees(project.id)).toMatchObject([{ branch: "eta/current" }]);
  await git(created.cwd, "switch", "--detach");
  await expect(core.removeWorktree(created.workspaceId!, "detached-remove")).rejects.toMatchObject({
    message: expect.stringContaining("创建分支保留"),
  });
  await git(created.cwd, "switch", "eta/current");
  expect(await core.removeWorktree(created.workspaceId!, "live-remove")).toMatchObject({
    status: "removed",
    branch: "eta/current",
  });
  expect(
    await core.createWorktree({
      projectId: project.id,
      baseWorkspaceId: base.id,
      branch: { kind: "existing", name: "eta/current" },
      continuesWorkspaceId: created.workspaceId,
      requestId: "live-resume",
    }),
  ).toMatchObject({ branch: "eta/current", status: "ready", continues: created.workspaceId });
});

test("rejects leading-dash branch names before invoking git ref validation", async () => {
  const { core, project, base } = await fixture();
  for (const name of ["--help", "-foo", "   "]) {
    await expect(
      core.createWorktree({
        projectId: project.id,
        baseWorkspaceId: base.id,
        branch: { kind: "new", name },
        requestId: `invalid-dash-${name}`,
      }),
    ).rejects.toMatchObject({ code: "InvalidInput" });
  }
});

test("removal cleans up admin metadata for externally deleted worktrees using relative gitdir paths", async () => {
  const { core, root, project, base } = await fixture();
  const created = await core.createWorktree({
    projectId: project.id,
    baseWorkspaceId: base.id,
    branch: { kind: "new", name: "eta/relative-gitdir" },
    requestId: "relative-gitdir",
  });
  const adminRoot = join(root, ".git", "worktrees");
  const adminEntries = await readdir(adminRoot);
  expect(adminEntries).toHaveLength(1);
  const entryDir = join(adminRoot, adminEntries[0]!);
  // Simulate Git 2.48+ worktree.useRelativePaths=true storing a relative gitdir pointer.
  await writeFile(join(entryDir, "gitdir"), `${relative(entryDir, join(created.path, ".git"))}\n`);
  await rm(created.path, { recursive: true, force: true });

  const removed = await core.removeWorktree(created.workspaceId!, "remove-relative-gitdir");
  expect(removed.status).toBe("removed");
  expect(await readdir(adminRoot).catch(() => [])).toEqual([]);

  // The branch must no longer be locked by stale worktree admin metadata.
  const recreated = await core.createWorktree({
    projectId: project.id,
    baseWorkspaceId: base.id,
    branch: { kind: "existing", name: "eta/relative-gitdir" },
    requestId: "recreate-relative-gitdir",
  });
  expect(recreated.status).toBe("ready");
});

test.skipIf(process.platform === "win32")(
  "settles symlinked receipt paths to canonical registered worktrees without false reconciliation",
  async () => {
    const { core, directory, project, base } = await fixture();
    const realManaged = join(directory, "managed");
    const linkManaged = join(directory, "managed-link");
    await mkdir(realManaged, { recursive: true });
    await symlink(realManaged, linkManaged);

    const created = await core.createWorktree({
      projectId: project.id,
      baseWorkspaceId: base.id,
      branch: { kind: "new", name: "eta/symlink-settle" },
      requestId: "symlink-settle",
    });
    const storePath = join(directory, "data", "git.json");
    const raw = JSON.parse(await readFile(storePath, "utf8")) as {
      worktrees: Record<string, { path: string; status: string; workspaceId?: string }>;
    };
    const leaf = created.path.slice(realManaged.length + 1);
    raw.worktrees["symlink-settle"]!.path = join(linkManaged, leaf);
    raw.worktrees["symlink-settle"]!.status = "creating";
    delete raw.worktrees["symlink-settle"]!.workspaceId;
    await writeFile(storePath, JSON.stringify(raw, null, 2));

    const settled = await core.listWorktrees(project.id);
    expect(settled).toEqual([
      expect.objectContaining({
        requestId: "symlink-settle",
        path: created.path,
        status: "ready",
      }),
    ]);
  },
);

test("failed subdirectory worktree creation deletes the newly created branch so retries can reuse its name", async () => {
  const { core, root, project, base } = await fixture({ subdirectory: true });
  const first = (await git(root, "rev-list", "--max-parents=0", "HEAD")).trim();
  await expect(
    core.createWorktree({
      projectId: project.id,
      baseWorkspaceId: base.id,
      branch: { kind: "new", name: "eta/retryable-sub", baseRef: first },
      requestId: "sub-rollback-1",
    }),
  ).rejects.toMatchObject({ message: expect.stringContaining("基线中不存在项目目录 app") });

  const branches = (await git(root, "branch", "--list", "eta/retryable-sub")).trim();
  expect(branches).toBe("");

  // Retrying with the same branch name on a valid base succeeds without branch-exists conflicts.
  const created = await core.createWorktree({
    projectId: project.id,
    baseWorkspaceId: base.id,
    branch: { kind: "new", name: "eta/retryable-sub" },
    requestId: "sub-rollback-2",
  });
  expect(created.status).toBe("ready");
  expect(created.branch).toBe("eta/retryable-sub");
});

test("settle marks creating/removing receipts with missing directories as needs_reconciliation instead of ready", async () => {
  const { core, directory, project, base } = await fixture();
  const created = await core.createWorktree({
    projectId: project.id,
    baseWorkspaceId: base.id,
    branch: { kind: "new", name: "eta/missing-dir" },
    requestId: "missing-dir",
  });
  await rm(created.path, { recursive: true, force: true });

  const storePath = join(directory, "data", "git.json");
  for (const staleStatus of ["removing", "creating"] as const) {
    const raw = JSON.parse(await readFile(storePath, "utf8")) as {
      worktrees: Record<string, { status: string; reason?: string }>;
    };
    raw.worktrees["missing-dir"]!.status = staleStatus;
    delete raw.worktrees["missing-dir"]!.reason;
    await writeFile(storePath, JSON.stringify(raw, null, 2));

    const [settled] = await core.listWorktrees(project.id);
    expect(settled).toMatchObject({
      requestId: "missing-dir",
      status: "needs_reconciliation",
    });
  }
});

test("failed removal of a needs_reconciliation worktree preserves its reconciliation status", async () => {
  const { core, directory, root, project, base } = await fixture();
  const created = await core.createWorktree({
    projectId: project.id,
    baseWorkspaceId: base.id,
    branch: { kind: "new", name: "eta/locked-reconcile" },
    requestId: "locked-reconcile",
  });
  // Lock the worktree in Git so non-forced `git worktree remove` refuses to remove it.
  await git(root, "worktree", "lock", created.path);

  const storePath = join(directory, "data", "git.json");
  const raw = JSON.parse(await readFile(storePath, "utf8")) as {
    worktrees: Record<string, { status: string; reason?: string }>;
  };
  raw.worktrees["locked-reconcile"]!.status = "needs_reconciliation";
  raw.worktrees["locked-reconcile"]!.reason = "保留核对状态";
  await writeFile(storePath, JSON.stringify(raw, null, 2));

  await expect(
    core.removeWorktree(created.workspaceId!, "remove-locked-reconcile"),
  ).rejects.toMatchObject({ code: "InvalidInput" });

  const persisted = JSON.parse(await readFile(storePath, "utf8")) as {
    worktrees: Record<string, { status: string; reason?: string }>;
  };
  expect(persisted.worktrees["locked-reconcile"]).toMatchObject({
    status: "needs_reconciliation",
    reason: "保留核对状态",
  });
});
