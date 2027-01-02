import { ChevronRight } from "lucide-react";
import { useTranslation } from "react-i18next";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { toolIcon } from "@/components/task-list/tool-rows";
import type { ActivityChain } from "./activity-chains";

const visibleKinds = 4;

/** One row standing in for the folded steps of a chain; it stays put as their way back. */
export function ActivitySummary({
  chain,
  onToggle,
}: {
  chain: ActivityChain;
  onToggle: (id: string) => void;
}) {
  useTranslation();
  const steps = t("chat:activity.steps", { count: chain.steps });
  const failed = chain.failed ? t("chat:activity.failed", { count: chain.failed }) : undefined;
  return (
    <div className="-mx-2 text-sm/5 text-subtle" data-activity-summary={chain.id}>
      <Button
        variant="ghost-muted"
        size="menu-item"
        aria-expanded={chain.open}
        title={chain.kinds.map(({ name, count }) => `${name} ${count}`).join(" · ")}
        onClick={() => onToggle(chain.id)}
      >
        <ChevronRight
          size={14}
          aria-hidden="true"
          className={cn(
            "transition-transform duration-(--eta-duration-fast) ease-(--eta-ease-out) motion-reduce:transition-none",
            chain.open && "rotate-90",
          )}
        />
        <span className="shrink-0 tabular-nums">{steps}</span>
        <span
          aria-hidden="true"
          className="flex min-w-0 items-center gap-2.5 overflow-hidden pl-1.5 text-muted tabular-nums"
        >
          {chain.kinds.slice(0, visibleKinds).map(({ name, count }) => {
            const Icon = toolIcon(name);
            return (
              <span key={name} className="inline-flex shrink-0 items-center gap-1">
                <Icon size={12} />
                {count}
              </span>
            );
          })}
        </span>
        {failed && (
          <span className="ml-1 shrink-0 rounded-full bg-danger-tint-50 px-1.5 py-px text-[11px] font-medium text-danger-text-700">
            {failed}
          </span>
        )}
      </Button>
    </div>
  );
}
