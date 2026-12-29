import { Switch as BaseSwitch } from "@base-ui/react/switch";
import type { ComponentProps } from "react";

export function Switch(
  props: Omit<
    ComponentProps<typeof BaseSwitch.Root>,
    "className" | "children" | "render" | "nativeButton"
  >,
) {
  return (
    <BaseSwitch.Root
      data-slot="switch"
      nativeButton
      render={<button type="button" />}
      className="group/switch inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border-0 bg-surface-hover p-0 outline-none transition-colors duration-(--eta-duration-normal) ease-(--eta-ease-in-out) hover:bg-surface-active/80 focus-visible:ring-2 focus-visible:ring-focus-ring-400 focus-visible:ring-offset-2 focus-visible:ring-offset-surface data-[checked]:bg-solid data-[checked]:hover:bg-solid-hover data-[disabled]:cursor-not-allowed data-[disabled]:opacity-40"
      {...props}
    >
      <BaseSwitch.Thumb className="eta-switch-thumb size-4 translate-x-0.5 scale-[0.84] rounded-full bg-white shadow-xs group-hover/switch:group-not-data-[disabled]/switch:ring-4 group-hover/switch:group-not-data-[disabled]/switch:ring-contrast/10 motion-safe:group-active/switch:group-not-data-[disabled]/switch:scale-110 data-[checked]:translate-x-[18px] data-[checked]:scale-100 data-[checked]:bg-on-solid" />
    </BaseSwitch.Root>
  );
}
