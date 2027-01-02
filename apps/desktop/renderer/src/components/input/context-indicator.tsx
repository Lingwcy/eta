import { useTranslation } from "react-i18next";
import { t } from "@/i18n";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { ContextIndicatorProps } from "./types";

/**
 * 上下文窗口用量指示器组件：
 * 采用环形 SVG 进度圈配合百分比数值展示 Token 消耗量，放置在模型选择器的左侧。
 */
export function ContextIndicator({
  percentage = 0,
  hideText = false,
  className,
  onClick,
}: ContextIndicatorProps) {
  useTranslation();
  // 将百分比严格限制在 0 至 100 之间
  const clampedPercentage = Math.min(100, Math.max(0, percentage));
  const radius = 6;
  const circumference = 2 * Math.PI * radius;
  const strokeDashoffset = circumference - (clampedPercentage / 100) * circumference;
  const ringTone =
    clampedPercentage >= 90
      ? "text-danger-text-500"
      : clampedPercentage >= 75
        ? "text-warning-text-500"
        : "text-strong";

  return (
    <Button
      type="button"
      onClick={onClick}
      variant="ghost-muted"
      size="compact"
      className={className}
      title={t("chat:contextIndicator.contextWindowUsage", {
        clampedPercentage: clampedPercentage,
      })}
      aria-label={t("chat:contextIndicator.contextWindowUsage", {
        clampedPercentage: clampedPercentage,
      })}
    >
      <svg className="size-3.5 shrink-0 -rotate-90" viewBox="0 0 16 16" aria-hidden="true">
        <circle
          cx="8"
          cy="8"
          r={radius}
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          className="text-contrast/15"
        />
        <circle
          cx="8"
          cy="8"
          r={radius}
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeDasharray={circumference}
          strokeDashoffset={strokeDashoffset}
          strokeLinecap="round"
          className={cn(
            "transition-[stroke-dashoffset,color] duration-(--eta-duration-normal) motion-reduce:transition-none",
            ringTone,
          )}
        />
      </svg>
      {!hideText && <span className="tabular-nums font-medium">{clampedPercentage}%</span>}
    </Button>
  );
}
