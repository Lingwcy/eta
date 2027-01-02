const key = "eta.thread-unread.v1";
const maxEntries = 500;
const maxTimestamp = 8_640_000_000_000_000;

export type ThreadUnreadKind = "completed" | "failed";

export interface ThreadUnreadEntry {
  readonly threadId: string;
  readonly kind: ThreadUnreadKind;
  readonly updatedAt: number;
}

export interface ThreadUnreadSnapshot {
  readonly map: ReadonlyMap<string, ThreadUnreadKind>;
  readonly ids: ReadonlySet<string>;
  readonly list: readonly ThreadUnreadEntry[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isUnreadKind = (value: unknown): value is ThreadUnreadKind =>
  value === "completed" || value === "failed";

function buildSnapshot(entries: readonly ThreadUnreadEntry[]): ThreadUnreadSnapshot {
  const unique = new Map<string, ThreadUnreadEntry>();
  for (const entry of entries) {
    const existing = unique.get(entry.threadId);
    if (
      !existing ||
      entry.updatedAt > existing.updatedAt ||
      (entry.updatedAt === existing.updatedAt &&
        entry.kind === "failed" &&
        existing.kind !== "failed")
    ) {
      unique.set(entry.threadId, entry);
    }
  }
  const list = [...unique.values()]
    .toSorted((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, maxEntries);
  const map = new Map<string, ThreadUnreadKind>();
  const ids = new Set<string>();
  for (const entry of list) {
    map.set(entry.threadId, entry.kind);
    ids.add(entry.threadId);
  }
  return { map, ids, list };
}

/** Returns the highest-priority unread kind across a group of threads (failed over completed). */
export function pickPriorityUnreadKind(
  threadIds: Iterable<string>,
  unreadThreads?: ReadonlyMap<string, ThreadUnreadKind>,
  runningThreadIds?: ReadonlySet<string>,
): ThreadUnreadKind | undefined {
  if (!unreadThreads || unreadThreads.size === 0) return undefined;
  let foundCompleted = false;
  for (const id of threadIds) {
    if (runningThreadIds?.has(id)) continue;
    const kind = unreadThreads.get(id);
    if (kind === "failed") return "failed";
    if (kind === "completed") foundCompleted = true;
  }
  return foundCompleted ? "completed" : undefined;
}

/** Per-machine unread chat completion store persisted in localStorage and synced across windows. */
export class ThreadUnread {
  private snapshot: ThreadUnreadSnapshot;
  private storageDirty = false;
  private readonly listeners = new Set<() => void>();

  constructor(
    private readonly storage: Pick<Storage, "getItem" | "setItem">,
    private readonly clock = Date.now,
  ) {
    this.snapshot = buildSnapshot(this.read());
  }

  getSnapshot = () => this.snapshot;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  isUnread = (threadId: string) => this.snapshot.ids.has(threadId);

  getKind = (threadId: string) => this.snapshot.map.get(threadId);

  private parse(raw: string | null): ThreadUnreadEntry[] {
    try {
      const saved: unknown = JSON.parse(raw ?? "null");
      if (!isRecord(saved) || saved.version !== 1 || !Array.isArray(saved.entries)) return [];
      const entries: ThreadUnreadEntry[] = [];
      for (const value of saved.entries as unknown[]) {
        if (
          isRecord(value) &&
          typeof value.threadId === "string" &&
          value.threadId.length > 0 &&
          isUnreadKind(value.kind) &&
          typeof value.updatedAt === "number" &&
          Number.isSafeInteger(value.updatedAt) &&
          value.updatedAt >= 0 &&
          value.updatedAt <= maxTimestamp
        ) {
          entries.push({
            threadId: value.threadId,
            kind: value.kind,
            updatedAt: value.updatedAt,
          });
        }
      }
      return entries;
    } catch {
      return [];
    }
  }

  private read(fallback: readonly ThreadUnreadEntry[] = []): ThreadUnreadEntry[] {
    let raw: string | null;
    try {
      raw = this.storage.getItem(key);
    } catch {
      return [...fallback];
    }
    return this.parse(raw);
  }

  private currentEntries(): readonly ThreadUnreadEntry[] {
    return this.storageDirty ? this.snapshot.list : this.read(this.snapshot.list);
  }

  private commit(entries: readonly ThreadUnreadEntry[]) {
    const next = buildSnapshot(entries);
    this.snapshot = next;
    for (const listener of this.listeners) listener();
    try {
      this.storage.setItem(key, JSON.stringify({ version: 1, entries: next.list }));
      this.storageDirty = false;
    } catch {
      /* Unread state remains usable in memory if storage quota or policy blocks writes. */
      this.storageDirty = true;
    }
  }

  markUnread = (threadId: string, kind: ThreadUnreadKind = "completed") => {
    if (typeof threadId !== "string" || threadId.length === 0 || !isUnreadKind(kind)) return;
    const now = this.clock();
    if (!Number.isSafeInteger(now) || now < 0 || now > maxTimestamp) return;
    const current = this.currentEntries();
    const without = current.filter((entry) => entry.threadId !== threadId);
    this.commit([{ threadId, kind, updatedAt: now }, ...without]);
  };

  markRead = (threadId: string) => {
    if (typeof threadId !== "string" || threadId.length === 0) return;
    const current = this.currentEntries();
    const next = current.filter((entry) => entry.threadId !== threadId);
    if (next.length === current.length && !this.snapshot.ids.has(threadId)) return;
    this.commit(next);
  };

  toggle = (threadId: string): boolean => {
    if (typeof threadId !== "string" || threadId.length === 0) return false;
    if (this.snapshot.ids.has(threadId)) {
      this.markRead(threadId);
      return this.snapshot.ids.has(threadId);
    }
    this.markUnread(threadId, "completed");
    return this.snapshot.ids.has(threadId);
  };

  prune = (validThreadIds: ReadonlySet<string>) => {
    const current = this.currentEntries();
    const next = current.filter((entry) => validThreadIds.has(entry.threadId));
    if (next.length === current.length && this.snapshot.list.length === next.length) return;
    this.commit(next);
  };

  connect(target: EventTarget) {
    const changed = (event: Event) => {
      const storageKey = (event as StorageEvent).key;
      if (storageKey === key || storageKey === null) {
        let raw: string | null;
        try {
          raw = this.storage.getItem(key);
        } catch {
          return;
        }
        this.storageDirty = false;
        this.snapshot = buildSnapshot(this.parse(raw));
        for (const listener of this.listeners) listener();
      }
    };
    target.addEventListener("storage", changed);
    return () => target.removeEventListener("storage", changed);
  }
}
