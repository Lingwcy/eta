import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { EXTERNAL_HARNESS_IDS, type ExternalHarnessId } from "./types.ts";

interface PersistedHarnessSessions {
  version: 1;
  bindings: Record<string, string>;
}

function emptyDict(): Record<string, string> {
  return Object.create(null) as Record<string, string>;
}

function bindingKey(threadId: string, harnessId: ExternalHarnessId): string {
  return `${harnessId}\0${threadId}`;
}

/**
 * Durable map of `(etaThreadId, harnessId) -> nativeSessionId` so multi-turn
 * conversations resume their underlying Codex/Antigravity/Pi session across restarts.
 */
export class ExternalHarnessSessionStore {
  readonly filePath: string;
  private loaded = false;
  private loadPromise: Promise<void> | undefined;
  private persistChain: Promise<void> = Promise.resolve();
  private bindings = emptyDict();
  private mutationSeq = 0;
  private persistedSeq = 0;

  constructor(dataRoot: string) {
    this.filePath = join(dataRoot, "harnesses", "sessions.json");
  }

  private ensureLoaded(): Promise<void> {
    if (this.loaded) return Promise.resolve();
    if (this.loadPromise) return this.loadPromise;
    this.loadPromise = this.load().catch(() => {
      this.loaded = true;
    });
    return this.loadPromise;
  }

  private async load(): Promise<void> {
    try {
      const raw = await readFile(this.filePath, "utf8");
      const parsed = JSON.parse(raw) as unknown;
      if (
        parsed &&
        typeof parsed === "object" &&
        !Array.isArray(parsed) &&
        (parsed as PersistedHarnessSessions).version === 1 &&
        (parsed as PersistedHarnessSessions).bindings &&
        typeof (parsed as PersistedHarnessSessions).bindings === "object" &&
        !Array.isArray((parsed as PersistedHarnessSessions).bindings)
      ) {
        const next = emptyDict();
        const entries = (parsed as PersistedHarnessSessions).bindings;
        for (const key of Object.keys(entries)) {
          const val = entries[key];
          if (typeof val === "string" && val.length > 0) next[key] = val;
        }
        this.bindings = next;
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        // Preserve empty map rather than crashing startup if store is unreadable.
      }
    }
    this.loaded = true;
  }

  async get(threadId: string, harnessId: ExternalHarnessId): Promise<string | undefined> {
    await this.ensureLoaded();
    const key = bindingKey(threadId, harnessId);
    return Object.prototype.hasOwnProperty.call(this.bindings, key)
      ? this.bindings[key]
      : undefined;
  }

  async set(
    threadId: string,
    harnessId: ExternalHarnessId,
    nativeSessionId: string,
  ): Promise<void> {
    await this.ensureLoaded();
    const key = bindingKey(threadId, harnessId);
    if (
      Object.prototype.hasOwnProperty.call(this.bindings, key) &&
      this.bindings[key] === nativeSessionId &&
      this.persistedSeq === this.mutationSeq
    ) {
      await this.persistChain;
      return;
    }
    this.bindings[key] = nativeSessionId;
    this.mutationSeq++;
    await this.persist();
  }

  /** Forget a conversation its agent can no longer continue. */
  async delete(threadId: string, harnessId: ExternalHarnessId): Promise<void> {
    await this.ensureLoaded();
    const key = bindingKey(threadId, harnessId);
    if (!Object.hasOwn(this.bindings, key)) {
      if (this.persistedSeq < this.mutationSeq) {
        await this.persist();
      } else {
        await this.persistChain;
      }
      return;
    }
    delete this.bindings[key];
    this.mutationSeq++;
    await this.persist();
  }

  /** Remove root and any subagent bindings belonging to a deleted Eta thread. */
  async deleteThread(threadId: string): Promise<void> {
    await this.ensureLoaded();
    let changed = false;
    for (const harnessId of EXTERNAL_HARNESS_IDS) {
      const exact = bindingKey(threadId, harnessId);
      const subagentPrefix = `${exact}\0`;
      for (const key of Object.keys(this.bindings)) {
        if (key === exact || key.startsWith(subagentPrefix)) {
          delete this.bindings[key];
          changed = true;
        }
      }
    }
    if (changed) {
      this.mutationSeq++;
      await this.persist();
    } else if (this.persistedSeq < this.mutationSeq) {
      await this.persist();
    } else {
      await this.persistChain;
    }
  }

  private persist(): Promise<void> {
    const copy = emptyDict();
    for (const key of Object.keys(this.bindings)) {
      copy[key] = this.bindings[key]!;
    }
    const targetSeq = this.mutationSeq;
    const payload: PersistedHarnessSessions = { version: 1, bindings: copy };
    const next = this.persistChain.then(async () => {
      await mkdir(dirname(this.filePath), { recursive: true });
      const tempPath = `${this.filePath}.${process.pid}.${randomUUID()}.tmp`;
      try {
        await writeFile(tempPath, `${JSON.stringify(payload, null, 2)}\n`, {
          encoding: "utf8",
          mode: 0o600,
        });
        await rename(tempPath, this.filePath);
        if (targetSeq > this.persistedSeq) this.persistedSeq = targetSeq;
      } catch (error) {
        await unlink(tempPath).catch(() => {});
        throw error;
      }
    });
    this.persistChain = next.catch(() => {});
    return next;
  }
}
