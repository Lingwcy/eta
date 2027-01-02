import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vite-plus/test";
import type { TerminalEvent } from "../../shared/terminal.ts";
import {
  resolveStagedPtyPaths,
  type NodePtyModule,
  type PtyExitEvent,
  type PtyProcess,
  type PtySpawnOptions,
} from "./pty-loader.ts";
import {
  TERMINAL_FLOW_HIGH_WATERMARK,
  TERMINAL_FLOW_LOW_WATERMARK,
  TERMINAL_FLUSH_CHAR_THRESHOLD,
  TerminalRegistry,
  type ResolvedTerminalContext,
  type TerminalSender,
} from "./registry.ts";

function createFakeSender(id = 1) {
  let destroyed = false;
  const events: TerminalEvent[] = [];
  const sender: TerminalSender & { destroy(): void; events: TerminalEvent[] } = {
    id,
    events,
    isDestroyed: () => destroyed,
    send: (_channel, event) => {
      events.push(event);
    },
    destroy: () => {
      destroyed = true;
    },
  };
  return sender;
}

function createFakePty(pid = 0) {
  const dataListeners = new Set<(data: string) => void>();
  const exitListeners = new Set<(event: PtyExitEvent) => void>();
  const writes: string[] = [];
  const resizes: Array<{ cols: number; rows: number }> = [];
  let pauseCalls = 0;
  let resumeCalls = 0;
  let killCalls = 0;
  let lastKillSignal: string | undefined;

  const pty: PtyProcess & {
    emitData(chunk: string): void;
    emitExit(exitCode: number, signal?: number): void;
    writes: string[];
    resizes: Array<{ cols: number; rows: number }>;
    get pauseCalls(): number;
    get resumeCalls(): number;
    get killCalls(): number;
    get lastKillSignal(): string | undefined;
  } = {
    pid,
    cols: 80,
    rows: 24,
    writes,
    resizes,
    get pauseCalls() {
      return pauseCalls;
    },
    get resumeCalls() {
      return resumeCalls;
    },
    get killCalls() {
      return killCalls;
    },
    get lastKillSignal() {
      return lastKillSignal;
    },
    onData(listener) {
      dataListeners.add(listener);
      return { dispose: () => dataListeners.delete(listener) };
    },
    onExit(listener) {
      exitListeners.add(listener);
      return { dispose: () => exitListeners.delete(listener) };
    },
    write(data) {
      writes.push(data);
    },
    resize(cols, rows) {
      resizes.push({ cols, rows });
    },
    kill(signal) {
      killCalls += 1;
      lastKillSignal = signal;
      for (const listener of Array.from(exitListeners)) {
        listener({ exitCode: 0 });
      }
    },
    pause() {
      pauseCalls += 1;
    },
    resume() {
      resumeCalls += 1;
    },
    emitData(chunk) {
      for (const listener of Array.from(dataListeners)) {
        listener(chunk);
      }
    },
    emitExit(exitCode, signal) {
      for (const listener of Array.from(exitListeners)) {
        listener({ exitCode, ...(signal !== undefined ? { signal } : {}) });
      }
    },
  };
  return pty;
}

function collectedText(events: readonly TerminalEvent[], terminalId: string): string {
  return events
    .filter(
      (event): event is Extract<TerminalEvent, { type: "data" }> =>
        event.type === "data" && event.terminalId === terminalId,
    )
    .map((event) => event.data)
    .join("");
}

describe("resolveStagedPtyPaths", () => {
  it("maps app.asar to app.asar.unpacked without duplicating .unpacked", () => {
    const fromAsar = resolveStagedPtyPaths(
      "/Applications/Eta.app/Contents/Resources/app.asar/dist/electron",
    );
    expect(fromAsar.stagedEntry).toBe(
      join(
        "/Applications/Eta.app/Contents/Resources/app.asar.unpacked/dist/electron",
        "pty",
        "lib",
        "index.js",
      ),
    );
    const alreadyUnpacked = resolveStagedPtyPaths(
      "/Applications/Eta.app/Contents/Resources/app.asar.unpacked/dist/electron",
    );
    expect(alreadyUnpacked.stagedEntry).not.toContain("app.asar.unpacked.unpacked");
    expect(alreadyUnpacked.stagedEntry).toBe(fromAsar.stagedEntry);
  });

  it("stages CommonJS node-pty that loads and spawns under an ESM parent package.json", async () => {
    const tempRoot = await mkdtemp(join(tmpdir(), "eta-pty-esm-"));
    try {
      await writeFile(join(tempRoot, "package.json"), JSON.stringify({ type: "module" }), "utf8");
      const outDir = join(tempRoot, "dist", "electron");
      const scriptPath = resolve(
        fileURLToPath(new URL("../../../scripts/build-pty.mjs", import.meta.url)),
      );
      execFileSync(process.execPath, [scriptPath, outDir, "--dev"], { stdio: "pipe" });

      const manifest = JSON.parse(await readFile(join(outDir, "pty", "package.json"), "utf8")) as {
        type?: string;
      };
      expect(manifest.type).toBe("commonjs");

      const { stagedEntry } = resolveStagedPtyPaths(outDir);
      const requireFromTest = createRequire(import.meta.url);
      const stagedModule = requireFromTest(stagedEntry) as NodePtyModule;
      expect(typeof stagedModule.spawn).toBe("function");

      const shellFile = process.platform === "win32" ? process.env.COMSPEC || "cmd.exe" : "/bin/sh";
      const shellArgs =
        process.platform === "win32"
          ? ["/c", "echo eta-dev-esm-ok"]
          : ["-c", "printf eta-dev-esm-ok"];
      const proc = stagedModule.spawn(shellFile, shellArgs, {
        name: "xterm-256color",
        cols: 80,
        rows: 24,
        cwd: tempRoot,
        env: process.env,
        ...(process.platform === "win32" ? { useConptyDll: true } : {}),
      });
      let output = "";
      const dataSub = proc.onData((chunk) => {
        output += chunk;
      });
      try {
        const exitCode = await new Promise<number>((resolveExit, rejectExit) => {
          const timer = setTimeout(() => rejectExit(new Error("Staged PTY timed out")), 10_000);
          const exitSub = proc.onExit((event) => {
            clearTimeout(timer);
            exitSub.dispose();
            resolveExit(event.exitCode);
          });
        });
        expect(exitCode).toBe(0);
        expect(output).toContain("eta-dev-esm-ok");
      } finally {
        dataSub.dispose();
        try {
          proc.kill();
        } catch {
          // Already exited.
        }
      }
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });
});

describe("TerminalRegistry", () => {
  it("spawns a real PTY supporting echo, resize, sanitized env, and exit codes", async () => {
    const tempDir = await mkdtemp(join(tmpdir(), "eta-pty-real-"));
    const sender = createFakeSender(10);
    const registry = new TerminalRegistry({
      resolveContext: async () => ({ kind: "local", cwd: tempDir }),
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
      ...(process.platform !== "win32" ? { shellOverride: { file: "/bin/sh", args: [] } } : {}),
    });

    try {
      const info = await registry.command(sender, {
        type: "create",
        terminalId: "term-real",
        tabId: "tab-1",
        cols: 80,
        rows: 24,
        target: { kind: "workspace", workspaceId: "ws-1" },
      });

      expect(info).toMatchObject({
        terminalId: "term-real",
        tabId: "tab-1",
        targetKind: "local",
        cwd: tempDir,
        status: "running",
      });
      expect(info?.fallbackHome).toBeUndefined();
      expect(typeof info?.pid).toBe("number");
      expect(registry.activeCount(sender.id)).toBe(1);

      if (process.platform !== "win32") {
        registry.resize(sender.id, "term-real", 110, 35);
        registry.write(
          sender.id,
          "term-real",
          'printf "ENV=%s:%s:%s SIZE=%s\\n" "$TERM" "$COLORTERM" "${ELECTRON_RUN_AS_NODE:-unset}" "$(stty size)"\nexit 7\n',
        );
      } else {
        registry.resize(sender.id, "term-real", 110, 35);
        registry.write(sender.id, "term-real", "echo ENV=%TERM%:%COLORTERM%\r\nexit 7\r\n");
      }

      await vi.waitFor(
        () => {
          const exit = sender.events.find(
            (event) => event.type === "exit" && event.terminalId === "term-real",
          );
          expect(exit).toBeDefined();
        },
        { timeout: 10_000 },
      );

      const output = collectedText(sender.events, "term-real");
      if (process.platform !== "win32") {
        expect(output).toContain("ENV=xterm-256color:truecolor:unset SIZE=35 110");
      } else {
        expect(output).toContain("ENV=xterm-256color:truecolor");
      }

      const exitEvent = sender.events.find(
        (event): event is Extract<TerminalEvent, { type: "exit" }> =>
          event.type === "exit" && event.terminalId === "term-real",
      );
      expect(exitEvent?.exitCode).toBe(7);
      expect(registry.activeCount(sender.id)).toBe(0);
    } finally {
      await registry.dispose();
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("coalesces small output chunks and enforces pause/resume ACK flow-control watermarks", async () => {
    const fakePty = createFakePty(0);
    const loadPty: () => NodePtyModule = () => ({
      spawn: () => fakePty,
    });
    const sender = createFakeSender(20);
    const registry = new TerminalRegistry({
      resolveContext: async () => ({ kind: "local", cwd: homedir() }),
      loadPty,
      flushIntervalMs: 15,
    });

    try {
      await registry.command(sender, {
        type: "create",
        terminalId: "term-flow",
        tabId: "tab-flow",
        cols: 80,
        rows: 24,
        target: { kind: "local-home" },
      });

      // Stage 1a: small chunks coalesce within flush interval.
      fakePty.emitData("hello ");
      fakePty.emitData("world");
      expect(sender.events).toHaveLength(0);

      await vi.waitFor(() => expect(sender.events).toHaveLength(1), { timeout: 2_000 });
      expect(sender.events[0]).toEqual({
        type: "data",
        terminalId: "term-flow",
        data: "hello world",
      });
      registry.ack(sender.id, "term-flow", 11);

      // Stage 1b: >= 65_536 chars flushes immediately without waiting for timer.
      const bigChunk = "a".repeat(TERMINAL_FLUSH_CHAR_THRESHOLD);
      fakePty.emitData(bigChunk);
      expect(sender.events).toHaveLength(2);
      expect(fakePty.pauseCalls).toBe(0);

      // Stage 2: pushing unacknowledgedChars >= 100_000 triggers pty.pause().
      const remainderToHigh = "b".repeat(
        TERMINAL_FLOW_HIGH_WATERMARK - TERMINAL_FLUSH_CHAR_THRESHOLD,
      );
      fakePty.emitData(remainderToHigh);
      expect(sender.events).toHaveLength(3);
      expect(fakePty.pauseCalls).toBe(1);
      expect(fakePty.resumeCalls).toBe(0);

      // Partial ACK that stays above low watermark (5_000) must NOT resume yet.
      registry.ack(
        sender.id,
        "term-flow",
        TERMINAL_FLOW_HIGH_WATERMARK - TERMINAL_FLOW_LOW_WATERMARK - 1,
      );
      expect(fakePty.resumeCalls).toBe(0);

      // Crossing <= low watermark calls pty.resume() exactly once.
      registry.ack(sender.id, "term-flow", 1);
      expect(fakePty.resumeCalls).toBe(1);

      // Extra ACKs do not trigger redundant resume calls.
      registry.ack(sender.id, "term-flow", 10_000);
      expect(fakePty.resumeCalls).toBe(1);
    } finally {
      await registry.dispose();
    }
  });

  it("kills only sessions belonging to the requested tab on kill-tab", async () => {
    const sender = createFakeSender(30);
    const registry = new TerminalRegistry({
      resolveContext: async () => ({ kind: "local", cwd: homedir() }),
      ...(process.platform !== "win32" ? { shellOverride: { file: "/bin/sh", args: [] } } : {}),
    });

    try {
      await registry.command(sender, {
        type: "create",
        terminalId: "a-1",
        tabId: "tab-a",
        cols: 80,
        rows: 24,
        target: { kind: "local-home" },
      });
      await registry.command(sender, {
        type: "create",
        terminalId: "a-2",
        tabId: "tab-a",
        cols: 80,
        rows: 24,
        target: { kind: "local-home" },
      });
      await registry.command(sender, {
        type: "create",
        terminalId: "b-1",
        tabId: "tab-b",
        cols: 80,
        rows: 24,
        target: { kind: "local-home" },
      });

      expect(registry.activeCount(sender.id)).toBe(3);

      await registry.command(sender, { type: "kill-tab", tabId: "tab-a" });
      expect(registry.activeCount(sender.id)).toBe(1);

      // Confirm tab-b terminal is still alive and accepts I/O.
      registry.write(sender.id, "b-1", "echo STILL_ALIVE\n");
      await vi.waitFor(
        () => {
          expect(collectedText(sender.events, "b-1")).toContain("STILL_ALIVE");
        },
        { timeout: 5_000 },
      );
    } finally {
      await registry.dispose();
    }
  });

  it("guards against window disposal, kill, or replacement racing across async context resolution", async () => {
    const spawnSpy = vi.fn(() => createFakePty(0));
    const gate1 = Promise.withResolvers<ResolvedTerminalContext>();
    const gate2 = Promise.withResolvers<ResolvedTerminalContext>();
    const gate3 = Promise.withResolvers<ResolvedTerminalContext>();
    let resolveCalls = 0;

    const registry = new TerminalRegistry({
      resolveContext: () => {
        resolveCalls += 1;
        if (resolveCalls === 1) return gate1.promise;
        if (resolveCalls === 2) return gate2.promise;
        return gate3.promise;
      },
      loadPty: () => ({ spawn: spawnSpy }),
    });

    const sender1 = createFakeSender(40);
    const sender2 = createFakeSender(41);

    try {
      // Case 1: disposeWindow races with pending resolveContext.
      const pending1 = registry.command(sender1, {
        type: "create",
        terminalId: "race-1",
        tabId: "tab-1",
        cols: 80,
        rows: 24,
        target: { kind: "workspace", workspaceId: "ws-1" },
      });
      await registry.disposeWindow(sender1.id);
      gate1.resolve({ kind: "local", cwd: homedir() });
      await expect(pending1).rejects.toMatchObject({ code: "RuntimeClosing" });
      expect(spawnSpy).not.toHaveBeenCalled();
      expect(registry.activeCount(sender1.id)).toBe(0);

      // Case 2: explicit kill races with pending resolveContext.
      const pending2 = registry.command(sender2, {
        type: "create",
        terminalId: "race-2",
        tabId: "tab-2",
        cols: 80,
        rows: 24,
        target: { kind: "workspace", workspaceId: "ws-2" },
      });
      await registry.kill(sender2.id, "race-2");
      gate2.resolve({ kind: "local", cwd: homedir() });
      await expect(pending2).rejects.toMatchObject({ code: "RuntimeClosing" });
      expect(spawnSpy).not.toHaveBeenCalled();

      // Case 3: replacement create with the same terminalId survives stale create failure.
      const stale = registry.command(sender2, {
        type: "create",
        terminalId: "shared-id",
        tabId: "tab-2",
        cols: 80,
        rows: 24,
        target: { kind: "workspace", workspaceId: "ws-stale" },
      });
      const replacement = await registry.command(sender2, {
        type: "create",
        terminalId: "shared-id",
        tabId: "tab-2",
        cols: 80,
        rows: 24,
        target: { kind: "local-home" },
      });
      expect(replacement?.terminalId).toBe("shared-id");
      expect(registry.activeCount(sender2.id)).toBe(1);

      gate3.reject(new Error("stale failure"));
      await expect(stale).rejects.toThrow("stale failure");
      // The replacement session must remain intact!
      expect(registry.activeCount(sender2.id)).toBe(1);
    } finally {
      await registry.dispose();
    }
  });

  it("immediately reaps a newly spawned PTY if the window closes during spawn", async () => {
    const sender = createFakeSender(45);
    const spawnedPty = createFakePty(0);
    const registry = new TerminalRegistry({
      resolveContext: async () => ({ kind: "local", cwd: homedir() }),
      loadPty: () => ({
        spawn: () => {
          sender.destroy();
          return spawnedPty;
        },
      }),
    });

    try {
      await expect(
        registry.command(sender, {
          type: "create",
          terminalId: "destroyed-during-spawn",
          tabId: "tab-1",
          cols: 80,
          rows: 24,
          target: { kind: "local-home" },
        }),
      ).rejects.toMatchObject({ code: "RuntimeClosing" });
      expect(spawnedPty.killCalls).toBe(1);
      expect(registry.activeCount(sender.id)).toBe(0);
    } finally {
      await registry.dispose();
    }
  });

  it("rejects cloud workspace targets without spawning a PTY", async () => {
    const spawnSpy = vi.fn(() => createFakePty(0));
    const sender = createFakeSender(50);
    const registry = new TerminalRegistry({
      resolveContext: async () => ({ kind: "cloud" }),
      loadPty: () => ({ spawn: spawnSpy }),
    });

    try {
      await expect(
        registry.command(sender, {
          type: "create",
          terminalId: "cloud-term",
          tabId: "tab-cloud",
          cols: 80,
          rows: 24,
          target: { kind: "workspace", threadId: "bot:abc:thread-1" },
        }),
      ).rejects.toMatchObject({ code: "WorkspaceUnavailable" });
      expect(spawnSpy).not.toHaveBeenCalled();
      expect(registry.activeCount(sender.id)).toBe(0);
    } finally {
      await registry.dispose();
    }
  });

  it("falls back to $HOME and sets fallbackHome when the workspace directory is missing or not a directory", async () => {
    const tempDir = await mkdtemp(join(tmpdir(), "eta-pty-missing-"));
    const missingDir = join(tempDir, "does-not-exist");
    const regularFile = join(tempDir, "not-a-dir.txt");
    await writeFile(regularFile, "file", "utf8");

    const spawnCalls: Array<{ file: string; args: string[]; options: PtySpawnOptions }> = [];
    const sender = createFakeSender(60);
    let requestedPath = missingDir;

    const registry = new TerminalRegistry({
      resolveContext: async () => ({ kind: "local", cwd: requestedPath }),
      loadPty: () => ({
        spawn: (file, args, options) => {
          spawnCalls.push({ file, args, options });
          return createFakePty(0);
        },
      }),
    });

    try {
      const missingInfo = await registry.command(sender, {
        type: "create",
        terminalId: "missing-cwd",
        tabId: "tab-1",
        cols: 80,
        rows: 24,
        target: { kind: "workspace", workspaceId: "ws-missing" },
      });
      expect(missingInfo).toMatchObject({
        targetKind: "local",
        cwd: homedir(),
        fallbackHome: true,
        status: "running",
      });
      expect(spawnCalls[0]?.options.cwd).toBe(homedir());

      requestedPath = regularFile;
      const fileInfo = await registry.command(sender, {
        type: "create",
        terminalId: "file-cwd",
        tabId: "tab-1",
        cols: 80,
        rows: 24,
        target: { kind: "workspace", workspaceId: "ws-file" },
      });
      expect(fileInfo).toMatchObject({
        targetKind: "local",
        cwd: homedir(),
        fallbackHome: true,
      });
    } finally {
      await registry.dispose();
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("spawns interactive ssh with ControlMaster args for SSH threads and rejects unconfigured SSH targets", async () => {
    const spawnCalls: Array<{ file: string; args: string[]; options: PtySpawnOptions }> = [];
    const sender = createFakeSender(70);
    const registry = new TerminalRegistry({
      platform: "darwin",
      resolveContext: async () => ({
        kind: "ssh",
        binding: { target: "deploy@prod", port: 2222, remoteCwd: "~/app" },
      }),
      loadPty: () => ({
        spawn: (file, args, options) => {
          spawnCalls.push({ file, args, options });
          return createFakePty(0);
        },
      }),
    });

    try {
      const info = await registry.command(sender, {
        type: "create",
        terminalId: "ssh-term",
        tabId: "tab-ssh",
        cols: 100,
        rows: 30,
        target: { kind: "ssh", threadId: "thread-ssh" },
      });
      expect(info).toMatchObject({
        terminalId: "ssh-term",
        targetKind: "ssh",
        shell: "ssh",
        sshTarget: "deploy@prod",
        remoteCwd: "~/app",
        status: "running",
      });
      expect(spawnCalls).toHaveLength(1);
      expect(spawnCalls[0]?.file).toBe("ssh");
      expect(spawnCalls[0]?.args[0]).toBe("-tt");
      expect(spawnCalls[0]?.args).not.toContain("-T");
      expect(spawnCalls[0]?.args).toContain("BatchMode=no");
      expect(spawnCalls[0]?.args).toContain("ControlMaster=auto");
      expect(spawnCalls[0]?.args).toContain("ControlPersist=1800s");
      expect(spawnCalls[0]?.options.cwd).toBe(homedir());

      await expect(
        registry.command(sender, {
          type: "create",
          terminalId: "ssh-unconfigured",
          tabId: "tab-ssh",
          cols: 80,
          rows: 24,
          target: { kind: "ssh" },
        }),
      ).rejects.toMatchObject({ code: "InvalidInput" });
    } finally {
      await registry.dispose();
    }
  });

  it("escalates to SIGKILL when a POSIX process ignores SIGTERM/SIGHUP and suppresses events after window destruction", async () => {
    if (process.platform === "win32") return;

    const sender = createFakeSender(80);
    const registry = new TerminalRegistry({
      resolveContext: async () => ({ kind: "local", cwd: homedir() }),
      killEscalationMs: 150,
      shellOverride: {
        file: "/bin/sh",
        args: ["-c", "trap '' TERM HUP; printf TRAP_READY; sleep 30"],
      },
    });

    try {
      const info = await registry.command(sender, {
        type: "create",
        terminalId: "stubborn-proc",
        tabId: "tab-stubborn",
        cols: 80,
        rows: 24,
        target: { kind: "local-home" },
      });
      const pid = info?.pid;
      expect(typeof pid).toBe("number");

      await vi.waitFor(
        () => {
          expect(collectedText(sender.events, "stubborn-proc")).toContain("TRAP_READY");
        },
        { timeout: 5_000 },
      );

      const eventsBeforeDispose = sender.events.length;
      sender.destroy();
      await registry.disposeWindow(sender.id);

      expect(registry.activeCount(sender.id)).toBe(0);
      expect(sender.events.length).toBe(eventsBeforeDispose);
      // Verify the child process was actually terminated by SIGKILL escalation.
      await vi.waitFor(
        () => {
          expect(() => process.kill(pid!, 0)).toThrow();
        },
        { timeout: 2_000 },
      );
    } finally {
      await registry.dispose();
    }
  });

  it("resolves Windows ComSpec case-insensitively, unquotes PATH entries, and ignores directory name collisions", async () => {
    const dir = await mkdtemp(join(tmpdir(), "eta-win-shell-resolve-"));
    const dirWithFakeDir = join(dir, "bad-dir");
    const dirWithRealExe = join(dir, "quoted-bin");
    await mkdir(join(dirWithFakeDir, "pwsh.exe"), { recursive: true });
    await mkdir(dirWithRealExe, { recursive: true });
    const realPwsh = join(dirWithRealExe, "pwsh.exe");
    await writeFile(realPwsh, "", "utf8");

    const spawned: Array<{ file: string; args: string[] }> = [];
    const loadPty = (): NodePtyModule => ({
      spawn: (file, args) => {
        spawned.push({ file, args: [...args] });
        return createFakePty(101);
      },
    });

    const sender = createFakeSender(81);
    const regWithQuotedPath = new TerminalRegistry({
      platform: "win32",
      env: {
        path: `${dirWithFakeDir};"${dirWithRealExe}"`,
        ComSpec: "C:\\Custom\\cmd.exe",
      },
      resolveContext: async () => ({ kind: "local", cwd: dir }),
      loadPty,
    });
    const regWithComSpecFallback = new TerminalRegistry({
      platform: "win32",
      env: {
        Path: dirWithFakeDir,
        SystemRoot: join(dir, "missing-windows"),
        ComSpec: "C:\\Custom\\cmd.exe",
      },
      resolveContext: async () => ({ kind: "local", cwd: dir }),
      loadPty,
    });

    try {
      await regWithQuotedPath.command(sender, {
        type: "create",
        terminalId: "win-1",
        tabId: "tab-win",
        cols: 80,
        rows: 24,
        target: { kind: "local-home" },
      });
      expect(spawned[0]?.file).toBe(realPwsh);

      await regWithComSpecFallback.command(sender, {
        type: "create",
        terminalId: "win-2",
        tabId: "tab-win",
        cols: 80,
        rows: 24,
        target: { kind: "local-home" },
      });
      expect(spawned[1]?.file).toBe("C:\\Custom\\cmd.exe");
    } finally {
      await regWithQuotedPath.dispose();
      await regWithComSpecFallback.dispose();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("reaps the spawned PTY and disposes listeners if post-spawn listener registration throws", async () => {
    const basePty = createFakePty(0);
    const dataDisposed = vi.fn();
    const killSpy = vi.fn((signal?: string) => {
      basePty.kill(signal);
    });
    const failingPty = {
      ...basePty,
      onData: () => ({ dispose: dataDisposed }),
      onExit: () => {
        throw new Error("onExit registration failed");
      },
      kill: killSpy,
    };

    const registry = new TerminalRegistry({
      resolveContext: async () => ({ kind: "local", cwd: homedir() }),
      loadPty: () => ({ spawn: () => failingPty }),
      killEscalationMs: 25,
    });
    const sender = createFakeSender(82);

    try {
      await expect(
        registry.command(sender, {
          type: "create",
          terminalId: "post-spawn-fail",
          tabId: "tab-fail",
          cols: 80,
          rows: 24,
          target: { kind: "local-home" },
        }),
      ).rejects.toThrow("onExit registration failed");

      expect(registry.activeCount(sender.id)).toBe(0);
      expect(killSpy).toHaveBeenCalled();
    } finally {
      await registry.dispose();
    }
    expect(dataDisposed).toHaveBeenCalledOnce();
  });
});
