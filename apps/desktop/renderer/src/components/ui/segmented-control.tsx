import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import type { ReactNode } from "react";
import { withRippleHandlers } from "./ripple";

export function SegmentedControl<Value extends string>({
  value,
  options,
  disabled,
  onValueChange,
  "aria-label": label,
}: {
  value: Value;
  options: readonly { value: Value; label: ReactNode }[];
  disabled?: boolean;
  onValueChange: (value: Value) => void;
  "aria-label": string;
}) {
  const selectedIndex = options.findIndex((option) => option.value === value);
  const rippleHandlers = withRippleHandlers("subtle", {});
  return (
    <RadioGroup
      aria-label={label}
      value={value}
      disabled={disabled}
      onValueChange={onValueChange}
      className="relative inline-grid shrink-0 rounded-[9px] bg-contrast/[0.055] p-[3px] data-[disabled]:opacity-40"
      style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}
    >
      {selectedIndex >= 0 && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-[3px] left-[3px] rounded-[6px] bg-surface shadow-xs ring-1 ring-contrast/[0.05] transition-transform duration-(--eta-duration-panel) ease-(--eta-ease-spring-fast) dark:bg-contrast/14 dark:ring-contrast/[0.09] motion-reduce:transition-none"
          style={{
            width: `calc((100% - 6px) / ${options.length})`,
            transform: `translateX(${selectedIndex * 100}%)`,
          }}
        />
      )}
      {options.map((option) => (
        <Radio.Root
          key={option.value}
          value={option.value}
          className="relative flex h-[26px] cursor-pointer items-center justify-center rounded-[6px] px-2.5 text-xs font-medium whitespace-nowrap text-subtle outline-none transition-colors duration-(--eta-duration-fast) ease-(--eta-ease-in-out) hover:text-heading focus-visible:ring-2 focus-visible:ring-focus-ring-400 data-[checked]:text-heading data-[disabled]:cursor-not-allowed"
          {...rippleHandlers}
        >
          {option.label}
        </Radio.Root>
      ))}
    </RadioGroup>
  );
}
