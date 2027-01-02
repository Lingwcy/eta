const key = "eta.thread-pins.v1";
const maxPins = 500;
const maxTimestamp = 8_640_000_000_000_000;

export interface ThreadPin {
  readonly threadId: string;
  readonly pinnedAt: number;
}

export interface ThreadPinsSnapshot {
  readonly ids: ReadonlySet<string>;
  readonly order: ReadonlyMap<string, number>;
  readonly list: readonly ThreadPin[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function buildSnapshot(pins: readonly ThreadPin[]): ThreadPinsSnapshot {
  const unique = new Map<string, ThreadPin>();
  for (const pin of pins) {
    const existing = unique.get(pin.threadId);
    if (!existing || pin.pinnedAt > existing.pinnedAt) {
      unique.set(pin.threadId, pin);
    }
  }
  const list = [...unique.values()].toSorted((a, b) => b.pinnedAt - a.pinnedAt).slice(0, maxPins);
  const ids = new Set<string>();
  const order = new Map<string, number>();
  for (const pin of list) {
    ids.add(pin.threadId);
    order.set(pin.threadId, pin.pinnedAt);
  }
  return { ids, order, list };
}

/** Sorts pinned threads to the top (newest pin first), preserving relative order among unpinned items. */
export function sortThreadsWithPins<Thread extends { readonly id: string }>(
  threads: readonly Thread[],
  pinnedOrder?: ReadonlyMap<string, number>,
): Thread[] {
  if (!pinnedOrder || pinnedOrder.size === 0) return [...threads];
  const indexed = threads.map((thread, index) => ({
    thread,
    index,
    pinnedAt: pinnedOrder.get(thread.id),
  }));
  indexed.sort((a, b) => {
    const aPinned = a.pinnedAt !== undefined;
    const bPinned = b.pinnedAt !== undefined;
    if (aPinned && bPinned) {
      return b.pinnedAt! - a.pinnedAt! || a.index - b.index;
    }
    if (aPinned) return -1;
    if (bPinned) return 1;
    return a.index - b.index;
  });
  return indexed.map((entry) => entry.thread);
}

/** Per-machine pinned chats store persisted in localStorage and synced across Eta windows. */
export class ThreadPins {
  private snapshot: ThreadPinsSnapshot;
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

  isPinned = (threadId: string) => this.snapshot.ids.has(threadId);

  private read(fallback: readonly ThreadPin[] = []): ThreadPin[] {
    let raw: string | null;
    try {
      raw = this.storage.getItem(key);
    } catch {
      return [...fallback];
    }
    try {
      const saved: unknown = JSON.parse(raw ?? "null");
      if (!isRecord(saved) || saved.version !== 1 || !Array.isArray(saved.pins)) return [];
      const pins: ThreadPin[] = [];
      for (const value of saved.pins as unknown[]) {
        if (
          isRecord(value) &&
          typeof value.threadId === "string" &&
          value.threadId.length > 0 &&
          typeof value.pinnedAt === "number" &&
          Number.isSafeInteger(value.pinnedAt) &&
          value.pinnedAt >= 0 &&
          value.pinnedAt <= maxTimestamp
        ) {
          pins.push({ threadId: value.threadId, pinnedAt: value.pinnedAt });
        }
      }
      return pins;
    } catch {
      return [];
    }
  }

  private currentPins(): readonly ThreadPin[] {
    return this.storageDirty ? this.snapshot.list : this.read(this.snapshot.list);
  }

  private commit(pins: readonly ThreadPin[]) {
    const next = buildSnapshot(pins);
    this.snapshot = next;
    for (const listener of this.listeners) listener();
    try {
      this.storage.setItem(key, JSON.stringify({ version: 1, pins: next.list }));
      this.storageDirty = false;
    } catch {
      /* Pin state remains usable in memory if storage quota or policy blocks writes. */
      this.storageDirty = true;
    }
  }

  pin = (threadId: string) => {
    if (typeof threadId !== "string" || threadId.length === 0) return;
    const now = this.clock();
    if (!Number.isSafeInteger(now) || now < 0 || now > maxTimestamp) return;
    const current = this.currentPins();
    const without = current.filter((entry) => entry.threadId !== threadId);
    this.commit([{ threadId, pinnedAt: now }, ...without]);
  };

  unpin = (threadId: string) => {
    if (typeof threadId !== "string" || threadId.length === 0) return;
    const current = this.currentPins();
    const next = current.filter((entry) => entry.threadId !== threadId);
    if (next.length === current.length && !this.snapshot.ids.has(threadId)) return;
    this.commit(next);
  };

  toggle = (threadId: string): boolean => {
    if (typeof threadId !== "string" || threadId.length === 0) return false;
    if (this.snapshot.ids.has(threadId)) {
      this.unpin(threadId);
      return this.snapshot.ids.has(threadId);
    }
    this.pin(threadId);
    return this.snapshot.ids.has(threadId);
  };

  connect(target: EventTarget) {
    const changed = (event: Event) => {
      const storageKey = (event as StorageEvent).key;
      if (storageKey === key || storageKey === null) {
        this.storageDirty = false;
        this.snapshot = buildSnapshot(this.read());
        for (const listener of this.listeners) listener();
      }
    };
    target.addEventListener("storage", changed);
    return () => target.removeEventListener("storage", changed);
  }
}
