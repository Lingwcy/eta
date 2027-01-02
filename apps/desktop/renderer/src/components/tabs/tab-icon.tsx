import { useTranslation } from "react-i18next";
import { t } from "@/i18n";
import { AlertCircle, Blocks, Cpu, Globe2, MessageCircle, Settings2 } from "lucide-react";
import type { TabPresentation } from "@/agent/tab-presentations";

export function TabIcon({ item }: { item: TabPresentation }) {
  useTranslation();
  if (item.running)
    return (
      <span
        className="inline-flex size-4 shrink-0 items-center justify-center"
        aria-label={t("navigation:tabIcon.running")}
      >
        <span className="relative inline-flex size-2 items-center justify-center">
          <span
            aria-hidden="true"
            className="absolute inset-0 rounded-full bg-brand/60 motion-safe:animate-[eta-pulse-ring_1.8s_cubic-bezier(0,0,0.2,1)_infinite] motion-reduce:hidden"
          />
          <span aria-hidden="true" className="relative size-2 rounded-full bg-brand" />
        </span>
      </span>
    );
  if (item.unread === "failed")
    return (
      <span
        role="img"
        data-tab-unread="failed"
        className="inline-flex size-4 shrink-0 items-center justify-center text-danger-text-600 group-data-highlighted:text-white"
        aria-label={t("navigation:tabIcon.failed")}
        title={t("navigation:tabIcon.failed")}
      >
        <AlertCircle size={14} aria-hidden="true" />
      </span>
    );
  if (item.unread === "completed")
    return (
      <span
        role="img"
        data-tab-unread="completed"
        className="inline-flex size-4 shrink-0 items-center justify-center"
        aria-label={t("navigation:tabIcon.unread")}
        title={t("navigation:tabIcon.unread")}
      >
        <span
          aria-hidden="true"
          className="size-1.5 rounded-full bg-info-text-500 group-data-highlighted:bg-white forced-colors:bg-[Highlight]"
        />
      </span>
    );
  if (item.kind === "browser" && item.favicon)
    return (
      <span className="inline-flex size-4 shrink-0 items-center justify-center">
        <img
          src={item.favicon}
          alt=""
          referrerPolicy="no-referrer"
          draggable={false}
          className="size-3.5 shrink-0 rounded-sm"
        />
      </span>
    );
  const Icon =
    item.kind === "settings"
      ? Settings2
      : item.kind === "compute"
        ? Cpu
        : item.kind === "plugins"
          ? Blocks
          : item.kind === "browser"
            ? Globe2
            : MessageCircle;
  return (
    <span className="inline-flex size-4 shrink-0 items-center justify-center">
      <Icon size={15} className="shrink-0" aria-hidden="true" />
    </span>
  );
}
