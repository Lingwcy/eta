import { realpathSync } from "node:fs";
import { readdir, realpath, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { runGit } from "@eta/core/platform/git";
import type {
  WorkspaceFileSearchItem,
  WorkspaceFileSearchResult,
} from "../../shared/composer-context.ts";

const CACHE_TTL_MS = 15_000;
const CACHE_MAX_ENTRIES = 8;
const GIT_INDEX_TIMEOUT_MS = 5_000;
const FALLBACK_WALK_TIMEOUT_MS = 3_000;
const FALLBACK_MAX_DEPTH = 10;
const MAX_INDEX_ENTRIES = 25_000;
const DEFAULT_SEARCH_LIMIT = 50;
const MAX_SEARCH_LIMIT = 100;

const FALLBACK_EXCLUDED_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  ".eta-worktrees",
  "target",
  ".venv",
  "__pycache__",
  ".next",
  ".turbo",
]);

export interface IndexedWorkspaceItem {
  readonly path: string;
  readonly lowerPath: string;
  readonly name: string;
  readonly lowerName: string;
  readonly kind: "file" | "dir";
  readonly depth: number;
}

export interface WorkspaceIndex {
  readonly files: readonly IndexedWorkspaceItem[];
  readonly dirs: readonly IndexedWorkspaceItem[];
  readonly truncated: boolean;
}

interface CacheEntry {
  readonly index: WorkspaceIndex;
  readonly expiresAt: number;
}

interface InFlightEntry {
  readonly token: symbol;
  readonly promise: Promise<WorkspaceIndex>;
}

const indexCache = new Map<string, CacheEntry>();
const inFlightLoads = new Map<string, InFlightEntry>();
const resolvedPathAliases = new Map<string, string>();
const MAX_ALIAS_ENTRIES = CACHE_MAX_ENTRIES * 4;

function pruneAliasesForKey(cacheKey: string): void {
  for (const [alias, target] of resolvedPathAliases) {
    if (target === cacheKey) resolvedPathAliases.delete(alias);
  }
}

function recordPathAlias(resolvedPath: string, cacheKey: string): void {
  if (resolvedPath === cacheKey) return;
  resolvedPathAliases.delete(resolvedPath);
  while (resolvedPathAliases.size >= MAX_ALIAS_ENTRIES) {
    const oldest = resolvedPathAliases.keys().next().value;
    if (oldest === undefined) break;
    resolvedPathAliases.delete(oldest);
  }
  resolvedPathAliases.set(resolvedPath, cacheKey);
}

function clampLimit(limit?: number): number {
  if (typeof limit !== "number" || !Number.isFinite(limit)) return DEFAULT_SEARCH_LIMIT;
  const truncated = Math.trunc(limit);
  if (truncated < 1) return 1;
  if (truncated > MAX_SEARCH_LIMIT) return MAX_SEARCH_LIMIT;
  return truncated;
}

function posixBasename(posixPath: string): string {
  const slash = posixPath.lastIndexOf("/");
  return slash < 0 ? posixPath : posixPath.slice(slash + 1);
}

function pathDepth(posixPath: string): number {
  let depth = 0;
  for (let i = 0; i < posixPath.length; i++) {
    if (posixPath.charCodeAt(i) === 47) depth++;
  }
  return depth;
}

function makeIndexedItem(posixPath: string, kind: "file" | "dir"): IndexedWorkspaceItem {
  const name = posixBasename(posixPath);
  return {
    path: posixPath,
    lowerPath: posixPath.toLowerCase(),
    name,
    lowerName: name.toLowerCase(),
    kind,
    depth: pathDepth(posixPath),
  };
}

function normalizeRelativePosixPath(raw: string): string | undefined {
  const normalized = raw
    .replaceAll("\\", "/")
    .replace(/^\.\//, "")
    .replace(/^\/+|\/+$/g, "");
  if (!normalized || normalized === ".") return undefined;
  return normalized;
}

function buildIndexFromPaths(
  filePaths: Iterable<string>,
  extraDirPaths: Iterable<string>,
  truncated: boolean,
): WorkspaceIndex {
  const fileSet = new Set<string>();
  const dirSet = new Set<string>();

  for (const rawFile of filePaths) {
    const normalized = normalizeRelativePosixPath(rawFile);
    if (!normalized) continue;
    fileSet.add(normalized);
    let slash = normalized.lastIndexOf("/");
    while (slash > 0) {
      const parent = normalized.slice(0, slash);
      if (dirSet.has(parent)) break;
      dirSet.add(parent);
      slash = parent.lastIndexOf("/");
    }
  }

  for (const rawDir of extraDirPaths) {
    const normalized = normalizeRelativePosixPath(rawDir);
    if (!normalized) continue;
    dirSet.add(normalized);
    let slash = normalized.lastIndexOf("/");
    while (slash > 0) {
      const parent = normalized.slice(0, slash);
      if (dirSet.has(parent)) break;
      dirSet.add(parent);
      slash = parent.lastIndexOf("/");
    }
  }

  const files: IndexedWorkspaceItem[] = [];
  for (const filePath of fileSet) files.push(makeIndexedItem(filePath, "file"));
  const dirs: IndexedWorkspaceItem[] = [];
  for (const dirPath of dirSet) dirs.push(makeIndexedItem(dirPath, "dir"));

  return { files, dirs, truncated };
}

async function indexWithGit(cwd: string): Promise<WorkspaceIndex | undefined> {
  try {
    const result = await runGit(
      cwd,
      ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
      {
        timeoutMs: GIT_INDEX_TIMEOUT_MS,
      },
    );
    if (result.exitCode !== 0) return undefined;
    const rawEntries = result.stdout ? result.stdout.split("\0") : [];
    const filePaths: string[] = [];
    let truncated = false;
    for (const entry of rawEntries) {
      if (!entry) continue;
      if (filePaths.length >= MAX_INDEX_ENTRIES) {
        truncated = true;
        break;
      }
      filePaths.push(entry);
    }
    return buildIndexFromPaths(filePaths, [], truncated);
  } catch {
    return undefined;
  }
}

async function indexWithFallbackWalker(cwd: string): Promise<WorkspaceIndex> {
  const filePaths: string[] = [];
  const dirPaths: string[] = [];
  let entryCount = 0;
  let stopWalk = false;
  let depthTruncated = false;
  const deadline = Date.now() + FALLBACK_WALK_TIMEOUT_MS;

  const walk = async (dirPath: string, relativePrefix: string, depth: number): Promise<void> => {
    if (stopWalk) return;
    if (Date.now() > deadline) {
      stopWalk = true;
      return;
    }

    let entries;
    try {
      entries = await readdir(dirPath, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (stopWalk) return;
      if (Date.now() > deadline) {
        stopWalk = true;
        return;
      }
      const name = entry.name;
      if (entry.isSymbolicLink()) continue;

      const relPath = relativePrefix ? `${relativePrefix}/${name}` : name;
      if (entry.isDirectory()) {
        if (FALLBACK_EXCLUDED_DIRS.has(name)) continue;
        if (entryCount >= MAX_INDEX_ENTRIES) {
          stopWalk = true;
          return;
        }
        entryCount++;
        dirPaths.push(relPath);
        if (depth >= FALLBACK_MAX_DEPTH) {
          depthTruncated = true;
          continue;
        }
        await walk(join(dirPath, name), relPath, depth + 1);
      } else if (entry.isFile()) {
        if (entryCount >= MAX_INDEX_ENTRIES) {
          stopWalk = true;
          return;
        }
        entryCount++;
        filePaths.push(relPath);
      }
    }
  };

  await walk(cwd, "", 0);
  return buildIndexFromPaths(filePaths, dirPaths, stopWalk || depthTruncated);
}

async function buildWorkspaceIndex(cwd: string): Promise<WorkspaceIndex> {
  const gitIndex = await indexWithGit(cwd);
  if (gitIndex) return gitIndex;
  return indexWithFallbackWalker(cwd);
}

function touchLruCache(key: string, entry: CacheEntry) {
  indexCache.delete(key);
  while (indexCache.size >= CACHE_MAX_ENTRIES) {
    const oldest = indexCache.keys().next().value;
    if (oldest === undefined) break;
    indexCache.delete(oldest);
    if (!inFlightLoads.has(oldest)) pruneAliasesForKey(oldest);
  }
  indexCache.set(key, entry);
}

function getValidCachedIndex(key: string, now: number): WorkspaceIndex | undefined {
  const cached = indexCache.get(key);
  if (!cached) return undefined;
  if (cached.expiresAt <= now) {
    indexCache.delete(key);
    if (!inFlightLoads.has(key)) pruneAliasesForKey(key);
    return undefined;
  }
  // Refresh LRU recency.
  indexCache.delete(key);
  indexCache.set(key, cached);
  return cached.index;
}

/** Clears cached workspace file indexes (all entries or a single directory). */
export function clearWorkspaceFileSearchCache(cwd?: string): void {
  if (cwd === undefined) {
    indexCache.clear();
    inFlightLoads.clear();
    resolvedPathAliases.clear();
    return;
  }
  const resolved = resolve(cwd);
  const keys = new Set<string>([cwd, resolved]);
  const mappedRaw = resolvedPathAliases.get(cwd);
  if (mappedRaw) keys.add(mappedRaw);
  const mappedResolved = resolvedPathAliases.get(resolved);
  if (mappedResolved) keys.add(mappedResolved);
  try {
    keys.add(realpathSync(resolved));
  } catch {
    // Directory or symlink may already have been deleted; tracked aliases still cover it.
  }
  for (const key of keys) {
    indexCache.delete(key);
    inFlightLoads.delete(key);
    pruneAliasesForKey(key);
  }
  resolvedPathAliases.delete(cwd);
  resolvedPathAliases.delete(resolved);
}

function isWordBoundaryChar(code: number): boolean {
  // '/', '-', '_', '.', ' '
  return code === 47 || code === 45 || code === 95 || code === 46 || code === 32;
}

function isUpperAscii(code: number): boolean {
  return code >= 65 && code <= 90;
}

function isLowerAscii(code: number): boolean {
  return code >= 97 && code <= 122;
}

function hasPathSegmentBoundaryMatch(lowerPath: string, lowerQuery: string): boolean {
  let start = 0;
  while (start <= lowerPath.length - lowerQuery.length) {
    const index = lowerPath.indexOf(lowerQuery, start);
    if (index < 0) return false;
    if (index === 0 || lowerPath.charCodeAt(index - 1) === 47) return true;
    start = index + 1;
  }
  return false;
}

function hasBasenameBoundaryMatch(
  originalName: string,
  lowerName: string,
  lowerQuery: string,
): boolean {
  let start = 0;
  while (start <= lowerName.length - lowerQuery.length) {
    const index = lowerName.indexOf(lowerQuery, start);
    if (index < 0) return false;
    if (index === 0) return true;
    const prevLower = lowerName.charCodeAt(index - 1);
    if (isWordBoundaryChar(prevLower)) return true;
    const prevOrig = originalName.charCodeAt(index - 1);
    const currOrig = originalName.charCodeAt(index);
    if (isLowerAscii(prevOrig) && isUpperAscii(currOrig)) return true;
    start = index + 1;
  }
  return false;
}

function isSubsequence(haystack: string, needle: string): boolean {
  let needleIndex = 0;
  for (let i = 0; i < haystack.length && needleIndex < needle.length; i++) {
    if (haystack.charCodeAt(i) === needle.charCodeAt(needleIndex)) {
      needleIndex++;
    }
  }
  return needleIndex === needle.length;
}

/**
 * Computes fuzzy match tier for an indexed workspace item:
 * 0 = exact basename / exact path
 * 1 = basename prefix (or path prefix when query contains `/`)
 * 2 = path-segment boundary or basename word boundary
 * 3 = subsequence match
 * -1 = no match
 */
function matchTier(item: IndexedWorkspaceItem, lowerQuery: string, hasSlash: boolean): number {
  if (hasSlash) {
    if (item.lowerPath === lowerQuery) return 0;
    if (item.lowerPath.startsWith(lowerQuery)) return 1;
    if (hasPathSegmentBoundaryMatch(item.lowerPath, lowerQuery)) return 2;
    if (isSubsequence(item.lowerPath, lowerQuery)) return 3;
    return -1;
  }

  if (item.lowerName === lowerQuery || item.lowerPath === lowerQuery) return 0;
  if (item.lowerName.startsWith(lowerQuery)) return 1;
  if (
    hasPathSegmentBoundaryMatch(item.lowerPath, lowerQuery) ||
    hasBasenameBoundaryMatch(item.name, item.lowerName, lowerQuery)
  ) {
    return 2;
  }
  if (isSubsequence(item.lowerPath, lowerQuery)) return 3;
  return -1;
}

interface RankedItem {
  readonly item: IndexedWorkspaceItem;
  readonly tier: number;
}

function compareRankedItems(a: RankedItem, b: RankedItem): number {
  if (a.tier !== b.tier) return a.tier - b.tier;
  if (a.item.path.length !== b.item.path.length) return a.item.path.length - b.item.path.length;
  if (a.item.depth !== b.item.depth) return a.item.depth - b.item.depth;
  if (a.item.path < b.item.path) return -1;
  if (a.item.path > b.item.path) return 1;
  return a.item.kind === b.item.kind ? 0 : a.item.kind === "file" ? -1 : 1;
}

function compareEmptyQueryItems(a: IndexedWorkspaceItem, b: IndexedWorkspaceItem): number {
  if (a.depth !== b.depth) return a.depth - b.depth;
  if (a.path.length !== b.path.length) return a.path.length - b.path.length;
  if (a.path < b.path) return -1;
  if (a.path > b.path) return 1;
  return a.kind === b.kind ? 0 : a.kind === "file" ? -1 : 1;
}

function rankItems(
  candidates: readonly IndexedWorkspaceItem[],
  rawQuery: string,
  limit: number,
): { readonly items: WorkspaceFileSearchItem[]; readonly hasMore: boolean } {
  const normalizedQuery = rawQuery.trim().replaceAll("\\", "/").replace(/^\/+/, "");
  if (!normalizedQuery) {
    const sorted = [...candidates].sort(compareEmptyQueryItems);
    return {
      items: sorted.slice(0, limit).map(({ path, name, kind }) => ({ path, name, kind })),
      hasMore: sorted.length > limit,
    };
  }

  const runMatch = (queryText: string): RankedItem[] => {
    const lowerQuery = queryText.toLowerCase();
    const hasSlash = lowerQuery.includes("/");
    const matches: RankedItem[] = [];
    for (const item of candidates) {
      const tier = matchTier(item, lowerQuery, hasSlash);
      if (tier >= 0) matches.push({ item, tier });
    }
    return matches;
  };

  let matches = runMatch(normalizedQuery);
  // Allow optional trailing :line or :line:col hints when exact query has no matches.
  if (matches.length === 0) {
    const withoutLine = normalizedQuery.replace(/:\d+(?::\d+)?$/, "");
    if (withoutLine && withoutLine !== normalizedQuery) {
      matches = runMatch(withoutLine);
    }
  }

  matches.sort(compareRankedItems);
  return {
    items: matches.slice(0, limit).map(({ item }) => ({
      path: item.path,
      name: item.name,
      kind: item.kind,
    })),
    hasMore: matches.length > limit,
  };
}

export interface WorkspaceFileSearchOptions {
  readonly limit?: number;
  readonly includeDirs?: boolean;
  /** @internal Test hook for deterministic cache/coalescing controls. */
  readonly _now?: () => number;
  /** @internal Test hook for deterministic cache/coalescing controls. */
  readonly _buildIndex?: (cwd: string) => Promise<WorkspaceIndex>;
}

/**
 * Searches files (and optionally parent directories) within a local workspace using
 * Git's index (`git ls-files`) with a bounded non-git filesystem fallback and short-TTL LRU cache.
 */
export async function searchWorkspaceFiles(
  cwd: string,
  query: string,
  options?: WorkspaceFileSearchOptions,
): Promise<WorkspaceFileSearchResult> {
  const trimmedCwd = cwd.trim();
  if (!trimmedCwd || trimmedCwd.includes("\0")) {
    return { status: "unavailable", reason: "missing" };
  }

  const resolvedCwd = resolve(trimmedCwd);
  let dirInfo;
  try {
    dirInfo = await stat(resolvedCwd);
  } catch {
    clearWorkspaceFileSearchCache(resolvedCwd);
    return { status: "unavailable", reason: "missing" };
  }
  if (!dirInfo.isDirectory()) {
    clearWorkspaceFileSearchCache(resolvedCwd);
    return { status: "unavailable", reason: "missing" };
  }

  const cacheKey = await realpath(resolvedCwd).catch(() => resolvedCwd);
  recordPathAlias(resolvedCwd, cacheKey);
  const now = options?._now ?? Date.now;
  const builder = options?._buildIndex ?? buildWorkspaceIndex;

  let index = getValidCachedIndex(cacheKey, now());
  if (!index) {
    const existing = inFlightLoads.get(cacheKey);
    if (existing) {
      index = await existing.promise;
    } else {
      const token = Symbol("workspace-file-index");
      const loadPromise = builder(cacheKey)
        .then((built) => {
          // Only commit if this exact (cwd, token) load still owns the slot.
          if (inFlightLoads.get(cacheKey)?.token === token) {
            touchLruCache(cacheKey, { index: built, expiresAt: now() + CACHE_TTL_MS });
          }
          return built;
        })
        .finally(() => {
          if (inFlightLoads.get(cacheKey)?.token === token) {
            inFlightLoads.delete(cacheKey);
          }
        });
      inFlightLoads.set(cacheKey, { token, promise: loadPromise });
      index = await loadPromise;
    }
  }

  const limit = clampLimit(options?.limit);
  const includeDirs = options?.includeDirs !== false;
  const candidates = includeDirs ? [...index.files, ...index.dirs] : index.files;
  const { items, hasMore } = rankItems(candidates, query, limit);
  return {
    status: "ready",
    items,
    truncated: index.truncated || hasMore,
  };
}
