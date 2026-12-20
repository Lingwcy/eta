import { randomUUID } from "node:crypto";
import type {
  ComputeAccount,
  ComputeCostGuardPolicy,
  ComputeGuardEvent,
  ComputeSession,
  ComputeUsage,
} from "./types.ts";

export interface CostGuardEvaluation {
  stopSessions: Array<{ sessionName: string; rule: ComputeGuardEvent["rule"]; reason: string }>;
  events: ComputeGuardEvent[];
}

export function normalizeCostGuardPolicy(
  policy: Partial<ComputeCostGuardPolicy> | undefined,
  fallback: ComputeCostGuardPolicy,
): ComputeCostGuardPolicy {
  const clampPositiveOrNull = (value: number | null | undefined, defaultValue: number | null) => {
    if (value === undefined) return defaultValue;
    if (value === null) return null;
    if (!Number.isFinite(value) || value <= 0) return null;
    return value;
  };
  const pollIntervalSec =
    typeof policy?.pollIntervalSec === "number" && Number.isFinite(policy.pollIntervalSec)
      ? Math.max(15, Math.min(3600, Math.round(policy.pollIntervalSec)))
      : fallback.pollIntervalSec;
  return {
    enabled: typeof policy?.enabled === "boolean" ? policy.enabled : fallback.enabled,
    pollIntervalSec,
    balanceFloorCu: clampPositiveOrNull(policy?.balanceFloorCu, fallback.balanceFloorCu),
    sessionSpendCapCu: clampPositiveOrNull(policy?.sessionSpendCapCu, fallback.sessionSpendCapCu),
    maxRuntimeMinutes: clampPositiveOrNull(policy?.maxRuntimeMinutes, fallback.maxRuntimeMinutes),
    idleStopMinutes: clampPositiveOrNull(policy?.idleStopMinutes, fallback.idleStopMinutes),
  };
}

export function evaluateCostGuard(input: {
  account: ComputeAccount;
  usage: ComputeUsage | undefined;
  sessions: readonly ComputeSession[];
  activeTunnelSessions: ReadonlySet<string>;
  now?: number;
}): CostGuardEvaluation {
  const now = input.now ?? Date.now();
  const policy = input.account.costGuard;
  const events: ComputeGuardEvent[] = [];
  const stopMap = new Map<
    string,
    { sessionName: string; rule: ComputeGuardEvent["rule"]; reason: string }
  >();

  if (!policy.enabled) {
    return { stopSessions: [], events };
  }

  const activeSessions = input.sessions.filter(
    (session) => session.status === "running" || session.status === "starting",
  );
  if (activeSessions.length === 0) {
    return { stopSessions: [], events };
  }

  const queueStop = (sessionName: string, rule: ComputeGuardEvent["rule"], reason: string) => {
    if (stopMap.has(sessionName)) return;
    stopMap.set(sessionName, { sessionName, rule, reason });
    events.push({
      id: randomUUID(),
      accountId: input.account.id,
      sessionName,
      severity: "action",
      rule,
      message: reason,
      timestamp: now,
    });
  };

  const unit = input.usage?.currencyLabel || "CU";

  // 1. Account balance floor check -> stop all active runtimes on this account.
  if (
    policy.balanceFloorCu !== null &&
    input.usage?.balance !== null &&
    input.usage?.balance !== undefined &&
    input.usage.balance <= policy.balanceFloorCu
  ) {
    const reason = `Balance (${input.usage.balance.toFixed(2)} ${unit}) reached floor (${policy.balanceFloorCu} ${unit}). Auto-stopping active runtimes.`;
    for (const session of activeSessions) {
      queueStop(session.name, "balance_floor", reason);
    }
  }

  // 2. Session spend cap check -> stop all active runtimes when spend exceeds cap.
  if (
    policy.sessionSpendCapCu !== null &&
    input.usage?.spentSinceBaseline !== null &&
    input.usage?.spentSinceBaseline !== undefined &&
    input.usage.spentSinceBaseline >= policy.sessionSpendCapCu
  ) {
    const reason = `Spend (${input.usage.spentSinceBaseline.toFixed(2)} ${unit}) exceeded cap (${policy.sessionSpendCapCu} ${unit}). Auto-stopping active runtimes.`;
    for (const session of activeSessions) {
      queueStop(session.name, "spend_cap", reason);
    }
  }

  // 3. Per-session max runtime duration check.
  if (policy.maxRuntimeMinutes !== null) {
    const maxMs = policy.maxRuntimeMinutes * 60_000;
    for (const session of activeSessions) {
      if (session.startedAt !== undefined && now - session.startedAt >= maxMs) {
        const elapsedMin = Math.round((now - session.startedAt) / 60_000);
        queueStop(
          session.name,
          "max_runtime",
          `Session '${session.name}' exceeded max runtime (${elapsedMin}m >= ${policy.maxRuntimeMinutes}m).`,
        );
      }
    }
  }

  // 4. Per-session idle auto-stop check (sessions with active tunnels count as active).
  if (policy.idleStopMinutes !== null) {
    const idleMs = policy.idleStopMinutes * 60_000;
    for (const session of activeSessions) {
      if (input.activeTunnelSessions.has(session.name)) continue;
      const lastActive = session.lastActivityAt ?? session.startedAt;
      if (lastActive !== undefined && now - lastActive >= idleMs) {
        const idleMin = Math.round((now - lastActive) / 60_000);
        queueStop(
          session.name,
          "idle_stop",
          `Session '${session.name}' was idle for ${idleMin}m (limit ${policy.idleStopMinutes}m).`,
        );
      }
    }
  }

  return {
    stopSessions: [...stopMap.values()],
    events,
  };
}
