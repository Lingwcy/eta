import { useTranslation } from "react-i18next";
import { t } from "@/i18n";
import { useRef, useState } from "react";
import { Slider } from "@base-ui/react/slider";
import { ChevronRight } from "lucide-react";
import type { ThinkingLevel } from "@eta/core/agent/protocol";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { thinkingOptions } from "./model-thinking";

export function ThinkingLevelControl({
  level,
  levels,
  disabled,
  onChange,
}: {
  level: ThinkingLevel;
  levels: readonly ThinkingLevel[];
  disabled: boolean;
  onChange: (level: ThinkingLevel) => void;
}) {
  useTranslation();
  const options = thinkingOptions().filter((option) => levels.includes(option.value));
  const current = Math.max(
    0,
    options.findIndex((option) => option.value === level),
  );
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState(current);
  const thumb = useRef<HTMLInputElement>(null);
  if (!options.some((option) => option.value !== "off")) return null;
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setPreview(current);
        setOpen(next);
      }}
    >
      <PopoverTrigger
        disabled={disabled || options.length < 2}
        aria-label={t("chat:thinkingLevelControl.thinkingLevel", {
          value1: options[current]?.label,
        })}
        title={t("chat:thinkingLevelControl.adjustThinkingLevel")}
        className="inline-flex h-6 shrink-0 cursor-pointer items-center gap-0.5 rounded-full bg-contrast/[0.06] px-2 text-[11px] font-medium text-secondary outline-none transition-colors hover:bg-contrast/[0.09] focus-visible:ring-2 focus-visible:ring-focus-ring-400 disabled:cursor-default"
      >
        {options[current]?.label}
        <ChevronRight
          size={12.5}
          aria-hidden="true"
          className={cn(
            "transition-transform duration-(--eta-duration-fast) motion-reduce:transition-none",
            open && "rotate-90",
          )}
        />
      </PopoverTrigger>
      <PopoverContent
        variant="panel"
        size="auto"
        side="bottom"
        align="end"
        sideOffset={6}
        aria-label={t("chat:thinkingLevelControl.adjustThinkingLevel")}
        initialFocus={thumb}
      >
        <div className="w-[228px] p-1">
          <div className="mb-2 flex items-baseline justify-between gap-2 text-xs">
            <span className="text-subtle">{t("chat:thinkingLevelControl.thinkingLevel2")}</span>
            <span className="font-medium text-heading">{options[preview]?.label}</span>
          </div>
          <div className="mb-1.5 flex justify-between text-[11px] text-subtle">
            <span>{t("chat:thinkingLevelControl.faster")}</span>
            <span>{t("chat:thinkingLevelControl.deeper")}</span>
          </div>
          <Slider.Root
            min={0}
            max={options.length - 1}
            step={1}
            largeStep={1}
            value={preview}
            disabled={disabled}
            thumbAlignment="edge"
            onValueChange={setPreview}
            onValueCommitted={(index) => {
              const option = options[index];
              if (option && option.value !== level) onChange(option.value);
            }}
          >
            <Slider.Control className="relative flex h-7 w-full touch-none items-center rounded-lg select-none">
              <Slider.Track className="relative h-full w-full overflow-hidden rounded-lg bg-contrast/[0.06]">
                <Slider.Indicator className="h-full bg-contrast/[0.12]" />
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-y-0 right-3 left-3 flex items-center justify-between"
                >
                  {options.map((option) => (
                    <span key={option.value} className="h-2.5 w-0.5 rounded-full bg-contrast/20" />
                  ))}
                </div>
              </Slider.Track>
              <Slider.Thumb
                inputRef={thumb}
                getAriaLabel={() => t("chat:thinkingLevelControl.thinkingLevel2")}
                getAriaValueText={(_formatted, index) => options[index]?.label ?? ""}
                className="h-6 w-5 cursor-grab rounded-[6px] bg-white shadow-xs ring-1 ring-black/10 outline-none transition-transform active:scale-[0.96] active:cursor-grabbing focus-visible:ring-2 focus-visible:ring-focus-ring-500 motion-reduce:transition-none"
              />
            </Slider.Control>
          </Slider.Root>
        </div>
      </PopoverContent>
    </Popover>
  );
}
