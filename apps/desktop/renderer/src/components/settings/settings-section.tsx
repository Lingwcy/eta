import type { ReactNode } from "react";
import { Card } from "@/components/ui/card";

export function SettingsSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-8 first:mt-0">
      <h3 className="mb-2.5 text-sm font-medium text-heading">{title}</h3>
      <Card>{children}</Card>
    </section>
  );
}
export function SettingsRow({
  icon,
  title,
  description,
  children,
}: {
  icon?: ReactNode;
  title: string;
  description?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2.5 py-2.5 min-[901px]:flex-nowrap">
      <div className="flex min-w-0 flex-1 items-center gap-3">
        {icon && (
          <div className="grid size-8 shrink-0 place-items-center rounded-lg border border-border/60 bg-surface-subtle text-muted">
            {icon}
          </div>
        )}
        <div className="min-w-0 flex-1">
          <p className="text-[13px] font-medium break-words text-heading">{title}</p>
          {description && (
            <div className="mt-0.5 text-xs/4 break-words text-subtle">{description}</div>
          )}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-2.5">{children}</div>
    </div>
  );
}
