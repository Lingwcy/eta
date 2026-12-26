import { t } from "@/i18n";
import { useEffect, useMemo, useState } from "react";
import type { AgentSnapshot } from "@eta/core/agent/protocol";
import { ThinkingStatus } from "./thinking-status";

const labels = () => ({
  waiting: t("chat:useThinkingStatus.waitingForTheFirstResponse"),
  continuing: t("chat:useThinkingStatus.waitingForTheNextResponse"),
  thinking: t("chat:useThinkingStatus.thinking"),
  retrying: t("chat:useThinkingStatus.retryingTheResponse"),
  deferred: t("chat:useThinkingStatus.waitingForABackgroundResponse"),
  subagents: t("chat:useThinkingStatus.waitingForSubagents"),
});

/**
 * Brief phases are suppressed; visible phase changes keep the indicator mounted. A message on its
 * way shows the wait at once, and the run that answers it takes over the same indicator and timer.
 */
export function useThinkingStatus(
  threadId: string | null,
  snapshot: AgentSnapshot | undefined,
  sending: { active: boolean; submittedAt?: number },
) {
  const [tracker] = useState(() => new ThinkingStatus());
  const observed = useMemo(
    () => ({ phase: tracker.update(threadId, snapshot), startedAt: tracker.startedAt }),
    [tracker, threadId, snapshot],
  );
  const [sentAt, setSentAt] = useState<number>();
  const { active: sendActive, submittedAt } = sending;
  const settled = !sendActive && !snapshot?.operation;
  useEffect(() => {
    if (submittedAt !== undefined) setSentAt((current) => current ?? submittedAt);
    else if (settled) setSentAt(undefined);
  }, [submittedAt, settled]);
  const phase = observed.phase ?? (sendActive && !snapshot?.operation ? "waiting" : null);
  const startedAt =
    phase === "waiting" ? (sentAt ?? submittedAt ?? observed.startedAt) : observed.startedAt;
  const operation = snapshot?.operation;
  const runKey = operation
    ? `${threadId}:${operation.id}`
    : phase === "subagents"
      ? `${threadId}:subagents`
      : null;
  const [shownRun, setShownRun] = useState<string | null>(null);
  useEffect(() => {
    if (!phase || !runKey) {
      setShownRun(null);
      return;
    }
    if (shownRun === runKey) return;
    // Already on screen: the next phase continues it without another delay.
    if (phase === "waiting") {
      setShownRun(runKey);
      return;
    }
    const timer = window.setTimeout(() => setShownRun(runKey), 150);
    return () => window.clearTimeout(timer);
  }, [phase, runKey, shownRun]);
  return phase && (phase === "waiting" || shownRun === runKey)
    ? { label: labels()[phase], startedAt, waiting: phase !== "thinking" }
    : null;
}
