import { useTranslation } from "react-i18next";
import { t } from "@/i18n";
import { AlertCircle, Blocks, Cpu, Globe2, MessageCircle, Settings2 } from "lucide-react";
import type { TabPresentation } from "@/agent/tab-presentations";

export function TabIcon({ item }: { item: TabPresentation }) {
  useTranslation();
  if (item.running)
    return (
      <span
        className="relative inline-flex size-2 shrink-0 items-center justify-center"
        aria-label={t("navigation:tabIcon.running")}
      >
        <span
          aria-hidden="true"
          className="absolute inset-0 rounded-full bg-brand/60 motion-safe:animate-[eta-pulse-ring_1.8s_cubic-bezier(0,0,0.2,1)_infinite] motion-reduce:hidden"
        />
        <span aria-hidden="true" className="relative size-2 rounded-full bg-brand" />
      </span>
    );
  if (item.unread === "failed")
    return (
      <span
        role="img"
        data-tab-unread="failed"
        className="inline-flex shrink-0 items-center justify-center text-danger-text-600"
        aria-label={t("navigation:tabIcon.failed")}
        title={t("navigation:tabIcon.failed")}
      >
        <AlertCircle size={15} aria-hidden="true" />
      </span>
    );
  if (item.unread === "completed")
    return (
      <span
        role="img"
        data-tab-unread="completed"
        className="inline-flex size-2 shrink-0 items-center justify-center rounded-full bg-info-text-600 forced-colors:bg-[Highlight]"
        aria-label={t("navigation:tabIcon.unread")}
        title={t("navigation:tabIcon.unread")}
      />
    );
  if (item.kind === "browser" && item.favicon)
    return (
      <img
        src={item.favicon}
        alt=""
        referrerPolicy="no-referrer"
        draggable={false}
        className="size-4 shrink-0 rounded-sm"
      />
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
  return <Icon size={17} className="shrink-0" aria-hidden="true" />;
}
