import { LocalizedError } from "../../shared/i18n/messages.ts";
import { lstat, readdir, realpath } from "node:fs/promises";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import { threadProjectId } from "@eta/core/shared/thread-project";
import type { CatalogState } from "@eta/core/shared/catalog";
import type { StorageReport, StorageTarget } from "../../shared/storage.ts";

const MAX_SCAN_DEPTH = 32;

/** Count session files without reading transcripts or following directory links. */
export async function scanStorage(root: string, catalog: CatalogState): Promise<StorageReport> {
  const dataRoot = resolve(root);
  const report: StorageReport = {
    paths: {
      sessions: join(dataRoot, "sessions"),
      modelConfiguration: join(dataRoot, "settings.json"),
      catalog: join(dataRoot, "catalog.json"),
    },
    sessionBytes: 0,
    sessions: [],
    issues: [],
  };
  const measure = async (path: string, depth = 0): Promise<number | null> => {
    try {
      const info = await lstat(path);
      if (info.isSymbolicLink()) {
        report.issues.push(`${relative(root, path)}：未统计符号链接`);
        return null;
      }
      if (info.isDirectory()) {
        if (depth >= MAX_SCAN_DEPTH) {
          report.issues.push(`${relative(root, path)}：目录层级过深，已跳过统计`);
          return null;
        }
        let bytes = 0;
        for (const name of await readdir(path))
          bytes += (await measure(join(path, name), depth + 1)) ?? 0;
        return bytes;
      }
      return info.isFile() ? info.size : 0;
    } catch (error) {
      report.issues.push(
        `${relative(root, path)}：${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    }
  };
  const sessionRoots = new Map<string, (typeof catalog.threads)[number]>();
  for (const thread of catalog.threads)
    sessionRoots.set(resolve(thread.sessionRef.metadata.path), thread);
  const projectName = (thread: (typeof catalog.threads)[number] | undefined) => {
    return thread
      ? catalog.projects.find((project) => project.id === threadProjectId(thread, catalog))?.name
      : undefined;
  };
  const names = await (async () => {
    const info = await lstat(report.paths.sessions);
    if (info.isSymbolicLink())
      throw new LocalizedError("errors:index.theSessionRootDirectoryCannotBeASymbolic");
    return readdir(report.paths.sessions);
  })().catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return [];
  });
  const canonicalSessions = await realpath(report.paths.sessions).catch(
    () => report.paths.sessions,
  );
  for (const name of names) {
    const path = join(report.paths.sessions, name);
    const canonicalPath = join(canonicalSessions, name);
    const bytes = await measure(path);
    const matchedKey = sessionRoots.has(path)
      ? path
      : sessionRoots.has(canonicalPath)
        ? canonicalPath
        : undefined;
    const thread = matchedKey ? sessionRoots.get(matchedKey) : undefined;
    report.sessionBytes += bytes ?? 0;
    report.sessions.push({
      id: name,
      path,
      title: thread?.title || (name === ".trash" ? "已移除的会话数据" : name),
      project: projectName(thread),
      bytes,
    });
    if (matchedKey) sessionRoots.delete(matchedKey);
  }
  for (const [path, thread] of sessionRoots) {
    report.sessions.push({
      id: basename(path),
      path,
      title: thread.title,
      project: projectName(thread),
      bytes: null,
    });
    report.issues.push(`${thread.title || thread.id}：会话目录缺失或位于数据目录之外`);
  }
  return report;
}

function isWithinDirectory(base: string, target: string, strict = false) {
  const distance = relative(base, target);
  if (strict && distance === "") return false;
  return distance !== ".." && !distance.startsWith(`..${sep}`) && !isAbsolute(distance);
}

/** Resolve a product identifier to an existing file inside the application data root. */
export async function storageTargetPath(root: string, target: StorageTarget) {
  if (
    target.kind !== "sessions" &&
    (!target.id ||
      target.id.includes("\0") ||
      basename(target.id) !== target.id ||
      target.id === "." ||
      target.id === ".." ||
      target.id.includes("\\"))
  )
    throw new LocalizedError("errors:index.invalidStorageItem");
  if (target.kind === "configuration" && !["settings.json", "catalog.json"].includes(target.id))
    throw new LocalizedError("errors:index.invalidConfigurationFile");
  const actualRoot = await realpath(root);
  if (target.kind === "configuration") {
    const path = join(root, target.id);
    const info = await lstat(path);
    const actualPath = await realpath(path);
    if (!isWithinDirectory(actualRoot, actualPath, true))
      throw new LocalizedError("errors:index.theStorageItemIsOutsideTheApplicationData");
    if (info.isSymbolicLink() || actualPath !== join(actualRoot, target.id))
      throw new LocalizedError("errors:index.invalidConfigurationFile");
    return actualPath;
  }
  const sessionsPath = join(root, "sessions");
  const sessionsInfo = await lstat(sessionsPath);
  if (sessionsInfo.isSymbolicLink())
    throw new LocalizedError("errors:index.theSessionRootDirectoryCannotBeASymbolic");
  const actualSessionsRoot = await realpath(sessionsPath);
  if (!isWithinDirectory(actualRoot, actualSessionsRoot, true))
    throw new LocalizedError("errors:index.theStorageItemIsOutsideTheApplicationData");
  if (target.kind === "sessions") return actualSessionsRoot;
  const path = join(sessionsPath, target.id);
  const info = await lstat(path);
  const actualPath = await realpath(path);
  if (
    !isWithinDirectory(actualRoot, actualPath, true) ||
    !isWithinDirectory(actualSessionsRoot, actualPath, true)
  )
    throw new LocalizedError("errors:index.theStorageItemIsOutsideTheApplicationData");
  if (info.isSymbolicLink() || actualPath !== join(actualSessionsRoot, target.id))
    throw new LocalizedError("errors:index.invalidStorageItem");
  return actualPath;
}
