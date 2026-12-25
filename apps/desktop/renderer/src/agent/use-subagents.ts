import { useEffect, useState } from "react";
import type { SubagentSummary } from "@eta/core/shared/subagents";

const EMPTY_SUBAGENTS: { agents: readonly SubagentSummary[]; revision: number } = {
  agents: [],
  revision: 0,
};

/** Share the inspector observation; streamed tokens never invalidate workspace diffs. */
export function useSubagents(threadId?: string, version = 0) {
  const [binding, setBinding] = useState<{
    threadId: string;
    version: number;
    agents: readonly SubagentSummary[];
    revision: number;
  }>();
  useEffect(() => {
    if (!threadId) return;
    let disposed = false;
    let stamp: string | undefined;
    let agentsStamp: string | undefined;
    let revision = 0;
    const unsubscribe = window.eta.subscribe(threadId, (event) => {
      if (!disposed && event.type === "snapshot") {
        const snapshot = event.value.snapshot;
        const agents = snapshot.subagents ?? [];
        const nextStamp = JSON.stringify([
          snapshot.lastResult?.operationId,
          snapshot.lastResult?.endedAt,
          snapshot.operation?.id,
          snapshot.operation?.runningTools
            .filter((tool) =>
              ["edit", "write", "bash", "powershell", "codemode"].includes(tool.toolName),
            )
            .map((tool) => [tool.taskId ?? tool.toolCallId, tool.status]),
          agents.map((agent) => [agent.path, agent.status]),
        ]);
        const revisionChanged = stamp !== undefined && stamp !== nextStamp;
        if (revisionChanged) revision++;
        stamp = nextStamp;
        const nextAgentsStamp = JSON.stringify(agents);
        if (!revisionChanged && agentsStamp === nextAgentsStamp) return;
        // Skip the initial empty no-op commit when EMPTY_SUBAGENTS already represents it.
        if (agentsStamp === undefined && agents.length === 0 && revision === 0) {
          agentsStamp = nextAgentsStamp;
          return;
        }
        agentsStamp = nextAgentsStamp;
        setBinding({ threadId, version, agents, revision });
      }
    });
    return () => {
      disposed = true;
      unsubscribe();
    };
  }, [threadId, version]);
  return binding && binding.threadId === threadId && binding.version === version
    ? binding
    : EMPTY_SUBAGENTS;
}
