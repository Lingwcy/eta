import { execFile } from "node:child_process";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, expect, test } from "vite-plus/test";
import {
  clearWorkspaceFileSearchCache,
  searchWorkspaceFiles,
  type WorkspaceIndex,
} from "./workspace-search.ts";

const execFileAsync = promisify(execFile);
const tempDirs: string[] = [];

afterEach(async () => {
  clearWorkspaceFileSearchCache();
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function makeTempDir(prefix = "eta-ws-search-") {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function git(cwd: string, args: string[]) {
  await execFileAsync("git", args, {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Eta Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Eta Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
    },
  });
}

test("returns unavailable/missing for empty, invalid, missing, or non-directory cwd", async () => {
  const root = await makeTempDir();
  const filePath = join(root, "plain.txt");
  await writeFile(filePath, "hello", "utf8");

  expect(await searchWorkspaceFiles("", "foo")).toEqual({
    status: "unavailable",
    reason: "missing",
  });
  expect(await searchWorkspaceFiles("bad\0path", "foo")).toEqual({
    status: "unavailable",
    reason: "missing",
  });
  expect(await searchWorkspaceFiles(join(root, "does-not-exist"), "foo")).toEqual({
    status: "unavailable",
    reason: "missing",
  });
  expect(await searchWorkspaceFiles(filePath, "foo")).toEqual({
    status: "unavailable",
    reason: "missing",
  });
});

test("uses git ls-files in repositories and linked worktrees, honoring .gitignore and Unicode names", async () => {
  const repo = await makeTempDir("eta-ws-git-");
  await git(repo, ["init", "-q"]);
  await writeFile(join(repo, ".gitignore"), "ignored.log\nsecret/\n", "utf8");
  await mkdir(join(repo, "src", "components"), { recursive: true });
  await mkdir(join(repo, "secret"), { recursive: true });
  await mkdir(join(repo, "文档"), { recursive: true });

  await writeFile(join(repo, "src", "components", "composer.tsx"), "export {};", "utf8");
  await writeFile(join(repo, "ignored.log"), "secret", "utf8");
  await writeFile(join(repo, "secret", "keys.txt"), "secret", "utf8");
  await writeFile(join(repo, "文档", "设计.md"), "# 设计", "utf8");

  await git(repo, ["add", ".gitignore", "src/components/composer.tsx"]);
  await git(repo, ["commit", "-q", "-m", "initial"]);

  // Untracked non-ignored file should also appear.
  await writeFile(join(repo, "src", "untracked.ts"), "export const x = 1;", "utf8");

  const result = await searchWorkspaceFiles(repo, "");
  expect(result.status).toBe("ready");
  if (result.status !== "ready") return;

  const paths = result.items.map((item) => `${item.kind}:${item.path}`);
  expect(paths).toContain("file:src/components/composer.tsx");
  expect(paths).toContain("file:src/untracked.ts");
  expect(paths).toContain("file:文档/设计.md");
  expect(paths).toContain("dir:src");
  expect(paths).toContain("dir:src/components");
  expect(paths).toContain("dir:文档");
  expect(paths).not.toContain("file:ignored.log");
  expect(paths).not.toContain("file:secret/keys.txt");
  expect(paths).not.toContain("dir:secret");

  // Linked Git worktree should index its own files automatically.
  const worktreeDir = join(await makeTempDir("eta-ws-wt-"), "feature");
  await git(repo, ["worktree", "add", "-q", "-b", "feature", worktreeDir]);
  await writeFile(join(worktreeDir, "worktree-only.ts"), "export const wt = true;", "utf8");

  const wtResult = await searchWorkspaceFiles(worktreeDir, "worktree-only");
  expect(wtResult).toEqual({
    status: "ready",
    items: [{ path: "worktree-only.ts", name: "worktree-only.ts", kind: "file" }],
    truncated: false,
  });
});

test("falls back to bounded readdir walker outside git, excludes build dirs, and respects includeDirs & depth", async () => {
  const root = await makeTempDir("eta-ws-nongit-");
  await mkdir(join(root, "src", "utils"), { recursive: true });
  await mkdir(join(root, "node_modules", "pkg"), { recursive: true });
  await mkdir(join(root, "dist"), { recursive: true });
  await mkdir(join(root, ".venv", "bin"), { recursive: true });
  await mkdir(join(root, "__pycache__"), { recursive: true });
  await mkdir(join(root, "constructor"), { recursive: true });

  await writeFile(join(root, "src", "utils", "helper.ts"), "export {};", "utf8");
  await writeFile(join(root, "node_modules", "pkg", "index.js"), "", "utf8");
  await writeFile(join(root, "dist", "bundle.js"), "", "utf8");
  await writeFile(join(root, ".venv", "bin", "python"), "", "utf8");
  await writeFile(join(root, "__pycache__", "mod.pyc"), "", "utf8");
  await writeFile(join(root, "constructor", "proto.ts"), "export {};", "utf8");

  // Create a 12-level nested directory to confirm depth <= 10 cap.
  let deep = root;
  for (let i = 1; i <= 12; i++) {
    deep = join(deep, `d${i}`);
  }
  await mkdir(deep, { recursive: true });
  await writeFile(join(deep, "too-deep.ts"), "", "utf8");

  const withDirs = await searchWorkspaceFiles(root, "");
  expect(withDirs.status).toBe("ready");
  if (withDirs.status !== "ready") return;

  const paths = withDirs.items.map((item) => `${item.kind}:${item.path}`);
  expect(paths).toContain("file:src/utils/helper.ts");
  expect(paths).toContain("dir:src");
  expect(paths).toContain("dir:src/utils");
  expect(paths).toContain("file:constructor/proto.ts");
  expect(paths).toContain("dir:constructor");
  expect(paths).not.toContain("file:node_modules/pkg/index.js");
  expect(paths).not.toContain("file:dist/bundle.js");
  expect(paths).not.toContain("file:.venv/bin/python");
  expect(paths).not.toContain("file:__pycache__/mod.pyc");
  expect(withDirs.truncated).toBe(true);
  expect(paths.some((p) => p.includes("too-deep.ts"))).toBe(false);

  const filesOnly = await searchWorkspaceFiles(root, "", { includeDirs: false });
  expect(filesOnly.status).toBe("ready");
  if (filesOnly.status !== "ready") return;
  expect(filesOnly.items.every((item) => item.kind === "file")).toBe(true);
});

test("ranks exact basename > basename prefix > path-segment boundary > subsequence with shorter-path tie-break and clamped limit", async () => {
  const root = await makeTempDir("eta-ws-rank-");
  await mkdir(join(root, "a"), { recursive: true });
  await mkdir(join(root, "deep", "nested"), { recursive: true });
  await mkdir(join(root, "src", "foo"), { recursive: true });

  await writeFile(join(root, "foo"), "", "utf8");
  await writeFile(join(root, "deep", "nested", "foo"), "", "utf8");
  await writeFile(join(root, "foo-bar.ts"), "", "utf8");
  await writeFile(join(root, "a", "my-foo.ts"), "", "utf8");
  await writeFile(join(root, "src", "foo", "index.ts"), "", "utf8");
  await writeFile(join(root, "a", "f_o_o.ts"), "", "utf8");

  const result = await searchWorkspaceFiles(root, "foo", { includeDirs: false });
  expect(result.status).toBe("ready");
  if (result.status !== "ready") return;

  const ranked = result.items.map((item) => item.path);
  expect(ranked[0]).toBe("foo");
  expect(ranked[1]).toBe("deep/nested/foo");
  expect(ranked[2]).toBe("foo-bar.ts");
  // Boundary matches come before subsequence match.
  const myFooIndex = ranked.indexOf("a/my-foo.ts");
  const segIndex = ranked.indexOf("src/foo/index.ts");
  const subseqIndex = ranked.indexOf("a/f_o_o.ts");
  expect(myFooIndex).toBeGreaterThan(2);
  expect(segIndex).toBeGreaterThan(2);
  expect(subseqIndex).toBeGreaterThan(Math.max(myFooIndex, segIndex));

  // Limit clamping: minimum 1, truncated true when more matches exist.
  const limited = await searchWorkspaceFiles(root, "foo", { limit: 0, includeDirs: false });
  expect(limited).toEqual({
    status: "ready",
    items: [{ path: "foo", name: "foo", kind: "file" }],
    truncated: true,
  });

  // Trailing :line suffix fallback still finds the file.
  const withLine = await searchWorkspaceFiles(root, "foo-bar.ts:42", { includeDirs: false });
  expect(withLine).toEqual({
    status: "ready",
    items: [{ path: "foo-bar.ts", name: "foo-bar.ts", kind: "file" }],
    truncated: false,
  });
});

test("coalesces in-flight builds, prevents stale invalidation commits, honors TTL, and enforces LRU cap 8", async () => {
  const dirs = await Promise.all(
    Array.from({ length: 9 }, (_, i) => makeTempDir(`eta-ws-lru-${i}-`)),
  );
  const makeIndex = (tag: string): WorkspaceIndex => ({
    files: [
      {
        path: `${tag}.ts`,
        lowerPath: `${tag}.ts`,
        name: `${tag}.ts`,
        lowerName: `${tag}.ts`,
        kind: "file",
        depth: 0,
      },
    ],
    dirs: [],
    truncated: false,
  });

  // 1. In-flight coalescing + stale invalidation guard.
  let now = 1_000;
  let buildCount = 0;
  const started1 = Promise.withResolvers<void>();
  const started2 = Promise.withResolvers<void>();
  const gate1 = Promise.withResolvers<WorkspaceIndex>();
  const gate2 = Promise.withResolvers<WorkspaceIndex>();
  const slowBuilder = () => {
    buildCount++;
    if (buildCount === 1) {
      started1.resolve();
      return gate1.promise;
    }
    started2.resolve();
    return gate2.promise;
  };

  const p1 = searchWorkspaceFiles(dirs[0]!, "", { _now: () => now, _buildIndex: slowBuilder });
  await started1.promise;
  // Second concurrent call joins the already in-flight load rather than starting a second build.
  const p2 = searchWorkspaceFiles(dirs[0]!, "", { _now: () => now, _buildIndex: slowBuilder });
  await Promise.resolve();
  expect(buildCount).toBe(1);

  // Invalidate while p1/p2 are still in flight, then start a replacement load.
  clearWorkspaceFileSearchCache();
  const p3 = searchWorkspaceFiles(dirs[0]!, "", { _now: () => now, _buildIndex: slowBuilder });
  await started2.promise;
  expect(buildCount).toBe(2);

  // Resolve the fresh build first, then the stale one later: stale result must NOT overwrite cache!
  gate2.resolve(makeIndex("fresh"));
  expect(await p3).toMatchObject({
    status: "ready",
    items: [{ path: "fresh.ts" }],
  });

  gate1.resolve(makeIndex("stale"));
  await Promise.all([p1, p2]);

  // Next read within TTL must still serve "fresh", not "stale".
  const cached = await searchWorkspaceFiles(dirs[0]!, "", {
    _now: () => now + 5_000,
    _buildIndex: async () => {
      throw new Error("should have hit fresh cache");
    },
  });
  expect(cached).toMatchObject({
    status: "ready",
    items: [{ path: "fresh.ts" }],
  });

  // 2. TTL expiry (15s) triggers rebuild.
  let rebuilt = 0;
  const afterTtl = await searchWorkspaceFiles(dirs[0]!, "", {
    _now: () => now + 16_000,
    _buildIndex: async () => {
      rebuilt++;
      return makeIndex("rebuilt");
    },
  });
  expect(rebuilt).toBe(1);
  expect(afterTtl).toMatchObject({ status: "ready", items: [{ path: "rebuilt.ts" }] });

  // 3. LRU cap 8 evicts least-recently-used cwd when a 9th cwd is indexed.
  clearWorkspaceFileSearchCache();
  now = 100_000;
  const hits = new Map<string, number>();
  const countingBuilder = async (cwd: string) => {
    hits.set(cwd, (hits.get(cwd) ?? 0) + 1);
    return makeIndex(`d-${hits.size}`);
  };

  for (let i = 0; i < 8; i++) {
    await searchWorkspaceFiles(dirs[i]!, "", { _now: () => now, _buildIndex: countingBuilder });
  }
  // Touch dirs[0] so dirs[1] becomes the least recently used.
  await searchWorkspaceFiles(dirs[0]!, "", { _now: () => now + 100, _buildIndex: countingBuilder });
  // Insert 9th dir -> evicts dirs[1].
  await searchWorkspaceFiles(dirs[8]!, "", { _now: () => now + 200, _buildIndex: countingBuilder });

  // dirs[0] should still be cached; dirs[1] should trigger a second build.
  const callsBefore = [...hits.values()].reduce((sum, n) => sum + n, 0);
  await searchWorkspaceFiles(dirs[0]!, "", { _now: () => now + 300, _buildIndex: countingBuilder });
  expect([...hits.values()].reduce((sum, n) => sum + n, 0)).toBe(callsBefore);

  await searchWorkspaceFiles(dirs[1]!, "", { _now: () => now + 400, _buildIndex: countingBuilder });
  expect([...hits.values()].reduce((sum, n) => sum + n, 0)).toBe(callsBefore + 1);
});

test("clearWorkspaceFileSearchCache invalidates symlinked cwd entries both live and after deletion", async () => {
  const root = await makeTempDir("eta-ws-symlink-");
  const targetDir = join(root, "real-workspace");
  const linkDir = join(root, "link-workspace");
  await mkdir(targetDir, { recursive: true });
  await writeFile(join(targetDir, "first.ts"), "export {};", "utf8");
  await symlink(targetDir, linkDir, process.platform === "win32" ? "junction" : "dir");

  let buildCount = 0;
  const builder = async (): Promise<WorkspaceIndex> => {
    buildCount += 1;
    const tag = `build-${buildCount}.ts`;
    return {
      files: [
        {
          path: tag,
          lowerPath: tag,
          name: tag,
          lowerName: tag,
          kind: "file",
          depth: 0,
        },
      ],
      dirs: [],
      truncated: false,
    };
  };

  const now = 50_000;
  const first = await searchWorkspaceFiles(linkDir, "", { _now: () => now, _buildIndex: builder });
  expect(first).toMatchObject({ status: "ready", items: [{ path: "build-1.ts" }] });
  expect(buildCount).toBe(1);

  // Clearing by the symlink path must evict the canonical cache key.
  clearWorkspaceFileSearchCache(linkDir);
  const second = await searchWorkspaceFiles(linkDir, "", {
    _now: () => now + 1_000,
    _buildIndex: builder,
  });
  expect(second).toMatchObject({ status: "ready", items: [{ path: "build-2.ts" }] });
  expect(buildCount).toBe(2);

  // Removing the target dir causes stat() to fail and evict the canonical key even after deletion.
  await rm(targetDir, { recursive: true, force: true });
  expect(
    await searchWorkspaceFiles(linkDir, "", { _now: () => now + 2_000, _buildIndex: builder }),
  ).toEqual({ status: "unavailable", reason: "missing" });

  // Recreating the target directory must trigger a fresh build instead of returning stale build-2.
  await mkdir(targetDir, { recursive: true });
  const third = await searchWorkspaceFiles(linkDir, "", {
    _now: () => now + 3_000,
    _buildIndex: builder,
  });
  expect(third).toMatchObject({ status: "ready", items: [{ path: "build-3.ts" }] });
  expect(buildCount).toBe(3);
});
