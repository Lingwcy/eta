import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button as BaseButton } from "@base-ui/react/button";
import { ChevronLeft, RefreshCw } from "lucide-react";
import type { QuotaWindow } from "@eta/core/shared/subscription-quota";
import { ScrollArea } from "@/components/ui/scroll-area";
import { useSubscriptionQuota } from "@/agent/use-subscription-quota";
import {
  groupQuotaWindows,
  quotaRemainingText,
  quotaResetText,
  quotaWindowFraction,
  quotaWindowName,
} from "@/components/subscription-quota";
import { cn } from "@/lib/utils";
import { currentFormatLocale, t } from "@/i18n";

function UsageRing({ window }: { window: QuotaWindow }) {
  const value = quotaWindowFraction(window);
  const strokeColor =
    value === undefined
      ? "text-faint"
      : value <= 0
        ? "text-danger-text-600"
        : value <= 0.2
          ? "text-warning-text-500"
          : "text-success-text-500";
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
      className="shrink-0"
    >
      <circle
        cx="10"
        cy="10"
        r="7.5"
        stroke="currentColor"
        strokeWidth="2.2"
        className="text-faint"
      />
      {value !== undefined && value > 0 && (
        <circle
          cx="10"
          cy="10"
          r="7.5"
          pathLength="1"
          stroke="currentColor"
          strokeWidth="2.2"
          strokeLinecap="round"
          transform="rotate(-90 10 10)"
          strokeDasharray={`${value} ${1 - value}`}
          className={strokeColor}
        />
      )}
    </svg>
  );
}

/** Compact grouped quota view shown from the ModelPicker "View Usage" entry. */
export function HarnessUsagePanel({
  providerId,
  connectionId,
  onBack,
}: {
  providerId: string;
  connectionId: string;
  onBack: () => void;
}) {
  useTranslation();
  const { quota, loading, failed, refresh } = useSubscriptionQuota(providerId, connectionId, false);
  const [now, setNow] = useState(() => Date.now());
  const retryAt = quota?.retryAt;
  useEffect(() => {
    setNow(Date.now());
    if (retryAt === undefined || retryAt <= Date.now()) return;
    const timeout = setTimeout(
      () => setNow(Date.now()),
      Math.min(retryAt - Date.now(), 2_147_483_647),
    );
    return () => clearTimeout(timeout);
  }, [retryAt]);

  const error = failed || quota?.status === "error";
  const cooldown = retryAt !== undefined && retryAt > now;
  const windows = quota?.windows ?? [];
  const groups = groupQuotaWindows(windows);

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col pl-1.5">
      <div className="flex h-8 shrink-0 items-center justify-between gap-1 pr-1 pl-0.5">
        <BaseButton
          aria-label={t("chat:modelPicker.backToModels")}
          onClick={onBack}
          className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-[7px] px-1.5 text-xs font-medium text-foreground outline-none hover:bg-surface-soft focus-visible:ring-2 focus-visible:ring-focus-ring-400"
        >
          <ChevronLeft size={14} aria-hidden="true" className="text-subtle" />
          <span>{t("chat:modelPicker.usage")}</span>
        </BaseButton>
        <BaseButton
          aria-label={t("chat:modelPicker.refreshUsage")}
          title={t("chat:modelPicker.refreshUsage")}
          disabled={loading || cooldown}
          onClick={() => {
            if (!loading && !cooldown) refresh();
          }}
          className="inline-flex size-7 cursor-pointer items-center justify-center rounded-[7px] text-subtle outline-none hover:bg-surface-soft hover:text-foreground focus-visible:ring-2 focus-visible:ring-focus-ring-400 disabled:cursor-default disabled:opacity-40"
        >
          <RefreshCw size={13} aria-hidden="true" className={cn(loading && "animate-spin")} />
        </BaseButton>
      </div>
      <ScrollArea className="min-h-0 flex-1">
        <div className="space-y-3 px-1.5 pt-1 pb-2">
          {loading && !windows.length && (
            <p className="py-8 text-center text-xs text-subtle">
              {t("settings:subscriptionQuota.loading")}
            </p>
          )}
          {groups.map((section, sectionIndex) => (
            <div key={section.group ?? sectionIndex} className="space-y-1.5">
              {section.group && (
                <p className="text-xs font-medium text-foreground">{section.group}</p>
              )}
              <div className="space-y-1.5">
                {section.windows.map((win) => (
                  <div
                    key={win.id}
                    className="flex items-center justify-between gap-2 rounded-[7px] px-1 py-0.5"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-xs text-foreground">{quotaWindowName(win)}</p>
                      {win.resetsAt !== undefined && (
                        <p className="truncate text-[11px] text-subtle">
                          {quotaResetText(win.resetsAt, now)}
                        </p>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <span className="text-xs tabular-nums text-subtle">
                        {quotaRemainingText(win)}
                      </span>
                      <UsageRing window={win} />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ))}
          {error && (
            <div className="space-y-0.5 py-2 text-center text-xs text-subtle">
              <p>
                {t(
                  quota?.error === "unauthorized"
                    ? "settings:subscriptionQuota.authFailed"
                    : "settings:subscriptionQuota.failed",
                )}
              </p>
              {quota?.readAt !== undefined && (
                <p className="text-[11px] text-disabled">
                  {t("settings:subscriptionQuota.lastUpdated", {
                    time: new Intl.DateTimeFormat(currentFormatLocale(), {
                      dateStyle: "medium",
                      timeStyle: "short",
                    }).format(quota.readAt),
                  })}
                </p>
              )}
            </div>
          )}
          {!loading && !error && !windows.length && (
            <p className="py-8 text-center text-xs text-subtle">
              {t("settings:subscriptionQuota.unknown")}
            </p>
          )}
        </div>
      </ScrollArea>
    </div>
  );
}
