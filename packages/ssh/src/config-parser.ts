import { readdir, readFile, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { isValidSshToken } from "./ssh-args.ts";

export interface ParsedSshConfigHost {
  readonly alias: string;
  readonly hostName?: string;
  readonly user?: string;
  readonly port?: number;
  readonly identityFiles: readonly string[];
  readonly proxyJump?: string;
  readonly controlMaster?: string;
  readonly forwardAgent?: boolean;
  readonly sourceFile: string;
}

export interface ParseSshConfigOptions {
  readonly homeDir?: string;
  readonly maxDepth?: number;
}

interface HostRule {
  readonly patterns: readonly string[];
  readonly conditions: readonly (readonly string[])[];
  readonly directives: DirectiveBag;
  readonly sourceFile: string;
}

interface DirectiveBag {
  hostName?: string;
  user?: string;
  port?: number;
  proxyJump?: string;
  controlMaster?: string;
  forwardAgent?: boolean;
  identityFiles: string[];
}

function emptyBag(): DirectiveBag {
  return { identityFiles: [] };
}

export function expandTilde(filePath: string, homeDir: string): string {
  if (filePath === "~") return homeDir;
  if (filePath.startsWith("~/") || filePath.startsWith("~\\")) {
    return join(homeDir, filePath.slice(2));
  }
  return filePath;
}

/**
 * Strips unquoted `#` comments and splits a single OpenSSH config line into
 * keyword + values, supporting both `Key Value` and `Key=Value` forms and quotes.
 */
function parseConfigLine(rawLine: string): { keyword: string; args: string[] } | null {
  const trimmed = rawLine.trim();
  if (trimmed.length === 0 || trimmed.startsWith("#")) return null;

  const tokens: string[] = [];
  let current = "";
  let inQuotes = false;
  let consumedEquals = false;

  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i]!;
    if (ch === '"') {
      inQuotes = !inQuotes;
      continue;
    }
    if (!inQuotes && ch === "#") {
      break;
    }
    if (!inQuotes && (ch === " " || ch === "\t")) {
      if (current.length > 0) {
        tokens.push(current);
        current = "";
      }
      continue;
    }
    if (!inQuotes && ch === "=" && !consumedEquals) {
      if (tokens.length === 0 && current.length > 0) {
        tokens.push(current);
        current = "";
        consumedEquals = true;
        continue;
      }
      if (tokens.length === 1 && current.length === 0) {
        consumedEquals = true;
        continue;
      }
    }
    current += ch;
  }

  if (current.length > 0) {
    tokens.push(current);
  }
  if (tokens.length < 2) return null;

  const [keyword, ...args] = tokens;
  if (!keyword) return null;
  return { keyword: keyword.toLowerCase(), args };
}

function isConcretePattern(pattern: string): boolean {
  if (pattern.length === 0) return false;
  if (pattern.startsWith("!")) return false;
  if (pattern.includes("*") || pattern.includes("?")) return false;
  return isValidSshToken(pattern);
}

function matchesGlob(pattern: string, text: string): boolean {
  let pi = 0;
  let ti = 0;
  let starIdx = -1;
  let matchIdx = 0;
  while (ti < text.length) {
    if (pi < pattern.length && (pattern[pi] === "?" || pattern[pi] === text[ti])) {
      pi += 1;
      ti += 1;
    } else if (pi < pattern.length && pattern[pi] === "*") {
      starIdx = pi;
      matchIdx = ti;
      pi += 1;
    } else if (starIdx !== -1) {
      pi = starIdx + 1;
      matchIdx += 1;
      ti = matchIdx;
    } else {
      return false;
    }
  }
  while (pi < pattern.length && pattern[pi] === "*") {
    pi += 1;
  }
  return pi === pattern.length;
}

function matchesHostPatterns(alias: string, patterns: readonly string[]): boolean {
  let matched = false;
  for (const pattern of patterns) {
    if (pattern.startsWith("!")) {
      if (matchesGlob(pattern.slice(1), alias)) {
        return false;
      }
      continue;
    }
    if (matchesGlob(pattern, alias)) {
      matched = true;
    }
  }
  return matched;
}

function matchesRule(alias: string, rule: HostRule): boolean {
  return (
    rule.conditions.every((patterns) => matchesHostPatterns(alias, patterns)) &&
    matchesHostPatterns(alias, rule.patterns)
  );
}

function applyDirective(
  bag: DirectiveBag,
  keyword: string,
  args: readonly string[],
  homeDir: string,
): void {
  const value = args.join(" ").trim();
  if (value.length === 0) return;

  switch (keyword) {
    case "hostname":
      if (bag.hostName === undefined) bag.hostName = value;
      break;
    case "user":
      if (bag.user === undefined) bag.user = value;
      break;
    case "port": {
      if (bag.port === undefined) {
        const parsed = Number(value);
        if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 65535) {
          bag.port = parsed;
        }
      }
      break;
    }
    case "identityfile": {
      const expanded = expandTilde(value, homeDir);
      if (!bag.identityFiles.includes(expanded)) {
        bag.identityFiles.push(expanded);
      }
      break;
    }
    case "proxyjump":
      if (bag.proxyJump === undefined) {
        // Record `none` as empty string so later wildcard stanzas cannot override it.
        bag.proxyJump = value.toLowerCase() === "none" ? "" : value;
      }
      break;
    case "controlmaster":
      if (bag.controlMaster === undefined) bag.controlMaster = value;
      break;
    case "forwardagent":
      if (bag.forwardAgent === undefined) {
        bag.forwardAgent = value.toLowerCase() === "yes";
      }
      break;
  }
}

async function expandIncludePattern(
  pattern: string,
  baseDir: string,
  homeDir: string,
): Promise<string[]> {
  const expanded = expandTilde(pattern, homeDir);
  const fullPattern = isAbsolute(expanded) ? expanded : resolve(baseDir, expanded);
  if (!fullPattern.includes("*") && !fullPattern.includes("?")) {
    return [fullPattern];
  }

  // Support simple single-level globs (e.g. `config.d/*`, `conf.d/*.conf`).
  const parent = dirname(fullPattern);
  const filePattern = fullPattern.slice(
    parent.length + (parent.endsWith("/") || parent.endsWith("\\") ? 0 : 1),
  );
  try {
    const entries = await readdir(parent, { withFileTypes: true });
    return entries
      .filter(
        (entry) =>
          (entry.isFile() || entry.isSymbolicLink()) && matchesGlob(filePattern, entry.name),
      )
      .map((entry) => join(parent, entry.name))
      .sort((a, b) => a.localeCompare(b));
  } catch {
    return [];
  }
}

async function canonicalFileKey(filePath: string): Promise<string> {
  try {
    return await realpath(filePath);
  } catch {
    return resolve(filePath);
  }
}

/**
 * Parses an OpenSSH config file (and its `Include`d files) with first-match-wins semantics.
 * Uses `Map` storage so host aliases such as `constructor` or `__proto__` are treated safely as own keys.
 */
export async function parseSshConfigFile(
  configPath: string,
  options?: ParseSshConfigOptions,
): Promise<ParsedSshConfigHost[]> {
  const homeDir = options?.homeDir ?? homedir();
  const maxDepth = options?.maxDepth ?? 16;
  const maxIncludedFiles = 256;
  const rules: HostRule[] = [];
  const concreteOrder: string[] = [];
  const concreteSource = new Map<string, string>();
  const activeStack = new Set<string>();
  let parsedFiles = 0;

  const parseFile = async (
    filePath: string,
    depth: number,
    enclosingConditions: readonly (readonly string[])[],
  ): Promise<void> => {
    if (depth > maxDepth || parsedFiles >= maxIncludedFiles) return;
    const key = await canonicalFileKey(filePath);
    if (activeStack.has(key)) return;
    activeStack.add(key);
    parsedFiles += 1;
    try {
      let content: string;
      try {
        content = await readFile(filePath, "utf8");
      } catch {
        return;
      }

      const baseDir =
        filePath === "/etc/ssh" || filePath.startsWith("/etc/ssh/")
          ? "/etc/ssh"
          : join(homeDir, ".ssh");
      let currentRule: HostRule | null = {
        patterns: ["*"],
        conditions: enclosingConditions,
        directives: emptyBag(),
        sourceFile: filePath,
      };
      let inExplicitHost = false;
      rules.push(currentRule);
      let inMatchBlock = false;

      for (const rawLine of content.split(/\r?\n/)) {
        const parsed = parseConfigLine(rawLine);
        if (!parsed) continue;

        const { keyword, args } = parsed;
        if (keyword === "host") {
          inMatchBlock = false;
          inExplicitHost = true;
          currentRule = {
            patterns: args,
            conditions: enclosingConditions,
            directives: emptyBag(),
            sourceFile: filePath,
          };
          rules.push(currentRule);
          for (const pattern of args) {
            if (
              isConcretePattern(pattern) &&
              matchesHostPatterns(pattern, args) &&
              enclosingConditions.every((cond) => matchesHostPatterns(pattern, cond)) &&
              !concreteSource.has(pattern)
            ) {
              concreteOrder.push(pattern);
              concreteSource.set(pattern, filePath);
            }
          }
          continue;
        }

        if (keyword === "match") {
          // Stop applying subsequent directives to the preceding `Host` stanza.
          inMatchBlock = true;
          inExplicitHost = false;
          currentRule = null;
          continue;
        }

        if (keyword === "include") {
          // Conditional Include inside Match is skipped; unconditional or Host-scoped Includes are expanded in order.
          if (inMatchBlock) continue;
          const nextConditions =
            inExplicitHost && currentRule
              ? [...enclosingConditions, currentRule.patterns]
              : enclosingConditions;
          for (const includeArg of args) {
            const targets = await expandIncludePattern(includeArg, baseDir, homeDir);
            for (const target of targets) {
              await parseFile(target, depth + 1, nextConditions);
            }
          }
          // Start a continuation rule so directives written after Include do not outrank included rules.
          if (currentRule) {
            currentRule = {
              patterns: currentRule.patterns,
              conditions: currentRule.conditions,
              directives: emptyBag(),
              sourceFile: filePath,
            };
            rules.push(currentRule);
          }
          continue;
        }

        if (!inMatchBlock && currentRule) {
          applyDirective(currentRule.directives, keyword, args, homeDir);
        }
      }
    } finally {
      activeStack.delete(key);
    }
  };

  await parseFile(configPath, 0, []);

  const hosts: ParsedSshConfigHost[] = [];
  for (const alias of concreteOrder) {
    const resolvedBag = emptyBag();
    for (const rule of rules) {
      if (!matchesRule(alias, rule)) continue;
      if (resolvedBag.hostName === undefined && rule.directives.hostName !== undefined) {
        resolvedBag.hostName = rule.directives.hostName;
      }
      if (resolvedBag.user === undefined && rule.directives.user !== undefined) {
        resolvedBag.user = rule.directives.user;
      }
      if (resolvedBag.port === undefined && rule.directives.port !== undefined) {
        resolvedBag.port = rule.directives.port;
      }
      if (resolvedBag.proxyJump === undefined && rule.directives.proxyJump !== undefined) {
        resolvedBag.proxyJump = rule.directives.proxyJump;
      }
      if (resolvedBag.controlMaster === undefined && rule.directives.controlMaster !== undefined) {
        resolvedBag.controlMaster = rule.directives.controlMaster;
      }
      if (resolvedBag.forwardAgent === undefined && rule.directives.forwardAgent !== undefined) {
        resolvedBag.forwardAgent = rule.directives.forwardAgent;
      }
      for (const identityFile of rule.directives.identityFiles) {
        if (!resolvedBag.identityFiles.includes(identityFile)) {
          resolvedBag.identityFiles.push(identityFile);
        }
      }
    }

    hosts.push({
      alias,
      ...(resolvedBag.hostName ? { hostName: resolvedBag.hostName } : {}),
      ...(resolvedBag.user ? { user: resolvedBag.user } : {}),
      ...(resolvedBag.port !== undefined ? { port: resolvedBag.port } : {}),
      identityFiles: resolvedBag.identityFiles,
      ...(resolvedBag.proxyJump ? { proxyJump: resolvedBag.proxyJump } : {}),
      ...(resolvedBag.controlMaster ? { controlMaster: resolvedBag.controlMaster } : {}),
      ...(resolvedBag.forwardAgent !== undefined ? { forwardAgent: resolvedBag.forwardAgent } : {}),
      sourceFile: concreteSource.get(alias) ?? configPath,
    });
  }

  return hosts;
}

/** Pure string parser variant for tests and in-memory snippets (does not follow Include files). */
export function parseSshConfigContent(
  content: string,
  options?: { homeDir?: string; sourceFile?: string },
): ParsedSshConfigHost[] {
  const homeDir = options?.homeDir ?? homedir();
  const sourceFile = options?.sourceFile ?? "~/.ssh/config";
  const rules: HostRule[] = [];
  const concreteOrder: string[] = [];

  let currentRule: HostRule | null = {
    patterns: ["*"],
    conditions: [],
    directives: emptyBag(),
    sourceFile,
  };
  rules.push(currentRule);
  let inMatchBlock = false;
  const seenAliases = new Set<string>();

  for (const rawLine of content.split(/\r?\n/)) {
    const parsed = parseConfigLine(rawLine);
    if (!parsed) continue;
    const { keyword, args } = parsed;
    if (keyword === "host") {
      inMatchBlock = false;
      currentRule = { patterns: args, conditions: [], directives: emptyBag(), sourceFile };
      rules.push(currentRule);
      for (const pattern of args) {
        if (
          isConcretePattern(pattern) &&
          matchesHostPatterns(pattern, args) &&
          !seenAliases.has(pattern)
        ) {
          seenAliases.add(pattern);
          concreteOrder.push(pattern);
        }
      }
      continue;
    }
    if (keyword === "match") {
      inMatchBlock = true;
      currentRule = null;
      continue;
    }
    if (!inMatchBlock && currentRule) {
      applyDirective(currentRule.directives, keyword, args, homeDir);
    }
  }

  return concreteOrder.map((alias) => {
    const resolvedBag = emptyBag();
    for (const rule of rules) {
      if (!matchesHostPatterns(alias, rule.patterns)) continue;
      if (resolvedBag.hostName === undefined && rule.directives.hostName !== undefined) {
        resolvedBag.hostName = rule.directives.hostName;
      }
      if (resolvedBag.user === undefined && rule.directives.user !== undefined) {
        resolvedBag.user = rule.directives.user;
      }
      if (resolvedBag.port === undefined && rule.directives.port !== undefined) {
        resolvedBag.port = rule.directives.port;
      }
      if (resolvedBag.proxyJump === undefined && rule.directives.proxyJump !== undefined) {
        resolvedBag.proxyJump = rule.directives.proxyJump;
      }
      if (resolvedBag.controlMaster === undefined && rule.directives.controlMaster !== undefined) {
        resolvedBag.controlMaster = rule.directives.controlMaster;
      }
      if (resolvedBag.forwardAgent === undefined && rule.directives.forwardAgent !== undefined) {
        resolvedBag.forwardAgent = rule.directives.forwardAgent;
      }
      for (const identityFile of rule.directives.identityFiles) {
        if (!resolvedBag.identityFiles.includes(identityFile)) {
          resolvedBag.identityFiles.push(identityFile);
        }
      }
    }

    return {
      alias,
      ...(resolvedBag.hostName ? { hostName: resolvedBag.hostName } : {}),
      ...(resolvedBag.user ? { user: resolvedBag.user } : {}),
      ...(resolvedBag.port !== undefined ? { port: resolvedBag.port } : {}),
      identityFiles: resolvedBag.identityFiles,
      ...(resolvedBag.proxyJump ? { proxyJump: resolvedBag.proxyJump } : {}),
      ...(resolvedBag.controlMaster ? { controlMaster: resolvedBag.controlMaster } : {}),
      ...(resolvedBag.forwardAgent !== undefined ? { forwardAgent: resolvedBag.forwardAgent } : {}),
      sourceFile,
    };
  });
}
