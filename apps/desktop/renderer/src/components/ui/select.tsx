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
          size === "compact" && "h-7 w-auto rounded-lg px-2.5 py-0 text-xs",
          variant === "menu" &&
            "border-transparent bg-contrast/[0.055] hover:border-transparent hover:bg-contrast/[0.09]",
          className,
        )}
        {...triggerRipple}
      >
        <span className="flex min-w-0 items-center gap-1.5">
          {options.find((option) => option.value === value)?.icon}
          <BaseSelect.Value placeholder={placeholder} className="truncate" />
        </span>
        <BaseSelect.Icon className="shrink-0 text-muted transition-transform duration-(--eta-duration-normal) ease-(--eta-ease-out) group-data-[popup-open]/select:rotate-180 motion-reduce:transition-none">
          <ChevronDown size={14} />
        </BaseSelect.Icon>
      </BaseSelect.Trigger>
      <BaseSelect.Portal>
        <BaseSelect.Positioner
          sideOffset={4}
          alignItemWithTrigger={false}
          align={variant === "menu" ? "end" : "start"}
          collisionPadding={8}
          className="z-50 outline-none"
        >
          <BaseSelect.Popup
            className={cn(
              "origin-(--transform-origin) overflow-y-auto rounded-[10px] bg-raised/95 p-1 text-xs font-normal text-heading ring-1 ring-contrast/[0.08] shadow-popup outline-none backdrop-blur-xl select-none transition-[opacity,scale,translate] duration-(--eta-duration-normal) ease-(--eta-ease-out) motion-safe:data-starting-style:translate-y-1 motion-safe:data-starting-style:scale-[0.96] data-starting-style:opacity-0 data-ending-style:duration-(--eta-duration-exit) data-ending-style:ease-(--eta-ease-in) motion-safe:data-ending-style:scale-[0.97] data-ending-style:opacity-0 motion-reduce:duration-(--eta-duration-fast)",
              popupSizing === "content"
                ? "max-h-[min(240px,var(--available-height))] w-max min-w-40 max-w-[calc(100vw-32px)]"
                : "max-h-[min(360px,var(--available-height))] min-w-(--anchor-width)",
            )}
          >
            <BaseSelect.Group>
              {panelTitle && (
                <BaseSelect.GroupLabel className="mx-1.5 mb-1 border-b border-contrast/10 px-0.5 py-1 text-[11px] font-medium text-subtle">
                  {panelTitle}
                </BaseSelect.GroupLabel>
              )}
              {options.map((option) => (
                <BaseSelect.Item
                  key={option.value}
                  value={option.value}
                  className="relative flex h-[26px] cursor-default items-center gap-1.5 rounded-[5px] px-2 text-xs outline-none transition-colors duration-(--eta-duration-fast) ease-(--eta-ease-in-out) data-highlighted:bg-menu-selected data-highlighted:text-white [&_svg]:size-3.5 [&_svg]:shrink-0 [&_svg]:stroke-[1.7]"
                  {...itemRipple}
                >
                  <BaseSelect.ItemIndicator
                    keepMounted
                    className={({ selected }) =>
                      cn("flex w-3.5 shrink-0 justify-center", !selected && "invisible")
                    }
                  >
                    <Check size={14} aria-hidden="true" />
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
