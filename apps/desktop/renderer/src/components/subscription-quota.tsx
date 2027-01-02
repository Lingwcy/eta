import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { QuotaWindow } from "@eta/core/shared/subscription-quota";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import { useSubscriptionQuota } from "@/agent/use-subscription-quota";
import { currentFormatLocale, t } from "@/i18n";

export function quotaWindowName(window: QuotaWindow) {
  const minutes = window.windowMinutes;
  if (minutes !== undefined && minutes > 0 && minutes % 1440 === 0)
    return t("settings:subscriptionQuota.days", { count: minutes / 1440 });
  if (minutes !== undefined && minutes > 0 && minutes % 60 === 0)
    return t("settings:subscriptionQuota.hours", { count: minutes / 60 });
  if (minutes !== undefined && minutes > 0)
    return t("settings:subscriptionQuota.minutes", { count: minutes });
  switch (window.id) {
    case "primary":
      return t("settings:subscriptionQuota.primary");
    case "secondary":
      return t("settings:subscriptionQuota.secondary");
    case "chat":
      return t("settings:subscriptionQuota.chat");
    case "completions":
      return t("settings:subscriptionQuota.completions");
    case "premium_interactions":
      return t("settings:subscriptionQuota.premium");
    default:
      return window.name;
  }
}

export function quotaRemainingText(window: QuotaWindow) {
  if (window.unlimited) return t("settings:subscriptionQuota.unlimited");
  const format = new Intl.NumberFormat(currentFormatLocale(), { maximumFractionDigits: 1 });
  if (window.remaining !== undefined) {
    const total = window.total === undefined ? "" : " / " + format.format(window.total);
    return t("settings:subscriptionQuota.remaining", {
      value: format.format(window.remaining) + total,
    });
  }
  if (window.usedPercent !== undefined)
    return t("settings:subscriptionQuota.remaining", {
      value: format.format(Math.max(0, 100 - window.usedPercent)) + "%",
    });
  return t("settings:subscriptionQuota.unknown");
}

export function quotaResetText(timestamp: number, now: number) {
  const minutes = (timestamp - now) / 60_000;
  if (minutes <= 0) return t("settings:subscriptionQuota.resetDue");
  const unit = minutes >= 1440 ? "day" : minutes >= 60 ? "hour" : "minute";
  const value = minutes / (unit === "day" ? 1440 : unit === "hour" ? 60 : 1);
  const time = new Intl.RelativeTimeFormat(currentFormatLocale(), { numeric: "always" }).format(
    Math.max(0.1, Math.round(value * 10) / 10),
    unit,
  );
  return t("settings:subscriptionQuota.resets", { time });
}

export function quotaWindowFraction(window: QuotaWindow) {
  if (window.unlimited) return 1;
  if (window.remaining !== undefined && window.total !== undefined && window.total > 0)
    return Math.max(0, Math.min(1, window.remaining / window.total));
  if (window.usedPercent !== undefined)
    return Math.max(0, Math.min(1, 1 - window.usedPercent / 100));
  return undefined;
}

export function groupQuotaWindows(
  windows: readonly QuotaWindow[],
): { group?: string; windows: QuotaWindow[] }[] {
  const groups: { group?: string; windows: QuotaWindow[] }[] = [];
  const indexByGroup = new Map<string, number>();
  for (const win of windows) {
    const key = win.group ?? "";
    const existingIndex = indexByGroup.get(key);
    if (existingIndex === undefined) {
      indexByGroup.set(key, groups.length);
      groups.push({ ...(win.group ? { group: win.group } : {}), windows: [win] });
    } else {
      groups[existingIndex]!.windows.push(win);
    }
  }
  return groups;
}

/** Pick the active model family's group for the compact 18px sidebar ring when quotas are grouped. */
export function selectRingWindows(
  windows: readonly QuotaWindow[],
  modelId?: string,
): QuotaWindow[] {
  const grouped = groupQuotaWindows(windows);
  if (grouped.length <= 1) return [...windows];
  const lower = (modelId ?? "").toLowerCase();
  if (lower) {
    const isClaudeOrGpt = /claude|gpt|codex|o[134](?:$|[-_.])/.test(lower);
    const isGemini = /gemini/.test(lower);
    const matched = grouped.find(({ group }) => {
      const g = (group ?? "").toLowerCase();
      if (isClaudeOrGpt && /claude|gpt|codex/.test(g)) return true;
      if (isGemini && /gemini/.test(g)) return true;
      return false;
    });
    if (matched) return matched.windows;
  }
  return grouped[0]!.windows;
}

const colors = ["text-success-text-500", "text-info-text-500", "text-warning-text-500"];
const dotColors = ["bg-success-text-500", "bg-info-text-500", "bg-warning-text-500"];

/** Each window owns a fixed arc; its filled fraction represents the remaining allowance. */
export function QuotaRing({
  windows,
  loading,
  error,
}: {
  windows: readonly QuotaWindow[];
  loading: boolean;
  error: boolean;
}) {
  const segments = windows.length || 1;
  const span = 1 / segments - (segments > 1 ? 0.055 : 0);
  return (
    <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
      {(windows.length ? windows : [undefined]).map((window, index) => {
        const value = window && quotaWindowFraction(window);
        const offset = -(index / segments + (segments > 1 ? 0.0275 : 0));
        const arc = {
          cx: 10,
          cy: 10,
          r: 8,
          pathLength: 1,
          strokeWidth: 2,
          transform: "rotate(-90 10 10)",
          strokeDashoffset: offset,
        };
        return (
          <g key={window?.id ?? "empty"}>
            <circle
              {...arc}
              stroke="currentColor"
              className="text-faint"
              strokeDasharray={span + " " + (1 - span)}
            />
            {value !== undefined && value > 0 && (
              <circle
                {...arc}
                stroke="currentColor"
                className={colors[index % colors.length]}
                strokeDasharray={span * value + " " + (1 - span * value)}
              />
            )}
          </g>
        );
      })}
      {!windows.length && (
        <text
          x="10"
          y="10"
          dominantBaseline="central"
          textAnchor="middle"
          fill="currentColor"
          fontSize="10"
        >
          {loading ? "…" : error ? "!" : "?"}
        </text>
      )}
    </svg>
  );
}

export function SubscriptionQuota({
  providerId,
  connectionId,
  modelId,
  fallback,
  autoRefresh = false,
}: {
  providerId: string;
  connectionId: string;
  modelId?: string;
  fallback?: ReactNode;
  autoRefresh?: boolean;
}) {
  useTranslation();
  const { quota, loading, failed, refresh } = useSubscriptionQuota(
    providerId,
    connectionId,
    autoRefresh,
  );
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
  if (quota === null) return fallback ?? null;
  const error = failed || quota?.status === "error";
  const cooldown = retryAt !== undefined && retryAt > now;
  const windows = quota?.windows ?? [];
  const ringWindows = selectRingWindows(windows, modelId);
  const groups = groupQuotaWindows(windows);
  return (
    <Tooltip
      content={
        <div className="flex flex-col gap-1.5">
          {groups.map((section, sectionIndex) => (
            <div key={section.group ?? sectionIndex} className="flex flex-col gap-1">
              {section.group && (
                <span className="text-[10.5px] font-medium text-subtle">{section.group}</span>
              )}
              <div className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-baseline gap-x-3 gap-y-1 font-normal tabular-nums">
                {section.windows.map((window, index) => (
                  <div key={window.id} className="contents">
                    <span className="flex items-center gap-1.5 text-subtle">
                      <span
                        aria-hidden="true"
                        className={`size-1.5 shrink-0 rounded-full ${dotColors[index % dotColors.length]}`}
                      />
                      <span className="truncate">{quotaWindowName(window)}</span>
                    </span>
                    <span className="text-right font-medium text-heading">
                      {quotaRemainingText(window)}
                    </span>
                    <span className="text-right text-subtle">
                      {window.resetsAt !== undefined ? quotaResetText(window.resetsAt, now) : ""}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ))}
          {loading && !windows.length && <span>{t("settings:subscriptionQuota.loading")}</span>}
          {error && (
            <span>
              {t(
                quota?.error === "unauthorized"
                  ? "settings:subscriptionQuota.authFailed"
                  : "settings:subscriptionQuota.failed",
              )}
            </span>
          )}
          {error && quota?.readAt !== undefined && (
            <span className="font-normal text-subtle tabular-nums">
              {t("settings:subscriptionQuota.lastUpdated", {
                time: new Intl.DateTimeFormat(currentFormatLocale(), {
                  dateStyle: "medium",
                  timeStyle: "short",
                }).format(quota.readAt),
              })}
            </span>
          )}
          {!loading && !error && !windows.length && (
            <span>{t("settings:subscriptionQuota.unknown")}</span>
          )}
        </div>
      }
    >
      <Button
        variant="ghost-muted"
        size="icon-sm"
        aria-label={t("settings:subscriptionQuota.label")}
        aria-disabled={loading || cooldown}
        aria-busy={loading}
        onPointerEnter={() => setNow(Date.now())}
        onFocus={() => setNow(Date.now())}
        onClick={() => {
          if (!loading && !cooldown) refresh();
        }}
      >
        <QuotaRing windows={ringWindows} loading={loading} error={error} />
      </Button>
    </Tooltip>
  );
}
