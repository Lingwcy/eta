import type { ComputeSession } from "@eta/compute/types";

export const SELECT_CLASS_NAME =
  "h-9 rounded-lg border border-border bg-surface px-3 text-sm text-heading outline-none focus-visible:ring-2 focus-visible:ring-focus-ring-400";

export const COMPACT_SELECT_CLASS_NAME =
  "h-8 rounded-lg border border-border bg-surface px-2.5 text-xs text-heading outline-none focus-visible:ring-2 focus-visible:ring-focus-ring-400";

export function RuntimeSelect({
  zh,
  sessions,
  value,
  onChange,
  compact = false,
}: {
  zh: boolean;
  sessions: readonly ComputeSession[];
  value: string;
  onChange: (name: string) => void;
  compact?: boolean;
}) {
  return (
    <select
      value={value}
      onChange={(event) => onChange(event.target.value)}
      disabled={sessions.length === 0}
      className={compact ? COMPACT_SELECT_CLASS_NAME : SELECT_CLASS_NAME}
    >
      {sessions.length === 0 ? (
        <option value="">{zh ? "请先启动实例" : "No active runtime"}</option>
      ) : (
        sessions.map((session) => (
          <option key={session.id} value={session.name}>
            {session.name}
          </option>
        ))
      )}
    </select>
  );
}

export function StatusPill({
  status,
  tone,
}: {
  status: string;
  tone: "success" | "danger" | "neutral";
}) {
  const toneClass =
    tone === "success"
      ? "bg-emerald-500/15 text-emerald-600"
      : tone === "danger"
        ? "bg-danger-tint-50 text-danger-text-600"
        : "bg-surface-subtle text-subtle";
  return <span className={`rounded-md px-1.5 py-0.5 text-[11px] ${toneClass}`}>{status}</span>;
}
