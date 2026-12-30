import { useContext, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { t } from "@/i18n";
import type { ThreadActivityBadge, ThreadActivityDetail } from "@/agent/thread-activity";
import { RunningAnimation } from "@/components/ui/running-indicator";
import { cn } from "@/lib/utils";
import { ThreadActivityGlyph } from "./thread-activity-icons";

const DEFAULT_DETAIL: ThreadActivityDetail = { badge: "thinking" };
/** Minimum dwell between consecutive icon swaps so rapid tool bursts stay below 3 Hz (WCAG 2.3.1). */
const MIN_SWAP_INTERVAL_MS = 340;
/** Brief grace hold before stepping back from a tool glyph to thinking between back-to-back calls. */
const TOOL_RETURN_GRACE_MS = 220;
const EXIT_CLEANUP_MS = 230;

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/**
 * Dynamic dual-arc activity ring with a vertically rolling center glyph showing what a running
 * thread is doing right now. Pauses when hidden via RunningAnimation and respects reduced motion.
 */
export function ThreadActivityIndicator({
  activity,
  active,
}: {
  activity?: ThreadActivityDetail;
  active?: boolean;
}) {
  useTranslation();
  const visible = useContext(RunningAnimation);
  const animating = active ?? visible;
  const detail = activity ?? DEFAULT_DETAIL;
  const targetBadge = detail.badge;

  const [state, setState] = useState<{
    shown: ThreadActivityBadge;
    exiting: ThreadActivityBadge | null;
    enterId: number;
    exitId: number;
    swapped: boolean;
  }>(() => ({
    shown: targetBadge,
    exiting: null,
    enterId: 0,
    exitId: 0,
    swapped: false,
  }));

  const lastSwapAtRef = useRef(0);
  const dwellTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const exitTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    if (dwellTimerRef.current !== undefined) {
      clearTimeout(dwellTimerRef.current);
      dwellTimerRef.current = undefined;
    }
    if (targetBadge === state.shown) return;

    const commitSwap = () => {
      lastSwapAtRef.current = Date.now();
      const animateSwap = animating && !prefersReducedMotion();
      if (exitTimerRef.current !== undefined) {
        clearTimeout(exitTimerRef.current);
        exitTimerRef.current = undefined;
      }
      setState((current) => {
        if (current.shown === targetBadge) return current;
        return {
          shown: targetBadge,
          exiting: animateSwap ? current.shown : null,
          enterId: current.enterId + 1,
          exitId: current.exitId + 1,
          swapped: true,
        };
      });
      if (animateSwap) {
        exitTimerRef.current = setTimeout(() => {
          exitTimerRef.current = undefined;
          setState((current) => (current.exiting ? { ...current, exiting: null } : current));
        }, EXIT_CLEANUP_MS);
      }
    };

    const elapsed = Date.now() - lastSwapAtRef.current;
    const minWait = Math.max(0, MIN_SWAP_INTERVAL_MS - elapsed);
    const graceWait =
      animating && targetBadge === "thinking" && state.shown !== "thinking"
        ? TOOL_RETURN_GRACE_MS
        : 0;
    const delay = animating ? Math.max(minWait, graceWait) : 0;

    if (delay === 0) {
      commitSwap();
      return;
    }
    dwellTimerRef.current = setTimeout(() => {
      dwellTimerRef.current = undefined;
      commitSwap();
    }, delay);

    return () => {
      if (dwellTimerRef.current !== undefined) {
        clearTimeout(dwellTimerRef.current);
        dwellTimerRef.current = undefined;
      }
    };
  }, [targetBadge, state.shown, animating]);

  useEffect(
    () => () => {
      if (dwellTimerRef.current !== undefined) clearTimeout(dwellTimerRef.current);
      if (exitTimerRef.current !== undefined) clearTimeout(exitTimerRef.current);
    },
    [],
  );

  const label = t(`navigation:threadActivity.${detail.badge}`);
  const tooltip = detail.summary ? `${label} · ${detail.summary}` : label;
  const warning = state.shown === "approval" || state.shown === "question";

  return (
    <span
      role="img"
      aria-label={tooltip}
      title={tooltip}
      data-activity-badge={state.shown}
      data-active={animating ? "true" : "false"}
      className={cn(
        "eta-activity-badge relative inline-flex shrink-0 items-center justify-center rounded-full bg-contrast/[0.045]",
        warning ? "text-warning-text-500" : "text-heading",
      )}
    >
      <svg
        viewBox="0 0 24 24"
        aria-hidden="true"
        data-active={animating ? "true" : "false"}
        data-tone={warning ? "warning" : "default"}
        className="eta-activity-ring-svg"
      >
        <circle
          cx="12"
          cy="12"
          r="10.25"
          fill="none"
          stroke="currentColor"
          strokeOpacity={warning ? 0.24 : 0.14}
          strokeWidth="1.5"
        />
        <g className="eta-activity-orbit">
          <circle
            cx="12"
            cy="12"
            r="10.25"
            fill="none"
            stroke="currentColor"
            strokeOpacity={warning ? 0.45 : 0.34}
            strokeWidth="1.65"
            strokeLinecap="round"
            strokeDasharray="16 49"
          />
          <g className="eta-activity-whip">
            <circle
              cx="12"
              cy="12"
              r="10.25"
              fill="none"
              stroke="currentColor"
              strokeOpacity={warning ? 0.96 : 0.88}
              strokeWidth="1.75"
              strokeLinecap="round"
              strokeDasharray="15 50"
            />
          </g>
        </g>
      </svg>
      {animating && state.swapped && (
        <span
          key={`pulse:${state.enterId}`}
          aria-hidden="true"
          className="eta-activity-ring-pulse"
        />
      )}
      <span
        aria-hidden="true"
        className="relative flex size-4 items-center justify-center overflow-hidden rounded-full"
      >
        {animating && state.exiting && (
          <span
            key={`exit:${state.exitId}:${state.exiting}`}
            className="eta-activity-icon-slot eta-activity-icon-exit pointer-events-none absolute inset-0 flex items-center justify-center"
          >
            <ThreadActivityGlyph badge={state.exiting} active={false} />
          </span>
        )}
        <span
          key={`enter:${state.enterId}:${state.shown}`}
          className={cn(
            "eta-activity-icon-slot relative flex items-center justify-center",
            state.swapped && animating && "eta-activity-icon-enter",
          )}
        >
          <ThreadActivityGlyph badge={state.shown} active={animating} />
        </span>
      </span>
      <span className="sr-only">{t("common:runningIndicator.running")}</span>
    </span>
  );
}
