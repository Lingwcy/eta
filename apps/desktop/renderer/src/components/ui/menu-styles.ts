export const menuPopupWidthStyles = {
  default: "w-40",
  wide: "w-64",
  auto: "min-w-44 w-max max-w-64",
} as const;

export const menuPopupStyle =
  "max-h-[var(--available-height)] origin-(--transform-origin) overflow-y-auto rounded-[10px] bg-raised/94 p-1 text-xs font-normal text-heading shadow-popup ring-1 ring-contrast/[0.08] outline-none backdrop-blur-xl select-none transition-[opacity,scale] duration-(--eta-duration-normal) ease-(--eta-ease-out) motion-safe:data-starting-style:scale-[0.96] data-starting-style:opacity-0 data-ending-style:duration-(--eta-duration-exit) data-ending-style:ease-(--eta-ease-in) motion-safe:data-ending-style:scale-[0.97] data-ending-style:opacity-0 motion-reduce:duration-(--eta-duration-fast)";

export const menuItemStyle =
  "group relative flex h-[26px] w-full cursor-default items-center gap-1.5 rounded-[5px] px-2 text-left text-xs outline-none transition-colors duration-(--eta-duration-fast) ease-(--eta-ease-in-out) data-highlighted:bg-menu-selected data-highlighted:text-white data-disabled:opacity-35 [&_svg]:size-3.5 [&_svg]:shrink-0 [&_svg]:stroke-[1.7]";

export const menuSeparatorStyle = "mx-1.5 my-1 h-px shrink-0 bg-contrast/[0.08]";

export const menuLabelStyle = "px-2 py-1 text-[11px] font-medium text-subtle select-none";
