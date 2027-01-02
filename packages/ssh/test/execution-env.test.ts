import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { SshExecutionEnv } from "../src/execution-env.ts";
import { probeSshTarget } from "../src/transport.ts";

const tempDirs: string[] = [];

async function makeFixture(): Promise<{ fakeSsh: string; remoteRoot: string }> {
  const dir = await mkdtemp(join(tmpdir(), "eta-ssh-env-test-"));
  tempDirs.push(dir);
  const remoteRoot = join(dir, "remote-home");
  await mkdir(remoteRoot, { recursive: true });

  // Fake OpenSSH executable that validates `-- <target> <command>` and runs `<command>`
  // locally with HOME pinned to our isolated fixture directory.
  const fakeSsh = join(dir, "fake-ssh");
  const script = `#!/usr/bin/env node
const { spawn } = require("node:child_process");
const args = process.argv.slice(2);
const dashIndex = args.indexOf("--");
if (dashIndex === -1 || dashIndex + 1 >= args.length) {
  process.stderr.write("fake-ssh: missing -- terminator\\n");
  process.exit(255);
}
if (args.includes("-O")) {
  process.exit(0);
}
const target = args[dashIndex + 1];
const remoteCmd = args.slice(dashIndex + 2).join(" ");
if (target === "auth-fail") {
  process.stderr.write("Permission denied (publickey).\\n");
  process.exit(255);
}
if (!remoteCmd) {
  process.exit(0);
}
const child = spawn("/bin/sh", ["-c", remoteCmd], {
  stdio: "inherit",
  env: { ...process.env, HOME: ${JSON.stringify(remoteRoot)} },
});
child.on("close", (code) => process.exit(code ?? 1));
`;
  await writeFile(fakeSsh, script, "utf8");
  await chmod(fakeSsh, 0o755);
  return { fakeSsh, remoteRoot };
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe("SshExecutionEnv and probeSshTarget", () => {
  it("probes reachability, resolves remote metadata, and classifies auth failures", async () => {
    const { fakeSsh, remoteRoot } = await makeFixture();

    const okResult = await probeSshTarget(
      { target: "dev-box", remoteCwd: "~" },
      { sshBinary: fakeSsh, multiplex: false },
    );
    expect(okResult.ok).toBe(true);
    expect(okResult.homeDir).toBe(remoteRoot);
    expect(okResult.cwd).toBe(remoteRoot);
    expect(okResult.platform).toBeTruthy();

    const authFail = await probeSshTarget(
      { target: "auth-fail" },
      { sshBinary: fakeSsh, multiplex: false },
    );
    expect(authFail.ok).toBe(false);
    expect(authFail.errorCode).toBe("auth_failed");
  });

  it("executes shell commands, argv arrays, streaming UTF-8, non-zero exit codes, and abort", async () => {
    const { fakeSsh, remoteRoot } = await makeFixture();
    const env = new SshExecutionEnv({
      binding: { target: "dev-box", remoteCwd: remoteRoot },
      sshBinary: fakeSsh,
      multiplex: false,
      remoteHome: remoteRoot,
    });

    try {
      const chunks: Array<{ text: string; stream: string }> = [];
      const res = await env.exec(
        "printf '你好世界\\n' && printf 'warn\\n' >&2",
        {
          onOutput: (text, _ctx, info) => chunks.push({ text, stream: info.stream }),
        },
        BACKGROUND_CONTEXT,
      );
      expect(res.ok).toBe(true);
      if (res.ok) expect(res.value.exitCode).toBe(0);
      expect(
        chunks
          .filter((c) => c.stream === "stdout")
          .map((c) => c.text)
          .join(""),
      ).toBe("你好世界\n");
      expect(
        chunks
          .filter((c) => c.stream === "stderr")
          .map((c) => c.text)
          .join(""),
      ).toBe("warn\n");

      // Argv form passes special characters unparsed by the shell.
      let argvOut = "";
      const argvRes = await env.exec(
        ["printf", "%s", "$(echo should-not-expand) 'quoted'"],
        {
          onOutput: (text) => {
            argvOut += text;
          },
        },
        BACKGROUND_CONTEXT,
      );
      expect(argvRes.ok).toBe(true);
      expect(argvOut).toBe("$(echo should-not-expand) 'quoted'");

      // Non-zero exit codes are faithfully preserved.
      const failRes = await env.exec("exit 7", undefined, BACKGROUND_CONTEXT);
      expect(failRes.ok).toBe(true);
      if (failRes.ok) expect(failRes.value.exitCode).toBe(7);

      // Abort cancels running remote command promptly.
      const controller = new AbortController();
      setTimeout(() => controller.abort(), 120);
      const abortRes = await env.exec(
        "sleep 10",
        undefined,
        withAbortSignal(controller.signal, BACKGROUND_CONTEXT),
      );
      expect(abortRes.ok).toBe(false);
      if (!abortRes.ok) expect(abortRes.error.code).toBe("aborted");
    } finally {
      await env.cleanup(BACKGROUND_CONTEXT);
    }
  });

  it("supports FileSystem read/write/append/truncate/rename/listDir/binaryReader/remove", async () => {
    const { fakeSsh, remoteRoot } = await makeFixture();
    const env = new SshExecutionEnv({
      binding: { target: "dev-box", remoteCwd: remoteRoot },
      sshBinary: fakeSsh,
      multiplex: false,
      remoteHome: remoteRoot,
    });

    try {
      const mkRes = await env.createDir("sub/nested", { recursive: true }, BACKGROUND_CONTEXT);
      expect(mkRes.ok).toBe(true);

      const writeRes = await env.writeFile(
        "sub/nested/hello.txt",
        "line1\nline2\nline3",
        BACKGROUND_CONTEXT,
      );
      expect(writeRes.ok).toBe(true);

      const appendRes = await env.appendFile("sub/nested/hello.txt", "\nline4", BACKGROUND_CONTEXT);
      expect(appendRes.ok).toBe(true);

      const text = await env.readTextFile("sub/nested/hello.txt", BACKGROUND_CONTEXT);
      expect(text).toEqual({ ok: true, value: "line1\nline2\nline3\nline4" });

      const lines = await env.readTextLines(
        "sub/nested/hello.txt",
        { maxLines: 2 },
        BACKGROUND_CONTEXT,
      );
      expect(lines).toEqual({ ok: true, value: ["line1", "line2"] });

      // BinaryReader positional read & line scan
      const readerRes = await env.openBinaryReader(
        "sub/nested/hello.txt",
        undefined,
        BACKGROUND_CONTEXT,
      );
      expect(readerRes.ok).toBe(true);
      if (readerRes.ok) {
        const slice = await readerRes.value.read(6, 5, BACKGROUND_CONTEXT);
        expect(slice.ok).toBe(true);
        if (slice.ok) expect(new TextDecoder().decode(slice.value)).toBe("line2");
        const scan = await readerRes.value.scanLines(
          { startLine: 1, endLine: 3 },
          BACKGROUND_CONTEXT,
        );
        expect(scan.ok).toBe(true);
        if (scan.ok) {
          expect(scan.value.newlines).toBe(3);
          expect(scan.value.start).toBe(6);
        }
        await readerRes.value.close(BACKGROUND_CONTEXT);
      }

      // Symlink noFollow check
      await symlink(
        join(remoteRoot, "sub/nested/hello.txt"),
        join(remoteRoot, "sub/nested/link.txt"),
      );
      const noFollow = await env.openBinaryReader(
        "sub/nested/link.txt",
        { noFollow: true },
        BACKGROUND_CONTEXT,
      );
      expect(noFollow.ok).toBe(false);
      if (!noFollow.ok) expect(noFollow.error.code).toBe("invalid");

      // listDir + fileInfo + rename + truncate + remove
      const listing = await env.listDir("sub/nested", BACKGROUND_CONTEXT);
      expect(listing.ok).toBe(true);
      if (listing.ok) {
        expect(listing.value.map((e) => e.name).sort()).toEqual(["hello.txt", "link.txt"]);
      }

      expect((await env.truncateFile("sub/nested/hello.txt", 5, BACKGROUND_CONTEXT)).ok).toBe(true);
      expect(await env.readTextFile("sub/nested/hello.txt", BACKGROUND_CONTEXT)).toEqual({
        ok: true,
        value: "line1",
      });

      expect(
        (await env.renameFile("sub/nested/hello.txt", "sub/nested/renamed.txt", BACKGROUND_CONTEXT))
          .ok,
      ).toBe(true);
      expect(await env.exists("sub/nested/hello.txt", BACKGROUND_CONTEXT)).toEqual({
        ok: true,
        value: false,
      });
      expect(await env.exists("sub/nested/renamed.txt", BACKGROUND_CONTEXT)).toEqual({
        ok: true,
        value: true,
      });

      const missing = await env.readTextFile("sub/nested/does-not-exist.txt", BACKGROUND_CONTEXT);
      expect(missing.ok).toBe(false);
      if (!missing.ok) expect(missing.error.code).toBe("not_found");

      expect((await env.remove("sub", { recursive: true }, BACKGROUND_CONTEXT)).ok).toBe(true);
      expect(await env.exists("sub", BACKGROUND_CONTEXT)).toEqual({ ok: true, value: false });
    } finally {
      await env.cleanup(BACKGROUND_CONTEXT);
    }
  });

  it.skipIf(process.platform === "win32")(
    "surfaces upstream tail read errors in the POSIX fallback BinaryReader while preserving SIGPIPE truncation",
    async () => {
      const { fakeSsh, remoteRoot } = await makeFixture();
      const binDir = await mkdtemp(join(tmpdir(), "eta-ssh-nopy-bin-"));
      tempDirs.push(binDir);

      const resolveBin = (name: string) =>
        execFileSync("/bin/sh", ["-c", `command -v ${name}`], { encoding: "utf8" }).trim();
      for (const tool of ["node", "sh", "cat", "head", "stat", "printf", "readlink", "realpath"]) {
        try {
          await symlink(resolveBin(tool), join(binDir, tool));
        } catch {
          // Optional utility (e.g. realpath on older macOS).
        }
      }
      const realTail = resolveBin("tail");
      const tailWrapper = join(binDir, "tail");
      await writeFile(
        tailWrapper,
        `#!/bin/sh
if [ "$ETA_FAIL_TAIL" = "1" ]; then
  echo "tail: permission denied" >&2
  exit 1
fi
exec ${JSON.stringify(realTail)} "$@"
`,
        "utf8",
      );
      await chmod(tailWrapper, 0o755);

      const env = new SshExecutionEnv({
        binding: { target: "dev-box", remoteCwd: remoteRoot },
        sshBinary: fakeSsh,
        multiplex: false,
        remoteHome: remoteRoot,
        env: { ...process.env, PATH: binDir },
      });

      try {
        const bigPath = join(remoteRoot, "big.bin");
        await writeFile(bigPath, `${"x".repeat(128 * 1024)}HELLO${"y".repeat(256 * 1024)}`, "utf8");
        const readerRes = await env.openBinaryReader("big.bin", undefined, BACKGROUND_CONTEXT);
        expect(readerRes.ok).toBe(true);
        if (!readerRes.ok) return;

        // Large-file truncation where head closes early (SIGPIPE) must still succeed with exact bytes.
        const slice = await readerRes.value.read(128 * 1024, 5, BACKGROUND_CONTEXT);
        expect(slice.ok).toBe(true);
        if (slice.ok) expect(new TextDecoder().decode(slice.value)).toBe("HELLO");

        // When tail fails upstream (e.g., EACCES / I/O error), head's exit 0 must not hide the failure.
        const failingEnv = new SshExecutionEnv({
          binding: { target: "dev-box", remoteCwd: remoteRoot },
          sshBinary: fakeSsh,
          multiplex: false,
          remoteHome: remoteRoot,
          env: { ...process.env, PATH: binDir, ETA_FAIL_TAIL: "1" },
        });
        try {
          const failingReader = await failingEnv.openBinaryReader(
            "big.bin",
            undefined,
            BACKGROUND_CONTEXT,
          );
          expect(failingReader.ok).toBe(true);
          if (failingReader.ok) {
            const failed = await failingReader.value.read(0, 5, BACKGROUND_CONTEXT);
            expect(failed.ok).toBe(false);
            if (!failed.ok) expect(failed.error.code).toBe("permission_denied");
            await failingReader.value.close(BACKGROUND_CONTEXT);
          }
        } finally {
          await failingEnv.cleanup(BACKGROUND_CONTEXT);
        }
        await readerRes.value.close(BACKGROUND_CONTEXT);
      } finally {
        await env.cleanup(BACKGROUND_CONTEXT);
      }
    },
  );

  it.skipIf(process.platform === "win32")(
    "does not let an aborting caller poison concurrent remoteHome resolution",
    async () => {
      const { fakeSsh, remoteRoot } = await makeFixture();
      const env = new SshExecutionEnv({
        binding: { target: "dev-box", remoteCwd: "~" },
        sshBinary: fakeSsh,
        multiplex: false,
      });

      try {
        const controllerA = new AbortController();
        const callA = env.absolutePath(
          "~/alpha.txt",
          withAbortSignal(controllerA.signal, BACKGROUND_CONTEXT),
        );
        const callB = env.absolutePath("~/beta.txt", BACKGROUND_CONTEXT);
        controllerA.abort();

        const [resA, resB] = await Promise.all([callA, callB]);
        expect(resA.ok).toBe(false);
        if (!resA.ok) expect(resA.error.code).toBe("aborted");
        expect(resB.ok).toBe(true);
        if (resB.ok) expect(resB.value).toBe(join(remoteRoot, "beta.txt"));
      } finally {
        await env.cleanup(BACKGROUND_CONTEXT);
      }
    },
  );

  it.skipIf(process.platform === "win32")(
    "does not misreport a completed exec command as timed out while writing its spill file",
    async () => {
      const { fakeSsh, remoteRoot } = await makeFixture();
      const env = new SshExecutionEnv({
        binding: { target: "dev-box", remoteCwd: remoteRoot },
        sshBinary: fakeSsh,
        multiplex: false,
        remoteHome: remoteRoot,
      });

      const originalCreateTempFile = env.createTempFile.bind(env);
      env.createTempFile = async (opts, ctx) => {
        // Delay spill persistence past the command's 0.8s timeout after the process already exited 0.
        await new Promise((resolve) => setTimeout(resolve, 900));
        return originalCreateTempFile(opts, ctx);
      };

      try {
        const result = await env.exec(
          "printf '0123456789abcdefghijklmnopqrstuvwxyz'",
          {
            timeout: 0.8,
            spill: { afterBytes: 8, afterLines: 100 },
          },
          BACKGROUND_CONTEXT,
        );
        expect(result.ok).toBe(true);
        if (result.ok) {
          expect(result.value.exitCode).toBe(0);
          expect(result.value.spillPath).toBeTruthy();
        }
      } finally {
        await env.cleanup(BACKGROUND_CONTEXT);
      }
    },
  );

  it.skipIf(process.platform === "win32")(
    "aborts watch setup cleanly when context aborts during initial capture without starting a watcher",
    async () => {
      const { fakeSsh, remoteRoot } = await makeFixture();
      const env = new SshExecutionEnv({
        binding: { target: "dev-box", remoteCwd: remoteRoot },
        sshBinary: fakeSsh,
        multiplex: false,
        remoteHome: remoteRoot,
      });
      const controller = new AbortController();
      const originalFileInfo = env.fileInfo.bind(env);
      env.fileInfo = async (path, ctx) => {
        controller.abort();
        return originalFileInfo(path, ctx);
      };

      try {
        const watched = await env.watch(
          [{ path: "missing.txt" }],
          () => {},
          withAbortSignal(controller.signal, BACKGROUND_CONTEXT),
        );
        expect(watched.ok).toBe(false);
        if (!watched.ok) expect(watched.error.code).toBe("aborted");
      } finally {
        await env.cleanup(BACKGROUND_CONTEXT);
      }
    },
  );
});
