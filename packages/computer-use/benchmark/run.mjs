// Repeatable task benchmark for the native helper and ComputerService, without a model.
//
//   vp run @eta/computer-use#build
//   node packages/computer-use/benchmark/run.mjs --allow-desktop [--rounds=3] [--output=file]
//
// It opens two dedicated windows and sends real background input to them only. The terminal
// running it needs Accessibility and Screen Recording permission. Keep the Mac unlocked.
import { execFileSync, spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { buildNative } from "../scripts/build-native.mjs";

const option = (name) =>
  process.argv.find((value) => value.startsWith(`--${name}=`))?.slice(name.length + 3);
if (process.platform !== "darwin") throw new Error("The benchmark requires macOS");
if (!process.argv.includes("--allow-desktop")) {
  console.error("This benchmark operates real windows. Re-run with --allow-desktop to continue.");
  process.exit(2);
}
const rounds = Number(option("rounds") ?? 3);
if (!Number.isSafeInteger(rounds) || rounds < 1 || rounds > 20)
  throw new Error("--rounds must be between 1 and 20");

const { ComputerService } = await import("../dist/service.mjs");
const { createMacComputerAdapter } = await import("../dist/mac/adapter.mjs");
const { createAccessibilityBridge } = await import("../dist/mac/accessibility.mjs");

const directory = await mkdtemp(join(tmpdir(), "eta-computer-benchmark-"));
const processes = [];
const check = (condition, message) => {
  if (!condition) throw new Error(message);
};
const read = async (path) => JSON.parse(await readFile(path, "utf8").catch(() => "{}"));
const until = async (path, accept, message, timeout = 5000) => {
  const deadline = performance.now() + timeout;
  for (;;) {
    const state = await read(path);
    if (accept(state)) return state;
    if (performance.now() > deadline)
      throw new Error(`${message}; fixture state: ${JSON.stringify(state)}`);
    await delay(40);
  }
};
const launch = async (command, args, output, env = process.env) => {
  const child = spawn(command, args, { stdio: "ignore", env });
  processes.push(child);
  const failed = new Promise((_, reject) => child.once("error", reject));
  await Promise.race([
    until(output, (state) => state.ready, "Fixture did not start", 15000),
    failed,
  ]);
  return child;
};
const stop = async (child) => {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const closed = new Promise((resolve) => child.once("exit", resolve));
  child.kill("SIGTERM");
  const timer = setTimeout(() => child.kill("SIGKILL"), 3000);
  await closed;
  clearTimeout(timer);
};

/** One admission. Counts what a model would have received. */
function session(service) {
  const owner = { active: () => true };
  const signal = AbortSignal.timeout(60_000);
  const used = { steps: 0, characters: 0, axReads: 0 };
  let current;
  const accept = (result) => {
    used.steps++;
    used.characters += (result.accessibilityUpdate?.text ?? result.accessibility ?? "").length;
    used.axReads += result.observation?.axReads ?? 0;
    if (result.frame) current = result;
    return result;
  };
  const index = (pattern) => {
    const line = current.accessibility.split("\n").find((value) => pattern.test(value));
    check(line, `No control matches ${pattern}`);
    return Number(/\[(\d+)\]/.exec(line)[1]);
  };
  return {
    used,
    index,
    observe: async (target, screenshot) =>
      accept(await service.observe(owner, target, signal, undefined, screenshot)),
    input: async (input) => accept(await service.input(owner, current.frame.id, input, signal)),
    click: async (pattern, extra = {}) =>
      accept(
        await service.input(
          owner,
          current.frame.id,
          { action: "click", elementIndex: index(pattern), button: "left", count: 1, ...extra },
          signal,
        ),
      ),
    wait: async (condition) =>
      accept(await service.waitUntil(owner, current.frame.id, condition, 5000, signal)),
    zoom: (region) => service.zoom(owner, current.frame.id, region, signal),
    release: () => service.release(owner),
  };
}

const scenarios = {
  "appkit: slow button is one confirmed press": async (s, { native, state }) => {
    const before = (await read(state)).slow ?? 0;
    await s.observe({ app: native });
    const typed = await s.input({
      action: "set_value",
      elementIndex: s.index(/AXTextField.*Name/),
      text: "Ada",
    });
    check(typed.verification.status === "satisfied", "set_value was not verified");
    const pressed = await s.click(/Slow Save/);
    check(pressed.applied === "yes", `press reported ${pressed.applied}`);
    const after = await until(state, (value) => value.slow > before, "Press did not arrive");
    check(after.slow === before + 1 && after.saved === "Ada", "Wrong saved state");
  },
  "appkit: inserting a row sends a small update": async (s, { native }) => {
    await s.observe({ app: native });
    const result = await s.click(/Insert Row/);
    const { text } = result.accessibilityUpdate;
    check(text.length * 4 < result.accessibility.length, `Update was ${text.length} characters`);
  },
  "appkit: closing a dialog is a successful result": async (s, { native, state }) => {
    const before = (await read(state)).confirmed ?? 0;
    await s.observe({ app: native });
    const opened = await s.click(/Open Dialog/);
    const dialog = opened.newWindows?.find((window) => window.title === "Benchmark Dialog");
    check(dialog, "New window was not reported");
    await s.observe({ app: native, windowId: dialog.windowId });
    const closed = await s.click(/Confirm/);
    check(closed.targetClosed && closed.windows.length === 1, "Closure was not reported");
    await until(state, (value) => value.confirmed === before + 1, "Dialog was not confirmed");
  },
  "appkit: wait for partial text": async (s, { native }) => {
    await s.observe({ app: native });
    await s.click(/Start Job/);
    const { wait } = await s.wait({ kind: "present", text: "saved 3", match: "contains" });
    check(wait.status === "satisfied", `Wait ended as ${wait.status}`);
  },
  "appkit: application menu, punctuation chord and modifier click": async (
    s,
    { native, state },
  ) => {
    const before = await read(state);
    await s.observe({ app: native, surface: "app_menu" });
    await s.click(/Record Command/);
    await until(state, (v) => v.command === (before.command ?? 0) + 1, "Menu command missing");
    await s.observe({ app: native });
    await s.click(/Modifier Target/, { modifiers: ["shift"] });
    await until(state, (v) => v.shift === true, "Shift was not held");
    await s.input({ action: "key", keys: ["cmd", ","], repeat: 2 });
    await until(state, (v) => v.comma === (before.comma ?? 0) + 2, "Chord count differs");
  },
  "appkit: zoom returns more detail and keeps the frame": async (s, { native }) => {
    const shot = await s.observe({ app: native }, true);
    await s.zoom({ x: 0, y: 0, width: shot.frame.imageWidth / 2, height: 80 });
    await s.click(/Insert Row/);
  },
  "electron: web controls are published and saved": async (s, { web, webState }) => {
    await s.observe({ app: web });
    const value = `Project ${performance.now()}`;
    await s.input({
      action: "set_value",
      elementIndex: s.index(/AXTextField/),
      text: value,
    });
    await s.click(/Web Save/);
    await until(webState, (state) => state.saved === value, "Web form was not saved");
  },
};

const results = [];
let bridge;
try {
  const helper = join(directory, "native");
  const fixture = join(directory, "fixture");
  await buildNative(helper, { hostOnly: true });
  execFileSync("xcrun", [
    "swiftc",
    fileURLToPath(new URL("fixture.swift", import.meta.url)),
    "-o",
    fixture,
  ]);
  const binary = join(helper, "eta-accessibility");
  const selfTest = JSON.parse(execFileSync(binary, ["--self-test"], { encoding: "utf8" }));
  check(selfTest.backgroundInput, "Background input is unavailable on this system");
  bridge = createAccessibilityBridge(binary);
  const service = new ComputerService(
    createMacComputerAdapter({
      // The helper checks both permissions itself and reports the missing one.
      permissions: () => ({ screen: true, accessibility: true }),
      accessibility: bridge,
    }),
  );
  const state = join(directory, "native.json");
  const webState = join(directory, "web.json");
  const electron = createRequire(new URL("../../../apps/desktop/package.json", import.meta.url))(
    "electron",
  );
  const native = await launch(fixture, [state], state);
  const { ELECTRON_RUN_AS_NODE: _ignored, ...env } = process.env;
  const web = await launch(
    electron,
    [fileURLToPath(new URL("electron", import.meta.url)), webState, join(directory, "profile")],
    webState,
    env,
  );
  const targets = { native: `pid:${native.pid}`, web: `pid:${web.pid}`, state, webState };
  for (const [name, run] of Object.entries(scenarios))
    for (let round = 0; round < rounds; round++) {
      const s = session(service);
      const started = performance.now();
      let error;
      try {
        await run(s, targets);
      } catch (caught) {
        error = `${caught.code ?? "failed"}: ${caught.message}`;
      } finally {
        await s.release();
      }
      results.push({
        name,
        round,
        passed: error === undefined,
        ms: Math.round(performance.now() - started),
        ...s.used,
        ...(error === undefined ? {} : { error }),
      });
    }
} finally {
  await Promise.allSettled(processes.map(stop));
  await bridge?.reset().catch(() => {});
  await rm(directory, { recursive: true, force: true });
}

const median = (values) => values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)];
console.table(
  Object.keys(scenarios).map((name) => {
    const runs = results.filter((result) => result.name === name);
    return {
      scenario: name,
      passed: `${runs.filter((run) => run.passed).length}/${runs.length}`,
      ms: median(runs.map((run) => run.ms)),
      steps: median(runs.map((run) => run.steps)),
      characters: median(runs.map((run) => run.characters)),
      axReads: median(runs.map((run) => run.axReads)),
    };
  }),
);
for (const { name, round, error } of results)
  if (error) console.error(`${name} [${round}] ${error}`);
const output = option("output");
if (output) await writeFile(output, `${JSON.stringify(results, null, 2)}\n`);
if (results.some((result) => !result.passed)) process.exitCode = 1;
