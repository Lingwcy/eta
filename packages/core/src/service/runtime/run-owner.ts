import { LiveDoc, ROOT_CONVERSATION_ID } from "@eta/agent";
import type { Harness, ToolExecutionApi } from "@eta/agent";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Context } from "@earendil-works/chord/context";

export interface RunOwner {
  readonly active: () => boolean;
}

/**
 * One owner object per root run, for host resources a run holds exclusively. The run's first
 * submission identifies it: task IDs change between model generations, and a thread ID would let
 * a later run inherit the resources of an earlier one.
 */
export async function createRunOwners(options: {
  harness: Harness;
  release(owner: RunOwner): Promise<void>;
  /** Shown when a call arrives after its run ended. */
  expired: string;
}) {
  const watch = await options.harness.watchDoc(LiveDoc, ROOT_CONVERSATION_ID, BACKGROUND_CONTEXT);
  if (!watch) throw new Error("缺少根 conversation 状态");
  const owners = new Map<number, RunOwner>();
  let closed = false;
  let enabled = true;
  let healthy = true;
  const release = (entries: [number, RunOwner][]) =>
    Promise.all(
      entries.map(async ([id, owner]) => {
        await options.release(owner);
        if (owners.get(id) === owner) owners.delete(id);
      }),
    );
  watch.start(async (change) => {
    if (change.kind === "failed" || change.retired) {
      healthy = false;
      await release([...owners]);
      return;
    }
    healthy = true;
    const state = change.value;
    // Do not visit owners admitted while an older cleanup is still pending.
    await release([...owners].filter(([id]) => state?.run?.inputs[0] !== id));
  });
  return {
    async acquire(api: ToolExecutionApi, context: Context): Promise<RunOwner> {
      const id = (await api.snapshot(LiveDoc, ROOT_CONVERSATION_ID, context))?.run?.inputs[0];
      if (closed || !enabled || !healthy || !id || watch.value?.run?.inputs[0] !== id)
        throw new Error(options.expired);
      const existing = owners.get(id);
      if (existing) return existing;
      const owner: RunOwner = {
        active: () =>
          !closed &&
          enabled &&
          healthy &&
          owners.get(id) === owner &&
          watch.value?.run?.inputs[0] === id,
      };
      owners.set(id, owner);
      return owner;
    },
    /** Withdrawing permission also ends work in progress. */
    async enable(value: boolean) {
      enabled = value;
      if (!value) await release([...owners]);
    },
    async close() {
      closed = true;
      await watch.stop();
      await release([...owners]);
    },
  };
}
