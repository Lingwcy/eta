import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import { cn } from "@/lib/utils";

/** A content-sized text control; Chromium handles growth without layout effects. */
export function Textarea({
  className,
  render,
  variant = "default",
  ...props
}: useRender.ComponentProps<"textarea"> & { variant?: "default" | "compact" | "field" }) {
  return useRender({
    defaultTagName: "textarea",
    render,
    props: mergeProps<"textarea">(
      {
        className: cn(
          "block max-h-50 min-h-12 w-full resize-none border-0 bg-transparent p-0 text-sm/6 text-heading caret-brand outline-none [field-sizing:content] placeholder:text-subtle disabled:cursor-not-allowed disabled:opacity-50",
          variant === "compact" && "h-16 min-h-16 max-h-16 [field-sizing:fixed]",
          variant === "field" &&
            "min-h-[72px] max-h-36 rounded-xl border border-transparent bg-contrast/[0.055] px-3 py-2 text-xs/5 transition-[color,background-color,box-shadow] duration-(--eta-duration-fast) ease-(--eta-ease-in-out) hover:bg-contrast/[0.08] focus:bg-surface focus:ring-2 focus:ring-focus-ring-400/50 forced-colors:border-[FieldText]",
          className,
        ),
      },
      props,
    ),
  });
}
