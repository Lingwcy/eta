import type { SshBinding, SshTarget } from "./types.ts";

// Reject control chars, whitespace, and leading `-` to prevent OpenSSH option smuggling.
const CONTROL_CHAR_PATTERN = /[\0\r\n]/;
const WHITESPACE_PATTERN = /\s/;

export class SshValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SshValidationError";
  }
}

export function isValidSshToken(value: string): boolean {
  if (value.length === 0) return false;
  if (value.startsWith("-")) return false;
  if (CONTROL_CHAR_PATTERN.test(value) || WHITESPACE_PATTERN.test(value)) return false;
  return true;
}

export function validateSshToken(value: string, label: string): string {
  const trimmed = value.trim();
  if (!isValidSshToken(trimmed)) {
    throw new SshValidationError(
      `Invalid SSH ${label}: must be non-empty, contain no whitespace or control characters, and not start with '-'.`,
    );
  }
  return trimmed;
}

export function validateSshPath(value: string, label: string): string {
  if (value.length === 0 || CONTROL_CHAR_PATTERN.test(value)) {
    throw new SshValidationError(
      `Invalid SSH ${label}: must be non-empty and contain no control characters.`,
    );
  }
  return value;
}

export function validateSshPort(port: number): number {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new SshValidationError("Invalid SSH port: must be an integer between 1 and 65535.");
  }
  return port;
}

export function validateSshBinding(binding: SshBinding): SshBinding {
  const target = validateSshToken(binding.target, "target");
  const host = binding.host !== undefined ? validateSshToken(binding.host, "host") : undefined;
  const user = binding.user !== undefined ? validateSshToken(binding.user, "user") : undefined;
  const port = binding.port !== undefined ? validateSshPort(binding.port) : undefined;
  const identityFile =
    binding.identityFile !== undefined
      ? validateSshPath(binding.identityFile, "identityFile")
      : undefined;
  const configFile =
    binding.configFile !== undefined
      ? validateSshPath(binding.configFile, "configFile")
      : undefined;
  const remoteCwd =
    binding.remoteCwd !== undefined && binding.remoteCwd.trim().length > 0
      ? validateSshPath(binding.remoteCwd.trim(), "remoteCwd")
      : undefined;

  let proxyJump: string | undefined;
  if (binding.proxyJump !== undefined) {
    const trimmed = binding.proxyJump.trim();
    if (trimmed.length > 0) {
      const hops = trimmed.split(",").map((hop) => validateSshToken(hop, "proxyJump"));
      proxyJump = hops.join(",");
    }
  }

  return {
    target,
    ...(binding.label ? { label: binding.label.trim() } : {}),
    ...(host ? { host } : {}),
    ...(user ? { user } : {}),
    ...(port !== undefined ? { port } : {}),
    ...(identityFile ? { identityFile } : {}),
    ...(proxyJump ? { proxyJump } : {}),
    ...(configFile ? { configFile } : {}),
    ...(remoteCwd ? { remoteCwd } : {}),
    ...(binding.source ? { source: binding.source } : {}),
  };
}

function tokenizePastedCommand(raw: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let quote: "'" | '"' | undefined;
  let escaping = false;

  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!;
    if (escaping) {
      current += ch;
      escaping = false;
      continue;
    }
    if (ch === "\\" && quote !== "'") {
      escaping = true;
      continue;
    }
    if (quote) {
      if (ch === quote) {
        quote = undefined;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current);
        current = "";
      }
      continue;
    }
    current += ch;
  }

  if (escaping) current += "\\";
  if (current.length > 0) tokens.push(current);
  return tokens;
}

function parseDestinationToken(raw: string): {
  user?: string;
  host: string;
  port?: number;
  remoteCwd?: string;
} | null {
  const trimmed = raw.trim();
  if (!trimmed || CONTROL_CHAR_PATTERN.test(trimmed)) return null;

  if (/^ssh:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      if (!parsed.hostname || parsed.hostname.startsWith("-")) return null;
      const host = parsed.hostname.replace(/^\[|\]$/g, "");
      const user = parsed.username ? decodeURIComponent(parsed.username) : undefined;
      const port = parsed.port ? Number(parsed.port) : undefined;
      if (port !== undefined && (!Number.isInteger(port) || port < 1 || port > 65535)) return null;
      const pathname =
        parsed.pathname && parsed.pathname !== "/"
          ? decodeURIComponent(parsed.pathname)
          : undefined;
      if (user && !isValidSshToken(user)) return null;
      if (!isValidSshToken(host)) return null;
      return {
        ...(user ? { user } : {}),
        host,
        ...(port !== undefined ? { port } : {}),
        ...(pathname ? { remoteCwd: pathname } : {}),
      };
    } catch {
      return null;
    }
  }

  let rest = trimmed;
  let user: string | undefined;
  const atIndex = rest.lastIndexOf("@");
  if (atIndex !== -1) {
    user = rest.slice(0, atIndex);
    rest = rest.slice(atIndex + 1);
    if (!isValidSshToken(user)) return null;
  }

  let host: string;
  let port: number | undefined;
  if (rest.startsWith("[")) {
    const closing = rest.indexOf("]");
    if (closing === -1) return null;
    host = rest.slice(1, closing);
    const tail = rest.slice(closing + 1);
    if (tail.startsWith(":")) {
      const parsedPort = Number(tail.slice(1));
      if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) return null;
      port = parsedPort;
    } else if (tail.length > 0) {
      return null;
    }
  } else {
    const firstColon = rest.indexOf(":");
    const lastColon = rest.lastIndexOf(":");
    if (firstColon !== -1 && firstColon === lastColon) {
      host = rest.slice(0, lastColon);
      const parsedPort = Number(rest.slice(lastColon + 1));
      if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) return null;
      port = parsedPort;
    } else {
      host = rest;
    }
  }

  if (!isValidSshToken(host)) return null;
  return {
    ...(user ? { user } : {}),
    host,
    ...(port !== undefined ? { port } : {}),
  };
}

/**
 * Parses manual user input into a validated `SshBinding` (pure browser-safe helper).
 * Accepts `alias`, `user@host`, `user@host:2222`, `ssh://user@host:2222/path`,
 * or a pasted safe `ssh [-p port] [-i key] [-J jump] [-l user] [-F config] target` command.
 * Rejects unknown flags (such as `-o ProxyCommand=...`) to prevent option injection.
 */
export function parseSshTargetInput(raw: string): SshBinding | null {
  const trimmed = raw.trim();
  if (!trimmed || CONTROL_CHAR_PATTERN.test(trimmed)) return null;

  const tokens = tokenizePastedCommand(trimmed);
  if (tokens.length === 0) return null;

  let index = 0;
  if (tokens[0] === "ssh" || tokens[0]?.endsWith("/ssh") || tokens[0]?.endsWith("\\ssh.exe")) {
    index = 1;
  }

  let port: number | undefined;
  let user: string | undefined;
  let identityFile: string | undefined;
  let proxyJump: string | undefined;
  let configFile: string | undefined;
  let destinationToken: string | undefined;

  while (index < tokens.length) {
    const token = tokens[index]!;
    if (token === "--") {
      destinationToken = tokens[index + 1];
      if (!destinationToken || index + 2 < tokens.length) return null;
      break;
    }
    if (token.startsWith("-")) {
      if (token === "-A" || token === "-T" || token === "-4" || token === "-6" || token === "-C") {
        index += 1;
        continue;
      }
      const next = tokens[index + 1];
      if (!next) return null;
      if (token === "-p") {
        const parsedPort = Number(next);
        if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) return null;
        port = parsedPort;
        index += 2;
        continue;
      }
      if (token === "-l") {
        if (!isValidSshToken(next)) return null;
        user = next;
        index += 2;
        continue;
      }
      if (token === "-i") {
        if (CONTROL_CHAR_PATTERN.test(next)) return null;
        identityFile = next;
        index += 2;
        continue;
      }
      if (token === "-J") {
        const hops = next.split(",");
        if (hops.some((hop) => !isValidSshToken(hop))) return null;
        proxyJump = next;
        index += 2;
        continue;
      }
      if (token === "-F") {
        if (CONTROL_CHAR_PATTERN.test(next)) return null;
        configFile = next;
        index += 2;
        continue;
      }
      return null;
    }

    if (destinationToken !== undefined) return null;
    destinationToken = token;
    index += 1;
  }

  if (!destinationToken) return null;
  const parsed = parseDestinationToken(destinationToken);
  if (!parsed) return null;

  const effectiveUser = parsed.user ?? user;
  const effectivePort = parsed.port ?? port;
  const target = effectiveUser ? `${effectiveUser}@${parsed.host}` : parsed.host;
  const label = effectivePort && effectivePort !== 22 ? `${target}:${effectivePort}` : target;

  try {
    return validateSshBinding({
      target,
      label,
      host: parsed.host,
      ...(effectiveUser ? { user: effectiveUser } : {}),
      ...(effectivePort !== undefined ? { port: effectivePort } : {}),
      ...(identityFile ? { identityFile } : {}),
      ...(proxyJump ? { proxyJump } : {}),
      ...(configFile ? { configFile } : {}),
      ...(parsed.remoteCwd ? { remoteCwd: parsed.remoteCwd } : {}),
      source: "manual",
    });
  } catch {
    return null;
  }
}

export function bindingFromSshTarget(target: SshTarget, remoteCwd?: string): SshBinding {
  const effectiveRemoteCwd = remoteCwd?.trim() || target.remotePaths[0];
  return validateSshBinding({
    target: target.target,
    label: target.label,
    host: target.host,
    ...(target.user ? { user: target.user } : {}),
    ...(target.port !== undefined ? { port: target.port } : {}),
    ...(target.identityFiles[0] ? { identityFile: target.identityFiles[0] } : {}),
    ...(target.proxyJump ? { proxyJump: target.proxyJump } : {}),
    ...(target.configFile ? { configFile: target.configFile } : {}),
    ...(effectiveRemoteCwd ? { remoteCwd: effectiveRemoteCwd } : {}),
    ...(target.sources[0] ? { source: target.sources[0] } : {}),
  });
}
