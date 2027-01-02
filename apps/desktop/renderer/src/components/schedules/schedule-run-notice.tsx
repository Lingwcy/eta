import { useTranslation } from "react-i18next";
import { t } from "@/i18n";
import type { SchedulesController } from "@/agent/use-schedules";
import { scheduleRunStatus } from "./run-status";
import { scheduleTime } from "./format";

export function ScheduleRunNotice({
  threadId,
  controller,
}: {
  threadId?: string | null;
  controller: SchedulesController;
}) {
  useTranslation();
  const scoped = controller.snapshot.snapshots.find(({ data }) =>
    data.schedules.some((plan) => plan.threadId === threadId),
  );
  const run = scoped?.data.occurrences
    ?.filter((run) => run.threadId === threadId && run.source === "manual")
    .toSorted((a, b) => b.scheduledAt - a.scheduledAt)[0];
  if (!scoped || !run) return null;
  const status = scheduleRunStatus([run], scoped.data.schedules, scoped.environment);
  if (!status) return null;
  return (
    <div
      role="status"
      aria-live="polite"
      className="mb-2 flex flex-col gap-0.5 rounded-lg bg-contrast/[0.035] px-2.5 py-1.5 text-xs tabular-nums text-subtle"
    >
      <p className="flex items-center gap-1.5">
        <span
          aria-hidden="true"
          className={`size-1.5 shrink-0 rounded-full ${
            status.state === "running"
              ? "bg-info-fill-500"
              : status.state === "succeeded"
                ? "bg-positive-fill-500"
                : status.state === "failed"
                  ? "bg-danger-fill-500"
                  : "bg-control-muted"
          }`}
        />
        <span className="truncate">
          {t("schedules:scheduleMenu.runNow")} · {scheduleTime(run.scheduledAt)} · {status.label}
        </span>
      </p>
      {status.detail && <p className="pl-3 text-[11px]/4 text-muted">{status.detail}</p>}
    </div>
  );
}
