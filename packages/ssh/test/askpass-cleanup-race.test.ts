import { chmod, readdir, rm, writeFile as realWriteFile } from "node:fs/promises";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

const hooks = vi.hoisted(() => ({
  servers: [] as Server[],
  onMkdtemp: undefined as ((dir: string) => Promise<void>) | undefined,
  onWriteFile: undefined as ((filePath: string) => Promise<void>) | undefined,
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    mkdtemp: async (prefix: string, options?: Parameters<typeof actual.mkdtemp>[1]) => {
      const dir = await actual.mkdtemp(prefix, options as never);
      if (prefix.endsWith("eta-askpass-") && hooks.onMkdtemp) {
        const callback = hooks.onMkdtemp;
        hooks.onMkdtemp = undefined;
        await callback(dir);
      }
      return dir;
    },
    writeFile: async (
      file: Parameters<typeof actual.writeFile>[0],
      data: Parameters<typeof actual.writeFile>[1],
      options?: Parameters<typeof actual.writeFile>[2],
    ) => {
      if (typeof file === "string" && hooks.onWriteFile) {
        const callback = hooks.onWriteFile;
        hooks.onWriteFile = undefined;
        await callback(file);
      }
      return actual.writeFile(file, data, options);
    },
  };
});

vi.mock("node:http", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:http")>();
  return {
    ...actual,
    createServer: (...args: Parameters<typeof actual.createServer>) => {
      const server = actual.createServer(...args);
      hooks.servers.push(server);
      return server;
    },
  };
});

import { mkdtemp } from "node:fs/promises";
import { SshConnectManager } from "../src/askpass.ts";

const tempDirs: string[] = [];
const managers: SshConnectManager[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "eta-ssh-askpass-race-test-"));
  tempDirs.push(dir);
  return dir;
}

async function makeAuthFailSsh(dir: string): Promise<string> {
  const filePath = join(dir, "fake-ssh.mjs");
  await realWriteFile(
    filePath,
    `#!/usr/bin/env node
const args = process.argv.slice(2);
if (args.includes("BatchMode=yes")) {
  process.stderr.write("Permission denied (publickey,password).\\n");
  process.exit(255);
}
process.exit(1);
`,
    "utf8",
  );
  await chmod(filePath, 0o755);
  return filePath;
}

async function listAskpassDirs(parentDir: string): Promise<string[]> {
  const entries = await readdir(parentDir);
  return entries.filter((entry) => entry.startsWith("eta-askpass-"));
}

afterEach(async () => {
  hooks.onMkdtemp = undefined;
  hooks.onWriteFile = undefined;
  await Promise.all(managers.splice(0).map((manager) => manager.dispose()));
  for (const server of hooks.servers.splice(0)) {
    if (server.listening) {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      });
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe("SshConnectManager cancel/dispose cleanup race", () => {
  it("does not leak helper directory or loopback server when cancelled during mkdtemp", async () => {
    const dir = await makeTempDir();
    const fakeSsh = await makeAuthFailSsh(dir);

    const mkdtempReached = Promise.withResolvers<void>();
    const releaseMkdtemp = Promise.withResolvers<void>();
    hooks.onMkdtemp = async () => {
      mkdtempReached.resolve();
      await releaseMkdtemp.promise;
    };

    const manager = new SshConnectManager();
    managers.push(manager);

    const started = manager.start({ target: "prod" }, { sshBinary: fakeSsh, tempDir: dir });
    await mkdtempReached.promise;

    const cancelled = manager.cancel(started.id);
    expect(cancelled?.status).toBe("cancelled");

    releaseMkdtemp.resolve();

    // Give runInteractiveAskpass time to resume, hit finally, and settle cleanup.
    await new Promise((resolve) => setTimeout(resolve, 150));

    expect(await listAskpassDirs(dir)).toEqual([]);
    expect(hooks.servers.filter((server) => server.listening)).toEqual([]);
  });

  it("does not leak helper directory or loopback server when cancelled during helper writeFile", async () => {
    const dir = await makeTempDir();
    const fakeSsh = await makeAuthFailSsh(dir);

    const writeReached = Promise.withResolvers<void>();
    const releaseWrite = Promise.withResolvers<void>();
    hooks.onWriteFile = async () => {
      writeReached.resolve();
      await releaseWrite.promise;
    };

    const manager = new SshConnectManager();
    managers.push(manager);

    const started = manager.start({ target: "prod" }, { sshBinary: fakeSsh, tempDir: dir });
    await writeReached.promise;

    const cancelled = manager.cancel(started.id);
    expect(cancelled?.status).toBe("cancelled");

    releaseWrite.resolve();

    await new Promise((resolve) => setTimeout(resolve, 150));

    expect(await listAskpassDirs(dir)).toEqual([]);
    expect(hooks.servers.filter((server) => server.listening)).toEqual([]);
  });

  it("waits for in-flight setup teardown during dispose() without leaking resources", async () => {
    const dir = await makeTempDir();
    const fakeSsh = await makeAuthFailSsh(dir);

    const mkdtempReached = Promise.withResolvers<void>();
    const releaseMkdtemp = Promise.withResolvers<void>();
    hooks.onMkdtemp = async () => {
      mkdtempReached.resolve();
      await releaseMkdtemp.promise;
    };

    const manager = new SshConnectManager();
    managers.push(manager);

    manager.start({ target: "prod" }, { sshBinary: fakeSsh, tempDir: dir });
    await mkdtempReached.promise;

    let disposed = false;
    const disposePromise = manager.dispose().then(() => {
      disposed = true;
    });

    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(disposed).toBe(false);

    releaseMkdtemp.resolve();
    await disposePromise;

    expect(await listAskpassDirs(dir)).toEqual([]);
    expect(hooks.servers.filter((server) => server.listening)).toEqual([]);
  });
});
