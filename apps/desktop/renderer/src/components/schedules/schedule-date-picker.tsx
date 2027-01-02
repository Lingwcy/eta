import { useTranslation } from "react-i18next";
import { t, currentFormatLocale } from "@/i18n";
import { useId, useState } from "react";
import { CalendarDays, ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverSeparator, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

const dateKey = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;

/** Local wall time, matching the once rule's conversion at form submission. */
export function ScheduleDatePicker({
  value,
  onChange,
  disabled,
}: {
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
}) {
  useTranslation();
  const timeId = useId();
  const [open, setOpen] = useState(false);
  const selectedKey = value.split("T")[0];
  const todayKey = dateKey(new Date());
  const selected = new Date(`${selectedKey}T12:00:00`);
  const [month, setMonth] = useState(
    () => new Date(selected.getFullYear(), selected.getMonth(), 1),
  );
  const start = new Date(month.getFullYear(), month.getMonth(), 1 - month.getDay());
  const days = Array.from(
    { length: 42 },
    (_, index) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + index),
  );
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setMonth(new Date(selected.getFullYear(), selected.getMonth(), 1));
      }}
    >
      <PopoverTrigger
        disabled={disabled}
        aria-label={t("schedules:scheduleDatePicker.chooseARunDateAndTime")}
        render={<Button variant="secondary" size="row-compact" />}
      >
        <span className="min-w-0 flex-1 truncate text-xs tabular-nums">
          {selected.toLocaleDateString(currentFormatLocale(), {
            year: "numeric",
            month: "long",
            day: "numeric",
          })}{" "}
          {value.split("T")[1]}
        </span>
        <CalendarDays size={14} className="text-muted" aria-hidden="true" />
      </PopoverTrigger>
      <PopoverContent
        variant="panel"
        size="auto"
        side="bottom"
        align="end"
        sideOffset={4}
        aria-label={t("schedules:scheduleDatePicker.runDate")}
      >
        <div className="w-[232px]">
          <div className="mb-1.5 flex items-center justify-between">
            <Button
              variant="ghost-muted"
              size="icon-tiny"
              aria-label={t("schedules:scheduleDatePicker.previousMonth")}
              onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))}
            >
              <ChevronLeft size={14} />
            </Button>
            <span aria-live="polite" className="text-xs font-medium tabular-nums text-heading">
              {month.toLocaleDateString(currentFormatLocale(), {
                year: "numeric",
                month: "long",
              })}
            </span>
            <Button
              variant="ghost-muted"
              size="icon-tiny"
              aria-label={t("schedules:scheduleDatePicker.nextMonth")}
              onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))}
            >
              <ChevronRight size={14} />
            </Button>
          </div>
          <div className="grid grid-cols-7 gap-0.5">
            {[
              t("schedules:scheduleDatePicker.sun"),
              t("schedules:scheduleDatePicker.mon"),
              t("schedules:scheduleDatePicker.tue"),
              t("schedules:scheduleDatePicker.wed"),
              t("schedules:scheduleDatePicker.thu"),
              t("schedules:scheduleDatePicker.fri"),
              t("schedules:scheduleDatePicker.sat"),
            ].map((day, index) => (
              <span key={index} className="py-1 text-center text-[11px] font-medium text-muted">
                {day}
              </span>
            ))}
            {days.map((day) => {
              const key = dateKey(day);
              const isSelected = key === selectedKey;
              const isToday = key === todayKey;
              const outside = day.getMonth() !== month.getMonth();
              return (
                <button
                  key={key}
                  type="button"
                  aria-label={key}
                  aria-pressed={isSelected}
                  onClick={() => onChange(`${key}T${value.split("T")[1] ?? "09:00"}`)}
                  className={cn(
                    "flex h-7 cursor-default items-center justify-center rounded-[6px] text-xs tabular-nums outline-none transition-colors duration-(--eta-duration-fast) focus-visible:ring-2 focus-visible:ring-focus-ring-400",
                    isSelected
                      ? "bg-menu-selected font-medium text-white"
                      : outside
                        ? "text-muted/60 hover:bg-contrast/[0.06]"
                        : "text-heading hover:bg-contrast/[0.07]",
                    !isSelected && isToday && "bg-contrast/[0.08] font-semibold",
                  )}
                >
                  {day.getDate()}
                </button>
              );
            })}
          </div>
          <PopoverSeparator />
          <div className="flex items-center gap-1.5 pt-1">
            <label htmlFor={timeId} className="shrink-0 text-[11px] font-medium text-muted">
              {t("schedules:scheduleDatePicker.time")}
            </label>
            <div className="min-w-0 flex-1">
              <Input
                id={timeId}
                aria-label={t("schedules:scheduleDatePicker.runTime")}
                variant="tonal-compact"
                inputMode="numeric"
                placeholder="09:00"
                pattern="([01][0-9]|2[0-3]):[0-5][0-9]"
                required
                value={value.split("T")[1] ?? ""}
                onChange={(event) => onChange(`${selectedKey}T${event.target.value}`)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    setOpen(false);
                  }
                }}
              />
            </div>
            <Button size="compact" onClick={() => setOpen(false)}>
              {t("schedules:scheduleDatePicker.confirm")}
            </Button>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}
