export const SIDEBAR_INITIAL_VISIBLE_THREADS = 5;
export const SIDEBAR_OPEN_PROJECTS_STORAGE_KEY = "eta.sidebar-open-projects.v1";
const MAX_SAVED_OPEN_PROJECTS = 500;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** Persisted expansion state is validated here so corrupt or legacy values cannot break the sidebar. */
export function restoreOpenProjects(raw: unknown): ReadonlySet<string> {
  if (!isRecord(raw) || raw.version !== 1 || !Array.isArray(raw.openIds)) return new Set();
  const ids = new Set<string>();
  for (const value of raw.openIds as unknown[]) {
    if (typeof value !== "string" || !value) continue;
    ids.add(value);
    if (ids.size >= MAX_SAVED_OPEN_PROJECTS) break;
  }
  return ids;
}

export function readOpenProjects(storage: Pick<Storage, "getItem">): ReadonlySet<string> {
  try {
    return restoreOpenProjects(
      JSON.parse(storage.getItem(SIDEBAR_OPEN_PROJECTS_STORAGE_KEY) ?? "null"),
    );
  } catch {
    return new Set();
  }
}

export function writeOpenProjects(
  storage: Pick<Storage, "setItem">,
  ids: ReadonlySet<string>,
): void {
  const openIds: string[] = [];
  for (const id of ids) {
    if (typeof id !== "string" || !id) continue;
    openIds.push(id);
    if (openIds.length >= MAX_SAVED_OPEN_PROJECTS) break;
  }
  try {
    storage.setItem(SIDEBAR_OPEN_PROJECTS_STORAGE_KEY, JSON.stringify({ version: 1, openIds }));
  } catch {
    /* Storage is optional; persistence failures must not block sidebar interaction. */
  }
}

export function setProjectOpen(
  ids: ReadonlySet<string>,
  workspaceId: string,
  open: boolean,
): ReadonlySet<string> {
  if (!workspaceId) return ids;
  if (open) {
    if (ids.has(workspaceId)) return ids;
    const next = new Set(ids);
    next.add(workspaceId);
    while (next.size > MAX_SAVED_OPEN_PROJECTS) {
      const oldest = next.values().next().value;
      if (oldest === undefined) break;
      next.delete(oldest);
    }
    return next;
  }
  if (!ids.has(workspaceId)) return ids;
  const next = new Set(ids);
  next.delete(workspaceId);
  return next;
}
