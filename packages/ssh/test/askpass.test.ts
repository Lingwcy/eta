import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { classifyAskpassPrompt, SshConnectManager } from "../src/askpass.ts";
import { listSshRemoteDirectories } from "../src/transport.ts";

const tempDirs: string[] = [];
const managers: SshConnectManager[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "eta-ssh-askpass-test-"));
  tempDirs.push(dir);
  return dir;
}

async function makeFakeSsh(dir: string, scriptBody: string): Promise<string> {
  const filePath = join(dir, "fake-ssh.mjs");
  await writeFile(filePath, `#!/usr/bin/env node\n${scriptBody}\n`, "utf8");
  await chmod(filePath, 0o755);
  return filePath;
}

async function waitFor<T>(fn: () => T | undefined, predicate: (v: T) => boolean, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = fn();
    if (val !== undefined && predicate(val)) return val;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Timed out waiting for condition; last value=${JSON.stringify(fn())}`);
}

afterEach(async () => {
  await Promise.all(managers.splice(0).map((manager) => manager.dispose()));
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe("classifyAskpassPrompt", () => {
  it("classifies password/passphrase as secret and host-key confirmations as non-secret", () => {
    expect(classifyAskpassPrompt("Enter passphrase for key '/Users/a/.ssh/id_ed25519':")).toEqual({
      secret: true,
    });
    expect(classifyAskpassPrompt("deploy@10.0.0.1's password:")).toEqual({ secret: true });
    expect(
      classifyAskpassPrompt("Are you sure you want to continue connecting (yes/no/[fingerprint])?"),
    ).toEqual({ secret: false });
  });
});

describe("SshConnectManager", () => {
  it("connects immediately on silent probe without spawning askpass when key is already ready", async () => {
    const dir = await makeTempDir();
    const fakeSsh = await makeFakeSsh(
      dir,
      `
      if (process.env.SSH_ASKPASS) {
        process.stderr.write("should not invoke askpass on silent success\\n");
        process.exit(99);
      }
      process.stdout.write("__ETA_HOME__=/home/deploy\\n__ETA_HOST__=prod\\n__ETA_OS__=Linux\\n__ETA_PWD__=/home/deploy\\n");
      `,
    );

    const manager = new SshConnectManager();
    managers.push(manager);

    const started = manager.start({ target: "prod" }, { sshBinary: fakeSsh, tempDir: dir });
    expect(started.status).toBe("connecting");

    const done = await waitFor(
      () => manager.read(started.id),
      (state) => state.status === "connected" || state.status === "failed",
    );
    expect(done.status).toBe("connected");
    if (done.status === "connected") {
      expect(done.result.homeDir).toBe("/home/deploy");
      expect(done.result.hostname).toBe("prod");
    }
  });

  it("handles interactive SSH_ASKPASS multi-step prompts (host key + passphrase) and connects cleanly", async () => {
    const dir = await makeTempDir();
    const fakeSsh = await makeFakeSsh(
      dir,
      `
      import { execFileSync } from "node:child_process";
      const args = process.argv.slice(2);
      if (args.includes("BatchMode=yes")) {
        process.stderr.write("Permission denied (publickey,password).\\n");
        process.exit(255);
      }
      if (!process.env.SSH_ASKPASS || process.env.SSH_ASKPASS_REQUIRE !== "force") {
        process.stderr.write("Missing SSH_ASKPASS env\\n");
        process.exit(2);
      }
      if (!args.includes("AddKeysToAgent=yes")) {
        process.stderr.write("Missing AddKeysToAgent=yes\\n");
        process.exit(3);
      }
      const confirm = execFileSync(
        process.env.SSH_ASKPASS,
        ["Are you sure you want to continue connecting (yes/no/[fingerprint])?"],
        { encoding: "utf8", env: process.env },
      ).trim();
      if (confirm !== "yes") {
        process.stderr.write("Host key verification failed.\\n");
        process.exit(255);
      }
      const secret = execFileSync(
        process.env.SSH_ASKPASS,
        ["Enter passphrase for key '/Users/dev/.ssh/id_ed25519':"],
        { encoding: "utf8", env: process.env },
      ).trim();
      if (secret !== "super-secret-passphrase") {
        process.stderr.write("Permission denied (publickey).\\n");
        process.exit(255);
      }
      process.stdout.write("__ETA_HOME__=/home/alice\\n__ETA_HOST__=gpu-1\\n__ETA_OS__=Linux\\n__ETA_PWD__=/home/alice\\n");
      `,
    );

    const manager = new SshConnectManager();
    managers.push(manager);

    const started = manager.start({ target: "gpu-1" }, { sshBinary: fakeSsh, tempDir: dir });

    // Prompt 1: host key confirmation (non-secret)
    const p1 = await waitFor(
      () => manager.read(started.id),
      (state) => state.status === "prompt" || state.status === "failed",
    );
    expect(p1.status).toBe("prompt");
    if (p1.status !== "prompt") return;
    expect(p1.prompt.secret).toBe(false);
    expect(p1.prompt.message).toContain("continue connecting");

    manager.answer(started.id, p1.prompt.id, "yes");

    // Prompt 2: passphrase (secret)
    const p2 = await waitFor(
      () => manager.read(started.id),
      (state) =>
        (state.status === "prompt" && state.prompt.id !== p1.prompt.id) ||
        state.status === "failed",
    );
    expect(p2.status).toBe("prompt");
    if (p2.status !== "prompt") return;
    expect(p2.prompt.secret).toBe(true);
    expect(p2.prompt.message).toContain("Enter passphrase");

    manager.answer(started.id, p2.prompt.id, "super-secret-passphrase");

    const done = await waitFor(
      () => manager.read(started.id),
      (state) => state.status === "connected" || state.status === "failed",
    );
    expect(done.status).toBe("connected");
    if (done.status === "connected") {
      expect(done.result.homeDir).toBe("/home/alice");
      expect(done.result.hostname).toBe("gpu-1");
    }
  }, 15_000);

  it("cancels an in-flight interactive prompt cleanly", async () => {
    const dir = await makeTempDir();
    const fakeSsh = await makeFakeSsh(
      dir,
      `
      import { execFileSync } from "node:child_process";
      const args = process.argv.slice(2);
      if (args.includes("BatchMode=yes")) {
        process.stderr.write("Permission denied (publickey,password).\\n");
        process.exit(255);
      }
      execFileSync(process.env.SSH_ASKPASS, ["user@host's password:"], {
        encoding: "utf8",
        env: process.env,
      });
      `,
    );

    const manager = new SshConnectManager();
    managers.push(manager);

    const started = manager.start({ target: "user@host" }, { sshBinary: fakeSsh, tempDir: dir });
    const promptState = await waitFor(
      () => manager.read(started.id),
      (state) => state.status === "prompt" || state.status === "failed",
    );
    expect(promptState.status).toBe("prompt");

    const cancelled = manager.cancel(started.id);
    expect(cancelled?.status).toBe("cancelled");
  });

  it("rejects late askpass prompt requests after interactive phase timeout without overwriting failed state", async () => {
    const dir = await makeTempDir();
    // Simulate a slow/late askpass HTTP request that hits the local loopback server after phase timeout.
    const fakeSsh = await makeFakeSsh(
      dir,
      `
      import http from "node:http";
      const args = process.argv.slice(2);
      if (args.includes("BatchMode=yes")) {
        process.stderr.write("Permission denied (publickey,password).\\n");
        process.exit(255);
      }
      const port = Number(process.env.ETA_ASKPASS_PORT);
      const token = process.env.ETA_ASKPASS_TOKEN;
      // Open the POST request immediately, delay sending body until after interactiveTimeoutMs fires.
      const req = http.request({
        host: "127.0.0.1",
        port,
        path: "/prompt",
        method: "POST",
        headers: { "content-type": "application/json", "x-eta-askpass-token": token },
      });
      req.on("error", () => {});
      setTimeout(() => {
        req.end(JSON.stringify({ prompt: "late password:" }));
      }, 150);
      // Keep process alive briefly if not killed immediately.
      setTimeout(() => process.exit(1), 500);
      `,
    );

    const manager = new SshConnectManager();
    managers.push(manager);

    const started = manager.start(
      { target: "user@host" },
      { sshBinary: fakeSsh, tempDir: dir, interactiveTimeoutMs: 60 },
    );
    const failed = await waitFor(
      () => manager.read(started.id),
      (state) => state.status === "failed",
    );
    expect(failed.status).toBe("failed");
    if (failed.status === "failed") {
      expect(failed.errorCode).toBe("timeout");
    }

    // Even after the delayed request body arrives, state must remain failed/timeout (never flipped to prompt).
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(manager.read(started.id)).toMatchObject({ status: "failed", errorCode: "timeout" });
  });

  it("rejects oversized /prompt bodies with 413 and recovers from premature askpass disconnect", async () => {
    const dir = await makeTempDir();
    const fakeSsh = await makeFakeSsh(
      dir,
      `
      import http from "node:http";
      const args = process.argv.slice(2);
      if (args.includes("BatchMode=yes")) {
        process.stderr.write("Permission denied (publickey,password).\\n");
        process.exit(255);
      }
      const port = Number(process.env.ETA_ASKPASS_PORT);
      const token = process.env.ETA_ASKPASS_TOKEN;

      // 1. Oversized body (> 16 KiB) must be rejected with 413.
      const status413 = await new Promise((resolve) => {
        const req = http.request(
          {
            host: "127.0.0.1",
            port,
            path: "/prompt",
            method: "POST",
            headers: { "content-type": "application/json", "x-eta-askpass-token": token },
          },
          (res) => resolve(res.statusCode),
        );
        req.on("error", () => resolve(413));
        req.end(JSON.stringify({ prompt: "x".repeat(32 * 1024) }));
      });
      if (status413 !== 413) {
        process.stderr.write("Expected 413, got " + status413 + "\\n");
        process.exit(2);
      }

      // 2. Open a valid prompt request, then abruptly destroy the socket before receiving an answer.
      const req2 = http.request({
        host: "127.0.0.1",
        port,
        path: "/prompt",
        method: "POST",
        headers: { "content-type": "application/json", "x-eta-askpass-token": token },
      });
      req2.on("error", () => {});
      req2.end(JSON.stringify({ prompt: "user@host's password:" }));
      await new Promise((resolve) => setTimeout(resolve, 120));
      req2.destroy();
      // Keep child alive so the phase timer (not prompt idle timer) triggers timeout recovery.
      await new Promise((resolve) => setTimeout(resolve, 5000));
      `,
    );

    const manager = new SshConnectManager();
    managers.push(manager);

    const started = manager.start(
      { target: "user@host" },
      {
        sshBinary: fakeSsh,
        tempDir: dir,
        interactiveTimeoutMs: 250,
        promptIdleTimeoutMs: 60_000,
      },
    );

    // First enters prompt state when req2 arrives.
    const prompted = await waitFor(
      () => manager.read(started.id),
      (state) => state.status === "prompt" || state.status === "failed",
    );
    expect(prompted.status).toBe("prompt");

    // Once req2 disconnects prematurely, state reverts to connecting and times out via interactiveTimeoutMs (250ms), not 60s.
    const failed = await waitFor(
      () => manager.read(started.id),
      (state) => state.status === "failed",
      2500,
    );
    expect(failed).toMatchObject({ status: "failed", errorCode: "timeout" });
  });
});

describe("listSshRemoteDirectories", () => {
  it("lists subdirectories, files, hidden entries, and parent path over SSH", async () => {
    const dir = await makeTempDir();
    const remoteRoot = join(dir, "remote-home");
    await mkdir(join(remoteRoot, "alpha"), { recursive: true });
    await mkdir(join(remoteRoot, "My Project"), { recursive: true });
    await mkdir(join(remoteRoot, ".config"), { recursive: true });
    await writeFile(join(remoteRoot, "readme.txt"), "not a dir", "utf8");
    await writeFile(join(remoteRoot, ".env"), "KEY=1", "utf8");

    const fakeSsh = await makeFakeSsh(
      dir,
      `
      import { spawnSync } from "node:child_process";
      const command = process.argv[process.argv.length - 1];
      const res = spawnSync("/bin/sh", ["-c", command], {
        env: { ...process.env, HOME: ${JSON.stringify(remoteRoot)} },
        stdio: "inherit",
      });
      process.exit(res.status ?? 1);
      `,
    );

    const listing = await listSshRemoteDirectories({ target: "dev-box" }, "~", {
      sshBinary: fakeSsh,
      tempDir: dir,
    });

    expect(listing.path.endsWith("remote-home")).toBe(true);
    expect(listing.parent).toBeDefined();
    expect(listing.entries.map((e) => [e.kind, e.name, e.hidden])).toEqual([
      ["dir", ".config", true],
      ["dir", "alpha", false],
      ["dir", "My Project", false],
      ["file", ".env", true],
      ["file", "readme.txt", false],
    ]);
  });
});
