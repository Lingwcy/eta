import type { ComponentProps, ReactNode } from "react";
import { Menu } from "@base-ui/react/menu";
import { MoreHorizontal } from "lucide-react";
import type { ComputeAccelerator, ComputeSession } from "@eta/compute/types";
import { t } from "@/i18n";
import { Button } from "@/components/ui/button";
import { menuPopupStyle } from "@/components/ui/context-menu";
import { Select } from "@/components/ui/select";
import { cn } from "@/lib/utils";

/** Compact runtime picker shared by the ports, plugins and console sections. */
export function RuntimeSelect({
  sessions,
  value,
  onChange,
}: {
  sessions: readonly ComputeSession[];
  value: string;
  onChange: (name: string) => void;
}) {
  const options = sessions.length
    ? sessions.map((session) => ({ value: session.name, label: session.name }))
    : [{ value: "", label: t("compute:runtime.none") }];
  return (
    <Select
      value={sessions.length ? value : ""}
      options={options}
      size="compact"
      variant="menu"
      popupSizing="content"
      label={t("compute:section.runtimes")}
      disabled={!sessions.length}
      onValueChange={onChange}
    />
  );
}

/** Keeps a picked runtime valid as sessions come and go. */
export function pickRuntime(
  sessions: readonly ComputeSession[],
  current: string,
  preferred?: string,
) {
  if (preferred && sessions.some((session) => session.name === preferred)) return preferred;
  if (sessions.some((session) => session.name === current)) return current;
  return sessions[0]?.name ?? "";
}

/** Monospace Python editor used by the plugin dialog and the console. */
export function CodeEditor(props: Omit<ComponentProps<"textarea">, "className">) {
  return (
    <textarea
      spellCheck={false}
      {...props}
      className="block w-full resize-y rounded-lg border border-border bg-surface px-3 py-2 font-mono text-xs/5 text-heading outline-none placeholder:text-subtle focus:border-border-control focus:ring-2 focus:ring-border"
    />
  );
}

export type StatusTone = "success" | "danger" | "neutral";

export function StatusDot({ tone, label }: { tone: StatusTone; label?: string }) {
  return (
    <span
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      title={label}
      className={cn(
        "size-1.5 shrink-0 rounded-full",
        tone === "success" && "bg-success-text-500",
        tone === "danger" && "bg-danger-fill-500",
        tone === "neutral" && "bg-subtle/50",
      )}
    />
  );
}

/** The `…` row menu used by accounts, runtimes and plugins; items are ContextMenuItem. */
export function ActionMenu({
  label,
  disabled,
  children,
}: {
  label: string;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <Menu.Root>
      <Menu.Trigger
        disabled={disabled}
        render={<Button variant="ghost-muted" size="icon-xs" aria-label={label} title={label} />}
      >
        <MoreHorizontal size={15} />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner
          side="bottom"
          align="end"
          sideOffset={4}
          collisionPadding={8}
          className="z-50"
        >
          <Menu.Popup className={cn(menuPopupStyle, "min-w-40")}>{children}</Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

export function formatAccelerator(accelerator: ComputeAccelerator): string {
  const base =
    accelerator.kind === "cpu" ? "CPU" : (accelerator.variant ?? accelerator.kind.toUpperCase());
  const counted =
    accelerator.gpuCount && accelerator.gpuCount > 1 ? `${base} ×${accelerator.gpuCount}` : base;
  return accelerator.highMem ? `${counted} · ${t("compute:launch.highMem")}` : counted;
}

export function formatElapsed(startedAt: number | undefined): string | null {
  if (!startedAt) return null;
  const minutes = Math.max(0, Math.floor((Date.now() - startedAt) / 60_000));
  if (minutes < 60) return `${minutes}m`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

export function formatNumber(value: number | null | undefined, digits = 2): string | null {
  return value === null || value === undefined || !Number.isFinite(value)
    ? null
    : value.toFixed(digits);
}
