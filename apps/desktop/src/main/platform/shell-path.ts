import { execFile } from "node:child_process";
import { userInfo } from "node:os";
import { promisify } from "node:util";

const execute = promisify(execFile);
const marker = "\0eta-shell-path\0";

function readPathEnv(
  environment: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): string | undefined {
  if (environment.PATH !== undefined) return environment.PATH;
  if (platform !== "win32") return undefined;
  for (const [key, value] of Object.entries(environment)) {
    if (key.toLowerCase() === "path" && value !== undefined) return value;
  }
  return undefined;
}

function defaultPosixShell(environment: NodeJS.ProcessEnv, platform: NodeJS.Platform): string {
  const configured = environment.SHELL?.trim();
  if (configured) return configured;
  try {
    const passwdShell = userInfo().shell?.trim();
    if (passwdShell) return passwdShell;
  } catch {
    // Containers or restricted UIDs may have no /etc/passwd entry.
  }
  return platform === "darwin" ? "/bin/zsh" : "/bin/sh";
}

/** Desktop launches inherit a minimal PATH; recover shell setup once before opening runtimes. */
export async function resolveShellPath(environment = process.env, platform = process.platform) {
  const inheritedPath = readPathEnv(environment, platform);
  if (platform === "win32") return inheritedPath;
  const pathDelimiter = ":";
  try {
    const { stdout } = await execute(
      defaultPosixShell(environment, platform),
      ["-ilc", "printf '\\0eta-shell-path\\0%s\\0' \"$PATH\""],
      {
        env: environment,
        cwd: environment.HOME,
        timeout: 5000,
        killSignal: "SIGKILL",
        maxBuffer: 1024 * 1024,
      },
    );
    const start = stdout.indexOf(marker);
    const end = stdout.indexOf("\0", start + marker.length);
    if (start < 0 || end < 0) throw new Error("Login shell did not report its PATH");
    const shellPath = stdout.slice(start + marker.length, end);
    const shellEntries = shellPath.split(pathDelimiter).filter(Boolean);
    if (shellEntries.length === 0) throw new Error("Login shell reported an empty PATH");
    const inheritedEntries = inheritedPath?.split(pathDelimiter).filter(Boolean) ?? [];
    // Retain paths supplied by a terminal or development launcher as well as shell setup.
    return [...new Set([...shellEntries, ...inheritedEntries])].join(pathDelimiter);
  } catch (error) {
    console.warn("Unable to load login shell PATH; using the inherited PATH", error);
    return inheritedPath;
  }
}
