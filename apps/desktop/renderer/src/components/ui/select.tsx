import { Select as BaseSelect } from "@base-ui/react/select";
import { Check, ChevronDown } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { withRippleHandlers } from "./ripple";

interface SelectProps<T extends string> {
  value: T;
  options: ReadonlyArray<{ value: T; label: string; icon?: ReactNode }>;
  onValueChange: (value: T) => void;
  placeholder?: string;
  disabled?: boolean;
  size?: "default" | "compact";
  variant?: "default" | "menu";
  label?: string;
  panelTitle?: string;
  popupSizing?: "trigger" | "content";
  className?: string;
}

export function Select<T extends string>({
  value,
  options,
  onValueChange,
  placeholder,
  disabled,
  size = "default",
  variant = "default",
  label,
  panelTitle,
  popupSizing = "trigger",
  className,
}: SelectProps<T>) {
  const triggerRipple = withRippleHandlers("subtle", {});
  const itemRipple = withRippleHandlers("subtle", {});
  return (
    <BaseSelect.Root
      value={value}
      items={options}
      onValueChange={(next) => {
        if (next !== null) onValueChange(next);
      }}
      disabled={disabled}
    >
      <BaseSelect.Trigger
        aria-label={label}
        className={cn(
          "group/select eta-press-motion relative flex w-full min-w-0 cursor-pointer items-center justify-between gap-2 rounded-lg border border-border bg-surface px-3 py-2 text-left text-sm text-heading outline-none hover:border-border-strong hover:bg-contrast/[0.03] focus-visible:ring-2 focus-visible:ring-focus-ring-400 disabled:opacity-50",
          size === "compact" && "w-auto rounded-[10px] px-3 py-1 text-[13px]",
          variant === "menu" && "bg-panel hover:bg-surface-subtle",
          className,
        )}
        {...triggerRipple}
      >
        <span className="flex min-w-0 items-center gap-2">
          {options.find((option) => option.value === value)?.icon}
          <BaseSelect.Value placeholder={placeholder} className="truncate" />
        </span>
        <BaseSelect.Icon className="transition-transform duration-(--eta-duration-normal) ease-(--eta-ease-out) group-data-[popup-open]/select:rotate-180 motion-reduce:transition-none">
          <ChevronDown size={15} />
        </BaseSelect.Icon>
      </BaseSelect.Trigger>
      <BaseSelect.Portal>
        <BaseSelect.Positioner
          sideOffset={5}
          alignItemWithTrigger={false}
          align={variant === "menu" ? "end" : "start"}
          className="z-50 outline-none"
        >
          <BaseSelect.Popup
            className={cn(
              "origin-(--transform-origin) overflow-y-auto p-1 outline-none transition-[opacity,scale,translate] duration-(--eta-duration-normal) ease-(--eta-ease-out) motion-safe:data-starting-style:translate-y-1 motion-safe:data-starting-style:scale-[0.96] data-starting-style:opacity-0 data-ending-style:duration-(--eta-duration-exit) data-ending-style:ease-(--eta-ease-in) motion-safe:data-ending-style:scale-[0.97] data-ending-style:opacity-0 motion-reduce:duration-(--eta-duration-fast)",
              popupSizing === "content"
                ? "max-h-[min(240px,var(--available-height))] w-max min-w-40 max-w-[calc(100vw-32px)]"
                : "max-h-[min(360px,var(--available-height))] min-w-(--anchor-width)",
              variant === "menu"
                ? "min-w-40 rounded-[10px] border border-contrast/12 bg-raised/95 text-xs font-normal text-heading shadow-popup backdrop-blur-xl select-none"
                : "rounded-xl border border-border bg-surface shadow-lg",
            )}
          >
            <BaseSelect.Group>
              {panelTitle && (
                <BaseSelect.GroupLabel className="mx-1.5 mb-1 border-b border-contrast/10 px-0.5 py-1.5 text-xs text-subtle">
                  {panelTitle}
                </BaseSelect.GroupLabel>
              )}
              {options.map((option) => (
                <BaseSelect.Item
                  key={option.value}
                  value={option.value}
                  className={
                    variant === "menu"
                      ? "relative flex h-[26px] cursor-default items-center gap-1.5 rounded-[5px] px-2 outline-none transition-colors duration-(--eta-duration-fast) ease-(--eta-ease-in-out) data-highlighted:bg-menu-selected data-highlighted:text-white"
                      : "relative flex cursor-pointer items-center gap-2 rounded-md px-2 py-2 text-sm text-strong outline-none transition-colors duration-(--eta-duration-fast) ease-(--eta-ease-in-out) data-highlighted:bg-contrast/7"
                  }
                  {...itemRipple}
                >
                  <BaseSelect.ItemIndicator
                    keepMounted={variant === "menu"}
                    className={({ selected }) => cn("w-4 shrink-0", !selected && "invisible")}
                  >
                    <Check size={14} />
                  </BaseSelect.ItemIndicator>
                  {option.icon}
                  <BaseSelect.ItemText>{option.label}</BaseSelect.ItemText>
                </BaseSelect.Item>
              ))}
            </BaseSelect.Group>
          </BaseSelect.Popup>
        </BaseSelect.Positioner>
      </BaseSelect.Portal>
    </BaseSelect.Root>
  );
}
