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
      className="relative inline-grid shrink-0 rounded-lg bg-contrast/6 p-1 data-[disabled]:opacity-40"
      style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}
    >
      {selectedIndex >= 0 && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-1 left-1 rounded-md bg-surface shadow-xs transition-transform duration-[280ms] ease-(--eta-ease-spring-fast) dark:bg-contrast/12 motion-reduce:transition-none"
          style={{
            width: `calc((100% - 0.5rem) / ${options.length})`,
            transform: `translateX(${selectedIndex * 100}%)`,
          }}
        />
      )}
      {options.map((option) => (
        <Radio.Root
          key={option.value}
          value={option.value}
          className="relative flex h-7 cursor-pointer items-center justify-center rounded-md px-2.5 text-xs font-medium whitespace-nowrap text-subtle outline-none transition-colors duration-(--eta-duration-fast) ease-(--eta-ease-in-out) hover:text-heading focus-visible:ring-2 focus-visible:ring-focus-ring-400 data-[checked]:text-foreground data-[disabled]:cursor-not-allowed"
          {...rippleHandlers}
        >
          {option.label}
        </Radio.Root>
      ))}
    </RadioGroup>
  );
}
