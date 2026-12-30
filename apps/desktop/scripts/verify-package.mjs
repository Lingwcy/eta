import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { runInNewContext } from "node:vm";
import { execFileSync, spawnSync } from "node:child_process";
import { cp, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { Module, createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { verifyCodemode } from "../../../scripts/verify-codemode.mjs";

const ISOLATED_TEMP_ENV = "ETA_VERIFY_PACKAGE_ISOLATED";
const source = process.argv[2] ?? fileURLToPath(new URL("../dist/package/", import.meta.url));
const asar = source.endsWith(".asar");

if (!process.env[ISOLATED_TEMP_ENV]) {
  // Stage and clean up in a parent process so native addons loaded during verification (such as
  // conpty.node on Windows) are unmapped on child exit before removing the temp directory.
  const temporary = await mkdtemp(join(tmpdir(), "eta-package-"));
  let remove = rm;
  try {
    const isolated = join(temporary, "app");
    if (asar) {
      await mkdir(isolated);
      // Electron's normal fs treats an ASAR as a directory; copy the archive bytes unchanged.
      const original = createRequire(import.meta.url)("original-fs");
      remove = original.promises.rm;
      await original.promises.copyFile(source, join(isolated, "app.asar"));
      await cp(`${source}.unpacked`, join(isolated, "app.asar.unpacked"), { recursive: true });
    } else {
      await cp(source, isolated, { recursive: true });
    }
    const result = spawnSync(
      process.execPath,
      [...process.execArgv, fileURLToPath(import.meta.url), ...process.argv.slice(2)],
      {
        stdio: "inherit",
        timeout: 120_000,
        env: { ...process.env, [ISOLATED_TEMP_ENV]: temporary },
      },
    );
    if (result.error) throw result.error;
    if (result.signal)
      throw new Error(`Packaged runtime verifier exited on signal ${result.signal}`);
    if (result.status !== 0) process.exitCode = result.status ?? 1;
  } finally {
    await remove(temporary, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
} else {
  // Exercise the compiled runtime outside the repository, with no workspace dependencies or user data.
  const temporary = process.env[ISOLATED_TEMP_ENV];
  const isolated = join(temporary, "app");
  const appRoot = asar ? join(isolated, "app.asar") : isolated;
  let application;
  try {
    // A sandboxed preload cannot load local generated chunks, even when main can.
    const ipc = Object.assign(new EventEmitter(), {
      invoke: async () => ({
        ok: true,
        value: { preference: "dark", resolved: "dark", revision: 7 },
      }),
      send: () => {},
    });
    let bridge;
    runInNewContext(await readFile(join(appRoot, "dist/electron/preload.cjs"), "utf8"), {
      require(id) {
        assert.equal(id, "electron", "Sandbox preload must not require generated local chunks");
        return {
          ipcRenderer: ipc,
          contextBridge: {
            exposeInMainWorld: (_name, value) => {
              bridge = value;
            },
          },
          webUtils: {
            getPathForFile: (file) =>
              file && typeof file.mockPath === "string" ? file.mockPath : "",
          },
        };
      },
      process: { argv: ["--eta-appearance=dark:dark:7"] },
    });
    assert.deepEqual(JSON.parse(JSON.stringify(bridge.initialAppearance)), {
      preference: "dark",
      resolved: "dark",
      revision: 7,
    });
    assert.equal((await bridge.appearance()).resolved, "dark");
    const appearances = [];
    const offAppearance = bridge.subscribeAppearance((value) => appearances.push(value));
    ipc.emit("eta:appearance-changed", {}, { preference: "light", resolved: "light", revision: 8 });
    offAppearance();
    ipc.emit("eta:appearance-changed", {}, { preference: "dark", resolved: "dark", revision: 9 });
    assert.deepEqual(appearances, [{ preference: "light", resolved: "light", revision: 8 }]);
    assert.equal(ipc.listenerCount("eta:appearance-changed"), 0);
    const terminalEvents = [];
    const offTerminal = bridge.subscribeTerminal((value) => terminalEvents.push(value));
    ipc.emit("terminal:event", {}, { type: "data", terminalId: "term-1", data: "ok" });
    offTerminal();
    ipc.emit("terminal:event", {}, { type: "exit", terminalId: "term-1", exitCode: 0 });
    assert.deepEqual(terminalEvents, [{ type: "data", terminalId: "term-1", data: "ok" }]);
    assert.equal(ipc.listenerCount("terminal:event"), 0);
    assert.equal(typeof bridge.terminal, "function");
    assert.equal(typeof bridge.terminalWrite, "function");
    assert.equal(typeof bridge.terminalResize, "function");
    assert.equal(typeof bridge.terminalAck, "function");
    assert.equal(typeof bridge.searchWorkspaceFiles, "function");
    assert.equal(typeof bridge.prepareAttachment, "function");
    assert.equal(typeof bridge.getPathForFile, "function");
    assert.equal(typeof bridge.chooseFiles, "function");
    assert.equal(typeof bridge.readClipboardFiles, "function");
    assert.equal(bridge.getPathForFile({ mockPath: "/tmp/example.ts" }), "/tmp/example.ts");
    assert.equal(bridge.getPathForFile({}), null);

    const entry = join(appRoot, "dist/electron/main.cjs");
    const compiled = new Module(entry);
    compiled.filename = entry;
    const electron = {
      app: { requestSingleInstanceLock: () => false, quit() {} },
      ipcMain: { on() {}, handle() {} },
      nativeTheme: Object.assign(new EventEmitter(), {
        themeSource: "system",
        shouldUseDarkColors: false,
      }),
      systemPreferences: {
        getMediaAccessStatus: () => "granted",
        isTrustedAccessibilityClient: () => true,
      },
    };
    const require = compiled.require.bind(compiled);
    compiled.require = (id) => (id === "electron" ? electron : require(id));
    // Multiple Electron entries share generated chunks. Scope the test shim to their
    // synchronous load as well as the entry; RUN_AS_NODE has no Electron built-in.
    const sourceText = await readFile(entry, "utf8");
    const load = Module._load;
    try {
      Module._load = function (id, ...args) {
        return id === "electron" ? electron : load.call(this, id, ...args);
      };
      compiled._compile(
        sourceText +
          "\nmodule.exports = { createDesktopApplication, processImage, RuntimeCodemodeSandbox, createElectronComputer, loadNodePty };\n",
        entry,
      );
    } finally {
      Module._load = load;
    }
    const unpackedElectronDir = join(
      isolated,
      asar ? "app.asar.unpacked/dist/electron" : "dist/electron",
    );
    // Construct the settings-controlled host from the staged entry without capturing or injecting input.
    if (process.platform === "darwin") {
      const native = join(unpackedElectronDir, "computer-native/eta-accessibility");
      assert.deepEqual(
        JSON.parse(execFileSync(native, ["--self-test"], { encoding: "utf8", timeout: 10_000 })),
        { protocol: 1, accessibility: true, backgroundInput: true },
        "Packaged helper must execute with its required native symbols outside the workspace",
      );
      const computer = compiled.exports.createElectronComputer();
      assert.ok(computer?.enabled(), "Packaged native desktop capability must load");
      assert.equal(
        computer.status().status,
        "ready",
        "The desktop host must resolve the packaged helper",
      );
      assert.equal(typeof computer.service.screenshot, "function");

      const ptyReleaseDir = join(unpackedElectronDir, "pty", "build", "Release");
      for (const binary of ["pty.node", "spawn-helper"]) {
        const archs = execFileSync("lipo", ["-archs", join(ptyReleaseDir, binary)], {
          encoding: "utf8",
          timeout: 10_000,
        })
          .trim()
          .split(/\s+/);
        assert.ok(
          archs.includes("arm64") && archs.includes("x86_64"),
          `Packaged ${binary} must be a universal macOS binary (found: ${archs.join(", ")})`,
        );
      }
    }
    const ptyManifest = JSON.parse(
      await readFile(join(unpackedElectronDir, "pty", "package.json"), "utf8"),
    );
    assert.equal(
      ptyManifest.type,
      "commonjs",
      "Staged node-pty directory must declare CommonJS package type",
    );
    const stagedPty = compiled.exports.loadNodePty();
    assert.equal(
      typeof stagedPty?.spawn,
      "function",
      "Packaged node-pty must load from staged dir",
    );
    {
      const ptyFile = process.platform === "win32" ? process.env.COMSPEC || "cmd.exe" : "/bin/sh";
      const ptyArgs =
        process.platform === "win32"
          ? ["/c", "echo eta-pty-ok"]
          : ["-c", "stty size; printf eta-pty-ok"];
      const ptyProc = stagedPty.spawn(ptyFile, ptyArgs, {
        name: "xterm-256color",
        cols: 80,
        rows: 24,
        cwd: temporary,
        env: process.env,
        ...(process.platform === "win32" ? { useConptyDll: true } : {}),
      });
      let ptyOutput = "";
      const dataDisposable = ptyProc.onData((chunk) => {
        ptyOutput += chunk;
      });
      try {
        const exitResult = await new Promise((resolveExit, rejectExit) => {
          const timer = setTimeout(() => {
            rejectExit(
              new Error(`Packaged PTY smoke test timed out; output=${JSON.stringify(ptyOutput)}`),
            );
          }, 10_000);
          const exitDisposable = ptyProc.onExit((event) => {
            clearTimeout(timer);
            exitDisposable.dispose();
            resolveExit(event);
          });
        });
        assert.equal(exitResult.exitCode, 0, `Packaged PTY exited with ${exitResult.exitCode}`);
        assert.match(
          ptyOutput,
          /eta-pty-ok/,
          `Unexpected PTY output: ${JSON.stringify(ptyOutput)}`,
        );
        if (process.platform !== "win32") {
          assert.match(
            ptyOutput,
            /\b24\s+80\b/,
            `Expected stty size 24 80, got: ${JSON.stringify(ptyOutput)}`,
          );
        }
      } finally {
        dataDisposable.dispose();
        try {
          ptyProc.kill();
        } catch {
          // Already exited.
        }
      }
    }
    const image = await compiled.exports.processImage(
      Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64"),
      "test.gif",
    );
    assert.equal(image.mimeType, "image/png", "Bundled codec must convert image attachments");
    assert.ok(image.data.length > 0);
    const data = join(temporary, "data");
    const workspace = join(temporary, "workspace");
    await mkdir(data);
    await mkdir(workspace);
    await verifyCodemode(
      compiled.exports.RuntimeCodemodeSandbox,
      join(isolated, asar ? "app.asar.unpacked/dist/electron" : "dist/electron"),
      workspace,
      "cjs",
    );
    await writeFile(
      join(data, "credentials.json"),
      JSON.stringify({
        version: 1,
        credentials: { anthropic: { type: "api_key", key: "eta-offline-packaging-test" } },
      }),
    );
    await writeFile(
      join(data, "settings.json"),
      JSON.stringify({ version: 1, settings: { defaultThinkingLevel: "off" } }),
    );
    application = await compiled.exports.createDesktopApplication(
      appRoot,
      workspace,
      data,
      undefined,
      compiled.exports.processImage,
    );
    await writeFile(
      join(workspace, "image.gif"),
      Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64"),
    );
    assert.equal(
      (await application.prepareImage({ path: "image.gif" }, workspace)).mimeType,
      "image/png",
    );
    const library = await application.library();
    assert.equal(library.projects.length, 1);
    assert.ok(library.models.length > 0, "Bundled model catalog must be available");
    assert.ok(library.providers.length > 0, "Bundled authentication providers must be available");
    // Exercise a bundled OAuth flow offline to verify OAuth loaders are registered on the same pi-ai instance as builtinModels.
    {
      const flow = application.startLogin("anthropic", "oauth");
      try {
        const waitForLogin = async (predicate, description) => {
          const deadline = Date.now() + 5_000;
          let state = application.loginState(flow.id);
          while (!predicate(state)) {
            if (state.status !== "running")
              assert.fail(
                `Bundled OAuth flow terminated before ${description}: ${JSON.stringify(state)}`,
              );
            if (Date.now() >= deadline)
              assert.fail(`Timed out waiting for ${description}: ${JSON.stringify(state)}`);
            await new Promise((resolveWait) => setTimeout(resolveWait, 20));
            state = application.loginState(flow.id);
          }
          return state;
        };
        const methodStep = await waitForLogin(
          (state) => state.prompt?.type === "select",
          "Anthropic login method selection",
        );
        application.answerLogin(flow.id, methodStep.prompt.id, "copy_code");
        const codeStep = await waitForLogin(
          (state) => state.prompt?.type === "manual_code" && state.links.length > 0,
          "Anthropic OAuth authorization URL and code prompt",
        );
        assert.match(codeStep.links[0].url, /^https:\/\/claude\.ai\/oauth\/authorize\?/);
      } finally {
        await application.cancelLogin(flow.id);
      }
      assert.equal(application.loginState(flow.id).status, "cancelled");
    }
    const workspaceId = library.workspaces[0].id;
    const thread = await application.createThread(workspaceId);
    assert.equal(thread.snapshot.sandbox.mode, "danger-full-access");
    await application.updateSettings({ defaultSandboxMode: "workspace-write" });
    const restricted = await application.createThread(workspaceId);
    assert.equal(restricted.snapshot.sandbox.mode, "workspace-write");
    if (process.platform !== "win32")
      assert.equal(restricted.snapshot.sandbox.available, true, restricted.snapshot.sandbox.reason);
    else assert.equal(restricted.snapshot.sandbox.available, false);
    const scheduled = await application.writeSchedule({
      threadId: thread.id,
      requestId: "packaged-schedule",
      change: {
        action: "create",
        name: "Packaged plan",
        prompt: "Review repository",
        rule: { type: "once", at: Date.now() + 3600000 },
      },
    });
    assert.equal(scheduled.state, "applied");
    const proposed = await application.proposeSchedule({
      threadId: thread.id,
      requestId: "packaged-proposal",
      sourceIdentity: "root:packaging",
      change: {
        action: "update",
        scheduleId: scheduled.scheduleId,
        expectedRevision: 1,
        patch: { prompt: "Updated review" },
      },
    });
    let snapshot = await application.scheduleSnapshot();
    const proposal = snapshot.snapshots[0].data.proposals.find(
      (value) => value.id === proposed.proposalId,
    );
    assert.equal(proposal.state, "pending");
    assert.equal(
      (
        await application.decideSchedule(
          {
            proposalId: proposal.id,
            contentFingerprint: proposal.contentFingerprint,
            requestId: "packaged-approve",
          },
          true,
        )
      ).state,
      "applied",
    );
    await application.updateSettings({
      defaultThinkingLevel: "low",
      defaultSandboxMode: "read-only",
    });
    await application.close();
    application = await compiled.exports.createDesktopApplication(
      appRoot,
      workspace,
      data,
      undefined,
      compiled.exports.processImage,
    );
    const restoredSettings = (await application.library()).settings;
    assert.equal(restoredSettings.defaultThinkingLevel, "low");
    assert.equal(restoredSettings.defaultSandboxMode, "read-only");
    assert.equal((await application.createThread(workspaceId)).snapshot.sandbox.mode, "read-only");
    const restored = (await application.scheduleSnapshot()).snapshots[0].data.schedules.find(
      (value) => value.id === scheduled.scheduleId,
    );
    assert.equal(restored.prompt, "Updated review");
    assert.equal(restored.revision, 2);
    assert.equal(
      (
        await application.writeSchedule({
          threadId: thread.id,
          requestId: "packaged-pause",
          change: { action: "pause", scheduleId: restored.id, expectedRevision: restored.revision },
        })
      ).state,
      "applied",
    );
    assert.equal((await application.library()).projects[0].id, library.projects[0].id);
    const pluginsSnap = await application.pluginsSnapshot();
    const molPlugin = pluginsSnap.plugins.find((p) => p.id === "mol-docking");
    assert.ok(molPlugin, "Packaged app must discover optional bundled plugins");
    assert.equal(molPlugin.enabled, false, "Optional bundled plugins must start disabled");
    console.log(
      "Packaged runtime verified: isolated Code mode worker/WASM/tool bridge and cancellation, startup, model catalog, authentication, image decoding, persistence, scheduled proposals and durable plans.",
    );
  } finally {
    await application?.close();
  }
}
