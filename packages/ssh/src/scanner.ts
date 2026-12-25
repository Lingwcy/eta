import { spawn } from "node:child_process";
import { open, readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { parse as parseYaml } from "yaml";
import { expandTilde, parseSshConfigFile } from "./config-parser.ts";
import { isValidSshToken, parseSshTargetInput } from "./ssh-args.ts";
import type {
  SshAgentKey,
  SshAuthKind,
  SshDiscoverySnapshot,
  SshKeyFile,
  SshSourceKind,
  SshTarget,
} from "./types.ts";

export interface SshScannerOptions {
  readonly homeDir?: string;
  readonly platform?: NodeJS.Platform;
  readonly env?: NodeJS.ProcessEnv;
  readonly sshBinary?: string;
  readonly sshAddBinary?: string;
  readonly checkAgent?: boolean;
  readonly checkSshBinary?: boolean;
  readonly includeKnownHosts?: boolean;
  readonly extraConfigPaths?: readonly string[];
}

interface RawDiscoveredTarget {
  readonly alias?: string;
  readonly label?: string;
  readonly target: string;
  readonly host: string;
  readonly user?: string;
  readonly port?: number;
  readonly identityFiles?: readonly string[];
  readonly proxyJump?: string;
  readonly configFile?: string;
  readonly source: SshSourceKind;
  readonly sourceDetail?: string;
  readonly remotePaths?: readonly string[];
}

interface CommandRunResult {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly error?: Error;
}

function runCommandWithTimeout(
  command: string,
  args: readonly string[],
  timeoutMs: number,
  env?: NodeJS.ProcessEnv,
): Promise<CommandRunResult> {
  return new Promise((resolve) => {
    let settled = false;
    let stdout = "";
    let stderr = "";
    let child: ReturnType<typeof spawn>;

    try {
      child = spawn(command, [...args], {
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
        env,
      });
    } catch (error) {
      resolve({
        status: null,
        stdout: "",
        stderr: "",
        error: error instanceof Error ? error : new Error(String(error)),
      });
      return;
    }

    const done = (result: CommandRunResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // Process already exited.
      }
      done({ status: null, stdout, stderr, error: new Error("Timed out") });
    }, timeoutMs);
    timer.unref?.();

    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      if (stdout.length < 128 * 1024) stdout += chunk;
    });
    child.stderr?.on("data", (chunk: string) => {
      if (stderr.length < 32 * 1024) stderr += chunk;
    });
    child.once("error", (error) => {
      done({ status: null, stdout, stderr, error });
    });
    child.once("close", (status) => {
      done({ status, stdout, stderr });
    });
  });
}

async function detectSshBinary(sshBinary: string, env?: NodeJS.ProcessEnv): Promise<boolean> {
  const result = await runCommandWithTimeout(sshBinary, ["-V"], 2000, env);
  if (result.error) return false;
  return result.status === 0 || /openssh/i.test(result.stderr) || /openssh/i.test(result.stdout);
}

async function scanSshAgent(
  sshAddBinary: string,
  env?: NodeJS.ProcessEnv,
): Promise<{ available: boolean; keys: SshAgentKey[] }> {
  const result = await runCommandWithTimeout(sshAddBinary, ["-L"], 3000, env);
  if (result.error || result.status === null) {
    return { available: false, keys: [] };
  }
  // OpenSSH `ssh-add -L`: exit 0 = keys listed, exit 1 = agent running with no identities, exit 2 = no agent.
  if (result.status === 2) {
    return { available: false, keys: [] };
  }
  const combinedErr = `${result.stdout}\n${result.stderr}`.toLowerCase();
  if (
    combinedErr.includes("could not open a connection") ||
    combinedErr.includes("error connecting to agent") ||
    combinedErr.includes("unable to connect")
  ) {
    return { available: false, keys: [] };
  }

  const keys: SshAgentKey[] = [];
  if (result.status === 0) {
    for (const line of result.stdout.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("The agent has no identities")) continue;
      const parts = trimmed.split(/\s+/);
      if (parts.length < 2) continue;
      const type = parts[0]!;
      const blob = parts[1]!;
      const comment = parts.length > 2 ? parts.slice(2).join(" ") : undefined;
      keys.push({
        type,
        fingerprint: blob.slice(0, 16),
        ...(comment ? { comment } : {}),
      });
    }
  }
  return { available: true, keys };
}

const SKIP_SSH_DIR_NAMES = new Set([
  "config",
  "known_hosts",
  "known_hosts.old",
  "authorized_keys",
  "authorized_keys2",
  "environment",
  "rc",
]);

/** Reads only the header (first 512 bytes) of candidate key files — never returns key material. */
async function scanLocalKeyFiles(homeDir: string): Promise<SshKeyFile[]> {
  const sshDir = join(homeDir, ".ssh");
  let entries;
  try {
    entries = await readdir(sshDir, { withFileTypes: true });
  } catch {
    return [];
  }

  const keys: SshKeyFile[] = [];
  for (const entry of entries) {
    if (!entry.isFile() && !entry.isSymbolicLink()) continue;
    const name = entry.name;
    if (
      SKIP_SSH_DIR_NAMES.has(name) ||
      name.endsWith(".pub") ||
      name.endsWith(".bak") ||
      name.endsWith(".sock") ||
      name.startsWith(".")
    ) {
      continue;
    }

    const filePath = join(sshDir, name);
    try {
      const handle = await open(filePath, "r");
      try {
        const buffer = Buffer.alloc(512);
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
        if (bytesRead === 0) continue;
        const header = buffer.subarray(0, bytesRead).toString("utf8");
        if (!header.includes("PRIVATE KEY-----")) continue;

        let type: string | undefined;
        if (header.includes("BEGIN OPENSSH PRIVATE KEY")) type = "openssh";
        else if (header.includes("BEGIN RSA PRIVATE KEY")) type = "rsa";
        else if (header.includes("BEGIN EC PRIVATE KEY")) type = "ecdsa";
        else if (header.includes("BEGIN DSA PRIVATE KEY")) type = "dsa";
        else if (header.includes("BEGIN ENCRYPTED PRIVATE KEY")) type = "pkcs8";
        else if (header.includes("BEGIN PRIVATE KEY")) type = "pkcs8";

        let encrypted =
          header.includes("Proc-Type: 4,ENCRYPTED") ||
          header.includes("BEGIN ENCRYPTED PRIVATE KEY");

        if (!encrypted && type === "openssh") {
          // OpenSSH v1 format encodes ciphername right after `openssh-key-v1\0` in base64 body.
          const lines = header
            .split(/\r?\n/)
            .filter((line) => line.length > 0 && !line.startsWith("-----"));
          if (lines.length > 0) {
            const decoded = Buffer.from(lines.join(""), "base64");
            const magic = Buffer.from("openssh-key-v1\0", "utf8");
            if (
              decoded.subarray(0, magic.length).equals(magic) &&
              decoded.length >= magic.length + 8
            ) {
              const cipherLen = decoded.readUInt32BE(magic.length);
              const cipherStart = magic.length + 4;
              if (cipherLen > 0 && cipherStart + cipherLen <= decoded.length) {
                const cipherName = decoded
                  .subarray(cipherStart, cipherStart + cipherLen)
                  .toString("utf8");
                encrypted = cipherName !== "none";
              }
            }
          }
        }

        keys.push({ path: filePath, name, encrypted, ...(type ? { type } : {}) });
      } finally {
        await handle.close();
      }
    } catch {
      // Unreadable file; skip cleanly.
    }
  }

  return keys.sort((a, b) => a.name.localeCompare(b.name));
}

function appSupportDir(platform: NodeJS.Platform, homeDir: string, env: NodeJS.ProcessEnv): string {
  if (platform === "darwin") return join(homeDir, "Library", "Application Support");
  if (platform === "win32") return env.APPDATA || join(homeDir, "AppData", "Roaming");
  return env.XDG_CONFIG_HOME || join(homeDir, ".config");
}

function stripJsonc(raw: string): string {
  let out = "";
  let inString = false;
  let escaping = false;
  let inLineComment = false;
  let inBlockComment = false;

  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!;
    const next = raw[i + 1];

    if (inLineComment) {
      if (ch === "\n") {
        inLineComment = false;
        out += ch;
      }
      continue;
    }
    if (inBlockComment) {
      if (ch === "*" && next === "/") {
        inBlockComment = false;
        i += 1;
      }
      continue;
    }
    if (inString) {
      out += ch;
      if (escaping) {
        escaping = false;
      } else if (ch === "\\") {
        escaping = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === "/" && next === "/") {
      inLineComment = true;
      i += 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      inBlockComment = true;
      i += 1;
      continue;
    }
    out += ch;
  }

  // Strip trailing commas before `}` or `]`.
  return out.replace(/,\s*([}\]])/g, "$1");
}

function parseJsoncObject(raw: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(stripJsonc(raw));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Ignore malformed config files.
  }
  return null;
}

function decodeVsCodeSshAuthority(authority: string): string | null {
  let decoded = authority;
  try {
    decoded = decodeURIComponent(authority);
  } catch {
    // Use raw authority when percent decoding fails.
  }
  if (!decoded.startsWith("ssh-remote+")) return null;
  const tail = decoded.slice("ssh-remote+".length).trim();
  if (!tail) return null;

  // Newer VS Code / Cursor versions hex-encode a JSON payload `{ hostName: "..." }`.
  if (/^[0-9a-f]{4,}$/i.test(tail) && tail.length % 2 === 0) {
    try {
      const jsonText = Buffer.from(tail, "hex").toString("utf8");
      const parsed: unknown = JSON.parse(jsonText);
      if (parsed && typeof parsed === "object" && "hostName" in parsed) {
        const hostName = (parsed as { hostName?: unknown }).hostName;
        if (typeof hostName === "string" && isValidSshToken(hostName)) {
          return hostName;
        }
      }
    } catch {
      // Fall through to plain host string.
    }
  }

  return isValidSshToken(tail) ? tail : null;
}

function extractVsCodeSshUri(uri: string): { hostKey: string; remotePath?: string } | null {
  if (!uri.startsWith("vscode-remote://")) return null;
  const rest = uri.slice("vscode-remote://".length);
  const slashIndex = rest.indexOf("/");
  const authority = slashIndex === -1 ? rest : rest.slice(0, slashIndex);
  const rawPath = slashIndex === -1 ? undefined : rest.slice(slashIndex);

  const hostKey = decodeVsCodeSshAuthority(authority);
  if (!hostKey) return null;

  let remotePath: string | undefined;
  if (rawPath && rawPath.length > 1) {
    try {
      remotePath = decodeURIComponent(rawPath);
    } catch {
      remotePath = rawPath;
    }
    // Trim workspace file suffixes if present only when clearly a folder path.
    if (remotePath.endsWith(".code-workspace")) {
      const lastSlash = remotePath.lastIndexOf("/");
      remotePath = lastSlash > 0 ? remotePath.slice(0, lastSlash) : undefined;
    }
  }
  return { hostKey, ...(remotePath ? { remotePath } : {}) };
}

function collectStringsFromUnknown(value: unknown, out: string[], depth = 0): void {
  if (depth > 8 || out.length > 500) return;
  if (typeof value === "string") {
    if (value.startsWith("vscode-remote://")) out.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectStringsFromUnknown(item, out, depth + 1);
    return;
  }
  if (value && typeof value === "object") {
    for (const entry of Object.values(value as Record<string, unknown>)) {
      collectStringsFromUnknown(entry, out, depth + 1);
    }
  }
}

async function scanVsCodeFork(
  source: "vscode" | "cursor" | "windsurf" | "trae",
  appDirName: string,
  baseAppDir: string,
  homeDir: string,
): Promise<{ found: boolean; targets: RawDiscoveredTarget[] }> {
  const userDir = join(baseAppDir, appDirName, "User");
  const settingsPath = join(userDir, "settings.json");
  const storagePath = join(userDir, "globalStorage", "storage.json");

  const targets: RawDiscoveredTarget[] = [];
  let found = false;

  // 1. settings.json: remote.SSH.configFile & remote.SSH.remotePlatform
  try {
    const rawSettings = await readFile(settingsPath, "utf8");
    found = true;
    const settings = parseJsoncObject(rawSettings);
    if (settings) {
      const customConfig = settings["remote.SSH.configFile"];
      if (typeof customConfig === "string" && customConfig.trim().length > 0) {
        const expandedConfig = expandTilde(customConfig.trim(), homeDir);
        const parsedHosts = await parseSshConfigFile(expandedConfig, { homeDir });
        for (const host of parsedHosts) {
          targets.push({
            alias: host.alias,
            label: host.alias,
            target: host.alias,
            host: host.hostName ?? host.alias,
            ...(host.user ? { user: host.user } : {}),
            ...(host.port !== undefined ? { port: host.port } : {}),
            identityFiles: host.identityFiles,
            ...(host.proxyJump ? { proxyJump: host.proxyJump } : {}),
            configFile: expandedConfig,
            source,
            sourceDetail: expandedConfig,
          });
        }
      }

      const remotePlatform = settings["remote.SSH.remotePlatform"];
      if (remotePlatform && typeof remotePlatform === "object" && !Array.isArray(remotePlatform)) {
        for (const hostKey of Object.keys(remotePlatform)) {
          const parsed = parseSshTargetInput(hostKey);
          if (!parsed) continue;
          targets.push({
            alias: !hostKey.includes("@") && !hostKey.includes(":") ? hostKey : undefined,
            label: hostKey,
            target: parsed.target,
            host: parsed.host ?? parsed.target,
            ...(parsed.user ? { user: parsed.user } : {}),
            ...(parsed.port !== undefined ? { port: parsed.port } : {}),
            source,
            sourceDetail: settingsPath,
          });
        }
      }
    }
  } catch {
    // App not installed or settings absent.
  }

  // 2. globalStorage/storage.json: recent ssh-remote URIs + remote project directories
  try {
    const rawStorage = await readFile(storagePath, "utf8");
    found = true;
    const parsedStorage: unknown = JSON.parse(rawStorage);
    const uris: string[] = [];
    collectStringsFromUnknown(parsedStorage, uris);
    const pathsByHost = new Map<string, string[]>();
    for (const uri of uris) {
      const extracted = extractVsCodeSshUri(uri);
      if (!extracted) continue;
      let list = pathsByHost.get(extracted.hostKey);
      if (!list) {
        list = [];
        pathsByHost.set(extracted.hostKey, list);
      }
      if (extracted.remotePath && !list.includes(extracted.remotePath)) {
        list.push(extracted.remotePath);
      }
    }
    for (const [hostKey, remotePaths] of pathsByHost) {
      const parsed = parseSshTargetInput(hostKey);
      if (!parsed) continue;
      targets.push({
        alias: !hostKey.includes("@") && !hostKey.includes(":") ? hostKey : undefined,
        label: hostKey,
        target: parsed.target,
        host: parsed.host ?? parsed.target,
        ...(parsed.user ? { user: parsed.user } : {}),
        ...(parsed.port !== undefined ? { port: parsed.port } : {}),
        source,
        sourceDetail: storagePath,
        remotePaths,
      });
    }
  } catch {
    // Storage absent or unreadable.
  }

  return { found, targets };
}

function decodeXmlEntities(text: string): string {
  return text
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

function parseXmlAttributes(tagBody: string): Map<string, string> {
  const attrs = new Map<string, string>();
  const regex = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  for (const match of tagBody.matchAll(regex)) {
    const name = match[1];
    const value = match[2] ?? match[3] ?? "";
    if (name) attrs.set(name, decodeXmlEntities(value));
  }
  return attrs;
}

async function scanJetBrains(
  baseAppDir: string,
  homeDir: string,
): Promise<{ found: boolean; targets: RawDiscoveredTarget[] }> {
  const jbDir = join(baseAppDir, "JetBrains");
  let productDirs;
  try {
    productDirs = await readdir(jbDir, { withFileTypes: true });
  } catch {
    return { found: false, targets: [] };
  }

  const targets: RawDiscoveredTarget[] = [];
  let found = false;

  for (const product of productDirs) {
    if (!product.isDirectory()) continue;
    const xmlPath = join(jbDir, product.name, "options", "sshConfigs.xml");
    let xml: string;
    try {
      xml = await readFile(xmlPath, "utf8");
      found = true;
    } catch {
      continue;
    }

    const tagRegex = /<sshConfig\b([^>]*)\/?>/g;
    for (const match of xml.matchAll(tagRegex)) {
      const attrs = parseXmlAttributes(match[1] ?? "");
      const host = attrs.get("host")?.trim();
      if (!host || !isValidSshToken(host)) continue;
      const user = attrs.get("username")?.trim();
      const validUser = user && isValidSshToken(user) ? user : undefined;
      const portRaw = attrs.get("port")?.trim();
      const parsedPort = portRaw ? Number(portRaw) : undefined;
      const port =
        parsedPort !== undefined &&
        Number.isInteger(parsedPort) &&
        parsedPort >= 1 &&
        parsedPort <= 65535
          ? parsedPort
          : undefined;
      const customName = attrs.get("customName")?.trim();
      const keyPathRaw = attrs.get("keyPath")?.trim();
      const keyPath = keyPathRaw ? expandTilde(keyPathRaw, homeDir) : undefined;
      const target = validUser ? `${validUser}@${host}` : host;

      targets.push({
        label: customName || target,
        target,
        host,
        ...(validUser ? { user: validUser } : {}),
        ...(port !== undefined ? { port } : {}),
        ...(keyPath ? { identityFiles: [keyPath] } : {}),
        source: "jetbrains",
        sourceDetail: product.name,
      });
    }
  }

  return { found, targets };
}

async function scanTabby(
  baseAppDir: string,
  homeDir: string,
): Promise<{ found: boolean; targets: RawDiscoveredTarget[] }> {
  const configPath = join(baseAppDir, "tabby", "config.yaml");
  let raw: string;
  try {
    raw = await readFile(configPath, "utf8");
  } catch {
    return { found: false, targets: [] };
  }

  const targets: RawDiscoveredTarget[] = [];
  try {
    const parsed: unknown = parseYaml(raw);
    if (!parsed || typeof parsed !== "object") return { found: true, targets };
    const profiles = (parsed as { profiles?: unknown }).profiles;
    if (!Array.isArray(profiles)) return { found: true, targets };

    for (const item of profiles) {
      if (!item || typeof item !== "object") continue;
      const profile = item as Record<string, unknown>;
      if (profile.type !== "ssh") continue;
      const options = profile.options;
      if (!options || typeof options !== "object") continue;
      const opts = options as Record<string, unknown>;
      const host = typeof opts.host === "string" ? opts.host.trim() : "";
      if (!host || !isValidSshToken(host)) continue;
      const userRaw = typeof opts.user === "string" ? opts.user.trim() : "";
      const user = userRaw && isValidSshToken(userRaw) ? userRaw : undefined;
      const portRaw =
        typeof opts.port === "number"
          ? opts.port
          : typeof opts.port === "string"
            ? Number(opts.port)
            : undefined;
      const port =
        portRaw !== undefined && Number.isInteger(portRaw) && portRaw >= 1 && portRaw <= 65535
          ? portRaw
          : undefined;
      const privateKeys: string[] = [];
      if (Array.isArray(opts.privateKeys)) {
        for (const k of opts.privateKeys) {
          if (typeof k === "string" && k.trim()) {
            const cleaned = k.trim().replace(/^file:\/\//, "");
            privateKeys.push(expandTilde(cleaned, homeDir));
          }
        }
      }
      const name =
        typeof profile.name === "string" && profile.name.trim() ? profile.name.trim() : undefined;
      const target = user ? `${user}@${host}` : host;

      targets.push({
        label: name || target,
        target,
        host,
        ...(user ? { user } : {}),
        ...(port !== undefined ? { port } : {}),
        ...(privateKeys.length > 0 ? { identityFiles: privateKeys } : {}),
        source: "tabby",
        sourceDetail: configPath,
      });
    }
  } catch {
    // Malformed YAML; return empty targets.
  }

  return { found: true, targets };
}

async function scanWindTerm(
  homeDir: string,
): Promise<{ found: boolean; targets: RawDiscoveredTarget[] }> {
  const candidateRoots = [
    join(homeDir, ".wind", "profiles"),
    join(homeDir, "Documents", "WindTerm", "profiles"),
  ];
  const targets: RawDiscoveredTarget[] = [];
  let found = false;

  for (const root of candidateRoots) {
    let profileDirs;
    try {
      profileDirs = await readdir(root, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const dir of profileDirs) {
      if (!dir.isDirectory()) continue;
      const sessionsPath = join(root, dir.name, "user.sessions");
      let raw: string;
      try {
        raw = await readFile(sessionsPath, "utf8");
        found = true;
      } catch {
        continue;
      }

      try {
        const parsed: unknown = JSON.parse(raw);
        if (!Array.isArray(parsed)) continue;
        for (const item of parsed) {
          if (!item || typeof item !== "object") continue;
          const session = item as Record<string, unknown>;
          const protocol =
            typeof session["session.protocol"] === "string" ? session["session.protocol"] : "";
          if (protocol.toUpperCase() !== "SSH") continue;

          const hostRaw =
            typeof session["session.target"] === "string" ? session["session.target"].trim() : "";
          if (!hostRaw || !isValidSshToken(hostRaw)) continue;
          const userRaw =
            typeof session["session.user"] === "string" ? session["session.user"].trim() : "";
          const user = userRaw && isValidSshToken(userRaw) ? userRaw : undefined;
          const portRaw = session["session.port"];
          const parsedPort =
            typeof portRaw === "number"
              ? portRaw
              : typeof portRaw === "string"
                ? Number(portRaw)
                : undefined;
          const port =
            parsedPort !== undefined &&
            Number.isInteger(parsedPort) &&
            parsedPort >= 1 &&
            parsedPort <= 65535
              ? parsedPort
              : undefined;
          const label =
            typeof session["session.label"] === "string" && session["session.label"].trim()
              ? session["session.label"].trim()
              : undefined;
          const keyRaw =
            typeof session["session.privateKey"] === "string" &&
            session["session.privateKey"].trim()
              ? expandTilde(session["session.privateKey"].trim(), homeDir)
              : undefined;
          const target = user ? `${user}@${hostRaw}` : hostRaw;

          targets.push({
            label: label || target,
            target,
            host: hostRaw,
            ...(user ? { user } : {}),
            ...(port !== undefined ? { port } : {}),
            ...(keyRaw ? { identityFiles: [keyRaw] } : {}),
            source: "windterm",
            sourceDetail: sessionsPath,
          });
        }
      } catch {
        // Ignore malformed sessions file.
      }
    }
  }

  return { found, targets };
}

async function scanITerm2(
  platform: NodeJS.Platform,
  baseAppDir: string,
  homeDir: string,
): Promise<{ found: boolean; targets: RawDiscoveredTarget[] }> {
  if (platform !== "darwin") return { found: false, targets: [] };
  const profilesDir = join(baseAppDir, "iTerm2", "DynamicProfiles");
  let entries;
  try {
    entries = await readdir(profilesDir, { withFileTypes: true });
  } catch {
    return { found: false, targets: [] };
  }

  const targets: RawDiscoveredTarget[] = [];
  let found = false;

  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
    const filePath = join(profilesDir, entry.name);
    let raw: string;
    try {
      raw = await readFile(filePath, "utf8");
      found = true;
    } catch {
      continue;
    }

    try {
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object") continue;
      const profiles = (parsed as { Profiles?: unknown }).Profiles;
      if (!Array.isArray(profiles)) continue;
      for (const item of profiles) {
        if (!item || typeof item !== "object") continue;
        const profile = item as Record<string, unknown>;
        const command = typeof profile.Command === "string" ? profile.Command.trim() : "";
        if (!/^ssh\s+/i.test(command)) continue;
        const parsedCmd = parseSshTargetInput(command);
        if (!parsedCmd) continue;
        const name =
          typeof profile.Name === "string" && profile.Name.trim() ? profile.Name.trim() : undefined;
        targets.push({
          label: name || parsedCmd.label || parsedCmd.target,
          target: parsedCmd.target,
          host: parsedCmd.host ?? parsedCmd.target,
          ...(parsedCmd.user ? { user: parsedCmd.user } : {}),
          ...(parsedCmd.port !== undefined ? { port: parsedCmd.port } : {}),
          ...(parsedCmd.identityFile
            ? { identityFiles: [expandTilde(parsedCmd.identityFile, homeDir)] }
            : {}),
          ...(parsedCmd.proxyJump ? { proxyJump: parsedCmd.proxyJump } : {}),
          ...(parsedCmd.configFile
            ? { configFile: expandTilde(parsedCmd.configFile, homeDir) }
            : {}),
          source: "iterm2",
          sourceDetail: filePath,
        });
      }
    } catch {
      // Ignore invalid dynamic profile JSON.
    }
  }

  return { found, targets };
}

/** Reads only non-secret connection metadata (name, host, port, user_name) from FinalShell conn files. */
async function scanFinalShell(
  platform: NodeJS.Platform,
  homeDir: string,
  env: NodeJS.ProcessEnv,
): Promise<{ found: boolean; targets: RawDiscoveredTarget[] }> {
  const connDir =
    platform === "darwin"
      ? join(homeDir, "Library", "FinalShell", "conn")
      : platform === "win32"
        ? join(env.APPDATA || join(homeDir, "AppData", "Roaming"), "finalshell", "conn")
        : join(homeDir, ".finalshell", "conn");

  let entries;
  try {
    entries = await readdir(connDir, { withFileTypes: true });
  } catch {
    return { found: false, targets: [] };
  }

  const targets: RawDiscoveredTarget[] = [];
  let found = false;

  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
    const filePath = join(connDir, entry.name);
    let raw: string;
    try {
      raw = await readFile(filePath, "utf8");
      found = true;
    } catch {
      continue;
    }

    try {
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
      const obj = parsed as Record<string, unknown>;
      const host = typeof obj.host === "string" ? obj.host.trim() : "";
      if (!host || !isValidSshToken(host)) continue;
      const userRaw = typeof obj.user_name === "string" ? obj.user_name.trim() : "";
      const user = userRaw && isValidSshToken(userRaw) ? userRaw : undefined;
      const portRaw =
        typeof obj.port === "number"
          ? obj.port
          : typeof obj.port === "string"
            ? Number(obj.port)
            : undefined;
      const port =
        portRaw !== undefined && Number.isInteger(portRaw) && portRaw >= 1 && portRaw <= 65535
          ? portRaw
          : undefined;
      const name = typeof obj.name === "string" && obj.name.trim() ? obj.name.trim() : undefined;
      const target = user ? `${user}@${host}` : host;

      targets.push({
        label: name || target,
        target,
        host,
        ...(user ? { user } : {}),
        ...(port !== undefined ? { port } : {}),
        source: "finalshell",
        sourceDetail: filePath,
      });
    } catch {
      // Ignore malformed JSON.
    }
  }

  return { found, targets };
}

async function walkFilesWithExt(dir: string, ext: string, maxDepth = 4): Promise<string[]> {
  if (maxDepth < 0) return [];
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const results: string[] = [];
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...(await walkFilesWithExt(full, ext, maxDepth - 1)));
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith(ext)) {
      results.push(full);
    }
  }
  return results;
}

function readIniFile(raw: string): Map<string, Map<string, string>> {
  const sections = new Map<string, Map<string, string>>();
  let current = new Map<string, string>();
  sections.set("", current);

  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith(";") || line.startsWith("#")) continue;
    if (line.startsWith("[") && line.endsWith("]")) {
      const name = line.slice(1, -1).trim().toLowerCase();
      current = new Map<string, string>();
      sections.set(name, current);
      continue;
    }
    const eq = line.indexOf("=");
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim().toLowerCase();
    const value = line.slice(eq + 1).trim();
    if (key) current.set(key, value);
  }
  return sections;
}

async function scanXshell(
  homeDir: string,
): Promise<{ found: boolean; targets: RawDiscoveredTarget[] }> {
  const netSarangDir = join(homeDir, "Documents", "NetSarang Computer");
  let versions;
  try {
    versions = await readdir(netSarangDir, { withFileTypes: true });
  } catch {
    return { found: false, targets: [] };
  }

  const targets: RawDiscoveredTarget[] = [];
  let found = false;

  for (const versionDir of versions) {
    if (!versionDir.isDirectory()) continue;
    const sessionsDir = join(netSarangDir, versionDir.name, "Xshell", "Sessions");
    const files = await walkFilesWithExt(sessionsDir, ".xsh");
    for (const filePath of files) {
      let raw: string;
      try {
        const bytes = await readFile(filePath);
        // Xshell `.xsh` files may be UTF-16LE with BOM or UTF-8.
        raw =
          bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe
            ? bytes.subarray(2).toString("utf16le")
            : bytes.toString("utf8");
        found = true;
      } catch {
        continue;
      }

      const sections = readIniFile(raw);
      const conn = sections.get("connection");
      if (!conn) continue;
      const protocol = (conn.get("protocol") ?? "SSH").toUpperCase();
      if (protocol !== "SSH") continue;

      const host = conn.get("host")?.trim();
      if (!host || !isValidSshToken(host)) continue;
      const portRaw = conn.get("port");
      const parsedPort = portRaw ? Number(portRaw) : undefined;
      const port =
        parsedPort !== undefined &&
        Number.isInteger(parsedPort) &&
        parsedPort >= 1 &&
        parsedPort <= 65535
          ? parsedPort
          : undefined;
      const auth = sections.get("connection:authentication");
      const userRaw = auth?.get("username")?.trim();
      const user = userRaw && isValidSshToken(userRaw) ? userRaw : undefined;
      const label = basename(filePath, ".xsh");
      const target = user ? `${user}@${host}` : host;

      targets.push({
        label: label || target,
        target,
        host,
        ...(user ? { user } : {}),
        ...(port !== undefined ? { port } : {}),
        source: "xshell",
        sourceDetail: filePath,
      });
    }
  }

  return { found, targets };
}

async function scanMobaXterm(
  homeDir: string,
  env: NodeJS.ProcessEnv,
): Promise<{ found: boolean; targets: RawDiscoveredTarget[] }> {
  const candidates = [
    join(homeDir, "Documents", "MobaXterm", "MobaXterm.ini"),
    join(env.APPDATA || join(homeDir, "AppData", "Roaming"), "MobaXterm", "MobaXterm.ini"),
  ];
  const targets: RawDiscoveredTarget[] = [];
  let found = false;

  for (const iniPath of candidates) {
    let raw: string;
    try {
      raw = await readFile(iniPath, "utf8");
      found = true;
    } catch {
      continue;
    }

    let inBookmarks = false;
    for (const rawLine of raw.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;
      if (line.startsWith("[") && line.endsWith("]")) {
        inBookmarks = line.slice(1, -1).toLowerCase().startsWith("bookmarks");
        continue;
      }
      if (!inBookmarks) continue;
      const eq = line.indexOf("=");
      if (eq === -1) continue;
      const label = line.slice(0, eq).trim();
      const value = line.slice(eq + 1).trim();
      // MobaXterm SSH bookmark format: `#109#0%<host>%<port>%<user>%...`
      const sshMatch = /^#109#0%([^%]*)%([^%]*)%([^%]*)/.exec(value);
      if (!sshMatch) continue;
      const host = sshMatch[1]?.trim();
      if (!host || !isValidSshToken(host)) continue;
      const portRaw = sshMatch[2]?.trim();
      const parsedPort = portRaw ? Number(portRaw) : undefined;
      const port =
        parsedPort !== undefined &&
        Number.isInteger(parsedPort) &&
        parsedPort >= 1 &&
        parsedPort <= 65535
          ? parsedPort
          : undefined;
      const userRaw = sshMatch[3]?.trim();
      const user = userRaw && isValidSshToken(userRaw) ? userRaw : undefined;
      const target = user ? `${user}@${host}` : host;

      targets.push({
        label: label || target,
        target,
        host,
        ...(user ? { user } : {}),
        ...(port !== undefined ? { port } : {}),
        source: "mobaxterm",
        sourceDetail: iniPath,
      });
    }
  }

  return { found, targets };
}

async function scanKnownHosts(
  homeDir: string,
): Promise<{ found: boolean; targets: RawDiscoveredTarget[] }> {
  const knownHostsPath = join(homeDir, ".ssh", "known_hosts");
  let raw: string;
  try {
    raw = await readFile(knownHostsPath, "utf8");
  } catch {
    return { found: false, targets: [] };
  }

  const seen = new Set<string>();
  const targets: RawDiscoveredTarget[] = [];

  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || line.startsWith("@") || line.startsWith("|")) continue;
    const firstSpace = line.search(/\s/);
    if (firstSpace === -1) continue;
    const hostList = line.slice(0, firstSpace);

    for (const token of hostList.split(",")) {
      const cleaned = token.trim();
      if (!cleaned || cleaned.includes("*") || cleaned.includes("?") || cleaned.startsWith("!"))
        continue;
      let host = cleaned;
      let port: number | undefined;
      const bracketed = /^\[([^\]]+)\]:(\d+)$/.exec(cleaned);
      if (bracketed) {
        host = bracketed[1]!;
        const parsedPort = Number(bracketed[2]!);
        if (Number.isInteger(parsedPort) && parsedPort >= 1 && parsedPort <= 65535) {
          port = parsedPort;
        }
      }
      if (!isValidSshToken(host)) continue;
      const key = `${host}:${port ?? 22}`;
      if (seen.has(key)) continue;
      seen.add(key);

      targets.push({
        label: port && port !== 22 ? `${host}:${port}` : host,
        target: host,
        host,
        ...(port !== undefined ? { port } : {}),
        source: "known-hosts",
        sourceDetail: knownHostsPath,
      });
    }
  }

  return { found: true, targets };
}

interface MergedTargetBuilder {
  id: string;
  label: string;
  target: string;
  alias?: string;
  host: string;
  user?: string;
  port?: number;
  identityFiles: string[];
  proxyJump?: string;
  configFile?: string;
  sources: SshSourceKind[];
  sourceDetail?: string;
  remotePaths: string[];
}

function canonicalEndpointKey(
  host: string,
  port: number | undefined,
  user: string | undefined,
): string {
  return `${(user ?? "").toLowerCase()}@${host.toLowerCase()}:${port ?? 22}`;
}

function determineAuthKind(
  target: MergedTargetBuilder,
  agentAvailable: boolean,
  agentKeyCount: number,
  localKeysCount: number,
): SshAuthKind {
  if (target.identityFiles.length > 0) return "identity-file";
  if (agentAvailable && agentKeyCount > 0) return "agent";
  if (target.sources.includes("ssh-config") || localKeysCount > 0) return "ssh-config";
  return "unknown";
}

function sourceRank(sources: readonly SshSourceKind[]): number {
  if (sources.includes("ssh-config")) return 0;
  if (sources.some((source) => source !== "known-hosts")) return 1;
  return 2;
}

/**
 * Scans the local machine for existing SSH configurations, keys, ssh-agent identities,
 * and mainstream developer tool SSH profiles (OpenSSH, VS Code, Cursor, Windsurf, Trae,
 * JetBrains, Tabby, WindTerm, iTerm2, FinalShell, Xshell, MobaXterm, known_hosts).
 *
 * Security boundary: never decrypts third-party password vaults or exposes private key material.
 */
export async function scanLocalSshEnvironments(
  options?: SshScannerOptions,
): Promise<SshDiscoverySnapshot> {
  const homeDir = options?.homeDir ?? homedir();
  const platform = options?.platform ?? process.platform;
  const env = options?.env ?? process.env;
  const sshBinary = options?.sshBinary ?? "ssh";
  const sshAddBinary = options?.sshAddBinary ?? "ssh-add";
  const baseAppDir = appSupportDir(platform, homeDir, env);

  const extraConfigPaths = [
    ...new Set(
      (options?.extraConfigPaths ?? [])
        .map((p) => p.trim())
        .filter((p) => p.length > 0 && !/[\0\r\n]/.test(p))
        .map((p) => expandTilde(p, homeDir)),
    ),
  ];

  const [
    sshAvailable,
    agentInfo,
    keys,
    defaultConfigHosts,
    extraConfigResults,
    vscode,
    cursor,
    windsurf,
    trae,
    jetbrains,
    tabby,
    windterm,
    iterm2,
    finalshell,
    xshell,
    mobaxterm,
    knownHosts,
  ] = await Promise.all([
    options?.checkSshBinary === false ? Promise.resolve(true) : detectSshBinary(sshBinary, env),
    options?.checkAgent === false
      ? Promise.resolve({ available: false, keys: [] as SshAgentKey[] })
      : scanSshAgent(sshAddBinary, env),
    scanLocalKeyFiles(homeDir),
    parseSshConfigFile(join(homeDir, ".ssh", "config"), { homeDir }),
    Promise.all(
      extraConfigPaths.map(async (configFile) => ({
        configFile,
        hosts: await parseSshConfigFile(configFile, { homeDir }),
      })),
    ),
    scanVsCodeFork("vscode", "Code", baseAppDir, homeDir),
    scanVsCodeFork("cursor", "Cursor", baseAppDir, homeDir),
    scanVsCodeFork("windsurf", "Windsurf", baseAppDir, homeDir),
    scanVsCodeFork("trae", "Trae", baseAppDir, homeDir),
    scanJetBrains(baseAppDir, homeDir),
    scanTabby(baseAppDir, homeDir),
    scanWindTerm(homeDir),
    scanITerm2(platform, baseAppDir, homeDir),
    scanFinalShell(platform, homeDir, env),
    scanXshell(homeDir),
    scanMobaXterm(homeDir, env),
    options?.includeKnownHosts === false
      ? Promise.resolve({ found: false, targets: [] as RawDiscoveredTarget[] })
      : scanKnownHosts(homeDir),
  ]);

  const scannedSources: SshSourceKind[] = [];
  const rawTargets: RawDiscoveredTarget[] = [];

  if (defaultConfigHosts.length > 0 || extraConfigResults.some((item) => item.hosts.length > 0)) {
    scannedSources.push("ssh-config");
    for (const host of defaultConfigHosts) {
      rawTargets.push({
        alias: host.alias,
        label: host.alias,
        target: host.alias,
        host: host.hostName ?? host.alias,
        ...(host.user ? { user: host.user } : {}),
        ...(host.port !== undefined ? { port: host.port } : {}),
        identityFiles: host.identityFiles,
        ...(host.proxyJump ? { proxyJump: host.proxyJump } : {}),
        source: "ssh-config",
        sourceDetail: host.sourceFile,
      });
    }
    for (const { configFile, hosts } of extraConfigResults) {
      for (const host of hosts) {
        rawTargets.push({
          alias: host.alias,
          label: host.alias,
          target: host.alias,
          host: host.hostName ?? host.alias,
          ...(host.user ? { user: host.user } : {}),
          ...(host.port !== undefined ? { port: host.port } : {}),
          identityFiles: host.identityFiles,
          ...(host.proxyJump ? { proxyJump: host.proxyJump } : {}),
          configFile,
          source: "ssh-config",
          sourceDetail: host.sourceFile,
        });
      }
    }
  }

  const namedScans: Array<{
    source: SshSourceKind;
    result: { found: boolean; targets: RawDiscoveredTarget[] };
  }> = [
    { source: "vscode", result: vscode },
    { source: "cursor", result: cursor },
    { source: "windsurf", result: windsurf },
    { source: "trae", result: trae },
    { source: "jetbrains", result: jetbrains },
    { source: "tabby", result: tabby },
    { source: "windterm", result: windterm },
    { source: "iterm2", result: iterm2 },
    { source: "finalshell", result: finalshell },
    { source: "xshell", result: xshell },
    { source: "mobaxterm", result: mobaxterm },
    { source: "known-hosts", result: knownHosts },
  ];

  for (const { source, result } of namedScans) {
    if (result.found) scannedSources.push(source);
    rawTargets.push(...result.targets);
  }

  // Merge targets by alias (if backed by ssh-config) or canonical host/user/port endpoint.
  const byAlias = new Map<string, MergedTargetBuilder>();
  const byEndpoint = new Map<string, MergedTargetBuilder>();
  const byHostPort = new Map<string, MergedTargetBuilder>();
  const merged: MergedTargetBuilder[] = [];

  for (const item of rawTargets) {
    const endpointKey = canonicalEndpointKey(item.host, item.port, item.user);
    const hostPortKey = `${item.host.toLowerCase()}:${item.port ?? 22}`;

    let existing: MergedTargetBuilder | undefined;
    if (item.alias) {
      existing = byAlias.get(item.alias);
    }
    if (!existing) {
      existing = byEndpoint.get(endpointKey);
    }
    // Suppress redundant `known-hosts` entry when a richer profile already targets the same host:port.
    if (!existing && item.source === "known-hosts") {
      const sameHostPort = byHostPort.get(hostPortKey);
      if (sameHostPort) {
        if (!sameHostPort.sources.includes("known-hosts")) {
          sameHostPort.sources.push("known-hosts");
        }
        continue;
      }
    }

    if (existing) {
      if (!existing.sources.includes(item.source)) {
        existing.sources.push(item.source);
      }
      if (!existing.user && item.user) existing.user = item.user;
      if (existing.port === undefined && item.port !== undefined) existing.port = item.port;
      if (!existing.proxyJump && item.proxyJump) existing.proxyJump = item.proxyJump;
      if (!existing.configFile && item.configFile) existing.configFile = item.configFile;
      for (const keyPath of item.identityFiles ?? []) {
        if (!existing.identityFiles.includes(keyPath)) {
          existing.identityFiles.push(keyPath);
        }
      }
      for (const remotePath of item.remotePaths ?? []) {
        if (!existing.remotePaths.includes(remotePath)) {
          existing.remotePaths.push(remotePath);
        }
      }
      continue;
    }

    const id = item.alias
      ? `alias:${item.alias}`
      : `host:${item.user ? `${item.user}@` : ""}${item.host}:${item.port ?? 22}`;

    const builder: MergedTargetBuilder = {
      id,
      label: item.label || item.alias || item.target,
      target: item.target,
      ...(item.alias ? { alias: item.alias } : {}),
      host: item.host,
      ...(item.user ? { user: item.user } : {}),
      ...(item.port !== undefined ? { port: item.port } : {}),
      identityFiles: [...(item.identityFiles ?? [])],
      ...(item.proxyJump ? { proxyJump: item.proxyJump } : {}),
      ...(item.configFile ? { configFile: item.configFile } : {}),
      sources: [item.source],
      ...(item.sourceDetail ? { sourceDetail: item.sourceDetail } : {}),
      remotePaths: [...(item.remotePaths ?? [])],
    };

    merged.push(builder);
    if (builder.alias) byAlias.set(builder.alias, builder);
    byEndpoint.set(endpointKey, builder);
    if (!byHostPort.has(hostPortKey)) byHostPort.set(hostPortKey, builder);
  }

  const targets: SshTarget[] = merged
    .map((entry) => ({
      id: entry.id,
      label: entry.label,
      target: entry.target,
      ...(entry.alias ? { alias: entry.alias } : {}),
      host: entry.host,
      ...(entry.user ? { user: entry.user } : {}),
      ...(entry.port !== undefined ? { port: entry.port } : {}),
      identityFiles: entry.identityFiles,
      ...(entry.proxyJump ? { proxyJump: entry.proxyJump } : {}),
      ...(entry.configFile ? { configFile: entry.configFile } : {}),
      sources: entry.sources,
      ...(entry.sourceDetail ? { sourceDetail: entry.sourceDetail } : {}),
      remotePaths: entry.remotePaths,
      authKind: determineAuthKind(entry, agentInfo.available, agentInfo.keys.length, keys.length),
    }))
    .sort((a, b) => {
      const rankDiff = sourceRank(a.sources) - sourceRank(b.sources);
      if (rankDiff !== 0) return rankDiff;
      const remoteDiff = (b.remotePaths.length > 0 ? 1 : 0) - (a.remotePaths.length > 0 ? 1 : 0);
      if (remoteDiff !== 0) return remoteDiff;
      return a.label.localeCompare(b.label);
    });

  return {
    targets,
    keys,
    agentKeys: agentInfo.keys,
    agentAvailable: agentInfo.available,
    sshAvailable,
    scannedAt: Date.now(),
    scannedSources,
  };
}
