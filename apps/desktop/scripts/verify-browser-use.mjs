// Opt-in acceptance: starts a separate hidden Electron with a temporary profile and local pages.
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const desktop = fileURLToPath(new URL("..", import.meta.url));
const electron = createRequire(import.meta.url)("electron");
const directory = mkdtempSync(join(tmpdir(), "eta-browser-use-"));
const output = join(directory, "app");
const run = (command, args, env = {}, cwd = desktop) => {
  const { status, error } = spawnSync(command, args, {
    cwd,
    stdio: "inherit",
    env: { ...process.env, ...env },
    timeout: 180_000,
  });
  if (error) throw error;
  return status ?? 1;
};
try {
  // Pack only reads the configuration of its working directory; from the app's it would replace dist.
  const fixture = join(desktop, "scripts/browser-use");
  const built = run("vp", ["pack"], { ETA_VERIFY_OUTPUT: output }, fixture);
  if (built) process.exitCode = built;
  else {
    writeFileSync(join(output, "package.json"), '{"name":"eta-browser-use","main":"main.cjs"}');
    // Separate processes and profiles: the two parts share nothing.
    const parts = ["basic", "lab"].map(async (part) => {
      const child = spawn(electron, [output], {
        cwd: desktop,
        stdio: "inherit",
        env: {
          ...process.env,
          ETA_VERIFY_PART: part,
          ETA_VERIFY_PROFILE: join(directory, part),
        },
        timeout: 180_000,
      });
      const [code] = await once(child, "exit");
      return code ?? 1;
    });
    process.exitCode = Math.max(...(await Promise.all(parts)));
  }
} finally {
  rmSync(directory, { recursive: true, force: true });
}
