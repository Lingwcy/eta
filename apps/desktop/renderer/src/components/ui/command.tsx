import { Autocomplete } from "@base-ui/react/autocomplete";
import { useRef, type ComponentProps, type ReactNode, type Ref } from "react";
import { useTranslation } from "react-i18next";
import { Search, X } from "lucide-react";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import {
  ScrollAreaRoot,
  ScrollAreaViewport,
  ScrollAreaContent,
  ScrollAreaScrollbar,
} from "./scroll-area";
import { withRippleHandlers } from "./ripple";

export const Command = Autocomplete.Root;
export const CommandGroup = Autocomplete.Group;

function assignRef<T>(ref: Ref<T> | undefined, value: T | null) {
  if (typeof ref === "function") {
    ref(value);
  } else if (ref) {
    ref.current = value;
  }
}

export function CommandInput({
  variant = "default",
  onClear,
  clearLabel,
  ref,
  ...props
}: Omit<ComponentProps<typeof Autocomplete.Input>, "className"> & {
  variant?: "default" | "search" | "menu-search";
  onClear?: () => void;
  clearLabel?: string;
}) {
  useTranslation();
  const inputRef = useRef<HTMLElement>(null);
  return (
    <div
      className={cn(
        "relative w-full shrink-0",
        variant === "search" && "border-b border-contrast/[0.06]",
      )}
    >
      {variant !== "default" && (
        <Search
          size={variant === "menu-search" ? 13.5 : 15}
          aria-hidden="true"
          className={cn(
            "pointer-events-none absolute top-1/2 -translate-y-1/2 text-muted",
            variant === "menu-search" ? "left-2 stroke-[1.7]" : "left-3.5",
          )}
        />
      )}
      <Autocomplete.Input
        ref={(node) => {
          inputRef.current = node;
          assignRef(ref, node);
        }}
        className={cn(
          "w-full border-0 bg-transparent px-4 pt-4 pb-3 text-[15px] text-heading outline-none placeholder:text-subtle",
          variant === "search" &&
            (onClear ? "h-11 py-0 pr-9 pl-10 text-sm" : "h-11 py-0 pr-4 pl-10 text-sm"),
          variant === "menu-search" &&
            (onClear ? "h-7 py-0 pr-6 pl-7 text-xs" : "h-7 px-2 py-0 pl-7 text-xs"),
        )}
        {...props}
      />
      {variant === "search" && onClear && (
        <button
          type="button"
          aria-label={clearLabel ?? t("common:searchInput.clear")}
          title={clearLabel ?? t("common:searchInput.clear")}
          onClick={() => {
            onClear();
            inputRef.current?.focus();
          }}
          className="absolute top-1/2 right-2.5 z-10 flex size-6 -translate-y-1/2 cursor-pointer items-center justify-center rounded-md text-muted outline-none transition-[color,background-color] duration-(--eta-duration-fast) hover:bg-contrast/[0.08] hover:text-heading focus-visible:ring-2 focus-visible:ring-focus-ring-400"
        >
          <X size={13} aria-hidden="true" />
        </button>
      )}
      {variant === "menu-search" && onClear && (
        <button
          type="button"
          aria-label={clearLabel ?? t("common:searchInput.clear")}
          title={clearLabel ?? t("common:searchInput.clear")}
          onClick={() => {
            onClear();
            inputRef.current?.focus();
          }}
          className="absolute top-1/2 right-1 z-10 flex size-4 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full bg-contrast/[0.08] text-subtle outline-none transition-[color,background-color] duration-(--eta-duration-fast) hover:bg-contrast/[0.14] hover:text-heading focus-visible:ring-2 focus-visible:ring-focus-ring-400"
        >
          <X size={10} strokeWidth={2.2} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
export function CommandList({
  children,
  size = "default",
  ...props
}: Omit<ComponentProps<typeof Autocomplete.List>, "className" | "children"> & {
  children?: ReactNode;
  size?: "default" | "compact" | "menu";
}) {
  return (
    <ScrollAreaRoot className="min-h-0 flex-1">
      <ScrollAreaViewport
        tabIndex={-1}
        className={
          size === "menu"
            ? "h-auto max-h-[min(240px,calc(var(--available-height)-80px))]"
            : size === "compact"
              ? "h-auto max-h-[min(280px,calc(var(--available-height)-100px))]"
              : "h-auto max-h-[calc(80dvh-64px)]"
        }
        render={<Autocomplete.List {...props} role="listbox" />}
      >
        <ScrollAreaContent gutter="overlay" className={size === "menu" ? undefined : "px-1.5 pb-2"}>
          {children}
        </ScrollAreaContent>
      </ScrollAreaViewport>
      <ScrollAreaScrollbar />
    </ScrollAreaRoot>
  );
}
export function CommandGroupLabel(
  props: Omit<ComponentProps<typeof Autocomplete.GroupLabel>, "className">,
) {
  return (
    <Autocomplete.GroupLabel
      className="px-2.5 pt-2.5 pb-1 text-[11px] font-medium text-muted"
      {...props}
    />
  );
}
export function CommandItem({
  variant = "default",
  onPointerDown,
  onPointerUp,
  onPointerLeave,
  onPointerCancel,
  onKeyDown,
  onKeyUp,
  onBlur,
  ...props
}: Omit<ComponentProps<typeof Autocomplete.Item>, "className"> & {
  variant?: "default" | "menu" | "menu-detail" | "row";
}) {
  const rippleHandlers = withRippleHandlers("subtle", {
    onPointerDown,
    onPointerUp,
    onPointerLeave,
    onPointerCancel,
    onKeyDown,
    onKeyUp,
    onBlur,
  });
  return (
    <Autocomplete.Item
      className={cn(
        "relative flex items-center outline-none transition-colors duration-(--eta-duration-fast) ease-(--eta-ease-in-out) data-disabled:cursor-not-allowed [&_svg]:shrink-0",
        variant === "menu" || variant === "menu-detail"
          ? "cursor-default gap-1.5 rounded-[5px] px-2 text-xs text-heading data-highlighted:bg-menu-selected data-highlighted:text-white data-disabled:opacity-35 [&_svg]:size-3.5 [&_svg]:stroke-[1.7]"
          : variant === "row"
            ? "cursor-pointer gap-2 rounded-lg px-2.5 py-1.5 text-[13px] text-strong data-highlighted:bg-contrast/[0.075] data-highlighted:text-heading data-disabled:opacity-40 [&_svg]:size-3.5 [&_svg]:stroke-[1.7] [&_svg]:transition-colors [&_svg]:duration-(--eta-duration-fast) data-highlighted:[&_svg]:text-heading"
            : "cursor-pointer gap-2 rounded-xl px-2.5 py-2 text-sm text-secondary data-highlighted:bg-contrast/7 data-highlighted:text-heading data-disabled:opacity-40",
        variant === "menu" && "h-[26px]",
        variant === "menu-detail" && "min-h-[26px] py-1",
      )}
      {...props}
      {...rippleHandlers}
    />
  );
}
