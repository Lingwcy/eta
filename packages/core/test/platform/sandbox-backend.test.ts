import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { findBubblewrap, sanitizedEnvironment } from "../../src/platform/sandbox/backend.ts";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "eta-sandbox-bwrap-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe("findBubblewrap", () => {
  it("ignores empty and relative PATH segments and directories named bwrap", async () => {
    const root = await makeTempDir();
    const fakeCwd = join(root, "cwd");
    const binDir = join(root, "bin");
    const dirOnlyBin = join(root, "dir-only");
    await mkdir(fakeCwd, { recursive: true });
    await mkdir(binDir, { recursive: true });
    await mkdir(join(dirOnlyBin, "bwrap"), { recursive: true });

    // Create an executable ./bwrap inside fakeCwd that an unsafe relative/empty PATH entry would pick up.
    const cwdBwrap = join(fakeCwd, "bwrap");
    await writeFile(cwdBwrap, "#!/bin/sh\nexit 0\n", "utf8");
    await chmod(cwdBwrap, 0o755);

    const realBwrap = join(binDir, "bwrap");
    await writeFile(realBwrap, "#!/bin/sh\nexit 0\n", "utf8");
    await chmod(realBwrap, 0o755);

    const originalCwd = process.cwd();
    process.chdir(fakeCwd);
    try {
      // Empty segment (leading ":") and "." must never resolve to CWD's ./bwrap.
      expect(await findBubblewrap("")).toBeUndefined();
      expect(await findBubblewrap(":.:relative/bin")).toBeUndefined();
      // A directory named bwrap in PATH must be skipped in favor of the real executable file.
      expect(await findBubblewrap(`${dirOnlyBin}:${binDir}`)).toBe(realBwrap);
      expect(await findBubblewrap(`:${dirOnlyBin}:${binDir}`)).toBe(realBwrap);
    } finally {
      process.chdir(originalCwd);
    }
  });
});

describe("sanitizedEnvironment", () => {
  it("resolves Windows mixed-case allowlisted env vars without leaking unrelated secrets", () => {
    const env = sanitizedEnvironment("/tmp/scratch", {
      Path: "C:\\Windows\\System32",
      systemroot: "C:\\Windows",
      windir: "C:\\Windows",
      pathext: ".COM;.EXE",
      OPENAI_API_KEY: "secret-should-not-leak",
    });

    expect(env).toEqual({
      PATH: "C:\\Windows\\System32",
      SystemRoot: "C:\\Windows",
      WINDIR: "C:\\Windows",
      PATHEXT: ".COM;.EXE",
      HOME: "/tmp/scratch",
      USERPROFILE: "/tmp/scratch",
      TMPDIR: "/tmp/scratch",
      TMP: "/tmp/scratch",
      TEMP: "/tmp/scratch",
      ELECTRON_RUN_AS_NODE: "1",
    });
    expect(env).not.toHaveProperty("OPENAI_API_KEY");
  });
});
