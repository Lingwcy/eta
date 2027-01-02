import { useTranslation } from "react-i18next";
import { t } from "@/i18n";
import { useEffect, useRef, useState } from "react";
import { Clock3 } from "lucide-react";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverSeparator, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

const hours = Array.from({ length: 24 }, (_, index) => String(index).padStart(2, "0"));
const minutes = Array.from({ length: 60 }, (_, index) => String(index).padStart(2, "0"));

export function ScheduleTimePicker({
  value,
  onChange,
  disabled,
}: {
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
}) {
  useTranslation();
  const [open, setOpen] = useState(false);
  const hourRef = useRef<HTMLButtonElement>(null);
  const minuteRef = useRef<HTMLButtonElement>(null);
  const [hour, minute] = value.split(":");
  useEffect(() => {
    if (!open) return;
    hourRef.current?.scrollIntoView?.({ block: "nearest" });
    minuteRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [open]);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        disabled={disabled}
        aria-label={t("schedules:scheduleTimePicker.chooseARunTime")}
        render={<Button variant="secondary" size="row-compact" />}
      >
        <span className="min-w-0 flex-1 truncate text-xs tabular-nums">{value}</span>
        <Clock3 size={14} className="text-muted" aria-hidden="true" />
      </PopoverTrigger>
      <PopoverContent
        variant="panel"
        size="compact"
        side="bottom"
        align="end"
        sideOffset={4}
        aria-label={t("schedules:scheduleTimePicker.runTimePicker")}
      >
        <div className="grid grid-cols-2 gap-1.5">
          <div>
            <p className="mb-1 text-center text-[11px] font-medium text-subtle">
              {t("schedules:scheduleTimePicker.hour")}
            </p>
            <ScrollArea
              className="h-40"
              gutter="overlay"
              aria-label={t("schedules:scheduleTimePicker.hours")}
            >
              <div className="flex flex-col gap-0.5 pr-1">
                {hours.map((item) => {
                  const active = item === hour;
                  return (
                    <button
                      key={item}
                      ref={active ? hourRef : undefined}
                      type="button"
                      disabled={disabled}
                      aria-pressed={active}
                      aria-label={t("schedules:scheduleTimePicker.hours2", {
                        count: Number(item),
                        value: item,
                      })}
                      onClick={() => onChange(`${item}:${minute}`)}
                      className={cn(
                        "flex h-[26px] w-full cursor-default items-center justify-center rounded-[5px] text-xs tabular-nums outline-none transition-colors duration-(--eta-duration-fast) focus-visible:ring-2 focus-visible:ring-focus-ring-400 disabled:opacity-40",
                        active
                          ? "bg-menu-selected font-medium text-white"
                          : "text-heading hover:bg-contrast/[0.07]",
                      )}
                    >
                      {item}
                    </button>
                  );
                })}
              </div>
            </ScrollArea>
          </div>
          <div>
            <p className="mb-1 text-center text-[11px] font-medium text-subtle">
              {t("schedules:scheduleTimePicker.minute")}
            </p>
            <ScrollArea
              className="h-40"
              gutter="overlay"
              aria-label={t("schedules:scheduleTimePicker.minutes")}
            >
              <div className="flex flex-col gap-0.5 pr-1">
                {minutes.map((item) => {
                  const active = item === minute;
                  return (
                    <button
                      key={item}
                      ref={active ? minuteRef : undefined}
                      type="button"
                      disabled={disabled}
                      aria-pressed={active}
                      aria-label={t("schedules:scheduleTimePicker.minutes2", {
                        count: Number(item),
                        value: item,
                      })}
                      onClick={() => onChange(`${hour}:${item}`)}
                      className={cn(
                        "flex h-[26px] w-full cursor-default items-center justify-center rounded-[5px] text-xs tabular-nums outline-none transition-colors duration-(--eta-duration-fast) focus-visible:ring-2 focus-visible:ring-focus-ring-400 disabled:opacity-40",
                        active
                          ? "bg-menu-selected font-medium text-white"
                          : "text-heading hover:bg-contrast/[0.07]",
                      )}
                    >
                      {item}
                    </button>
                  );
                })}
              </div>
            </ScrollArea>
          </div>
        </div>
        <PopoverSeparator />
        <div className="flex justify-end pt-1">
          <Button
            size="compact"
            aria-label={t("schedules:scheduleTimePicker.confirmRunTime")}
            onClick={() => setOpen(false)}
          >
            {t("schedules:scheduleTimePicker.confirm")}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
