import { useTranslation } from "react-i18next";
import { t } from "@/i18n";
import { MoreHorizontal, PauseCircle, Play, RotateCcw, Pencil, Trash2 } from "lucide-react";
import type { Schedule } from "@eta/core/shared/schedules";
import { Button } from "@/components/ui/button";
import {
  Menu,
  MenuContent,
  MenuItem,
  MenuSeparator,
  MenuSubmenu,
  MenuSubmenuTrigger,
  MenuTrigger,
} from "@/components/ui/menu";

export function ScheduleMenu({
  plans,
  disabled,
  label,
  onAction,
}: {
  plans: readonly Schedule[];
  disabled: boolean;
  label: string;
  onAction: (plan: Schedule, action: "pause" | "resume" | "run" | "edit" | "delete") => void;
}) {
  useTranslation();
  const actions = (plan: Schedule) => (
    <>
      {plan.state !== "completed" && (
        <MenuItem
          disabled={disabled}
          onClick={() => onAction(plan, plan.state === "active" ? "pause" : "resume")}
        >
          {plan.state === "active" ? <PauseCircle /> : <Play />}
          {plan.state === "active"
            ? t("schedules:scheduleMenu.pause")
            : t("schedules:scheduleMenu.resume")}
        </MenuItem>
      )}
      <MenuItem disabled={disabled} onClick={() => onAction(plan, "run")}>
        <RotateCcw />
        {t("schedules:scheduleMenu.runNow")}
      </MenuItem>
      <MenuItem disabled={disabled} onClick={() => onAction(plan, "edit")}>
        <Pencil />
        {t("schedules:scheduleMenu.edit")}
      </MenuItem>
      <MenuSeparator />
      <MenuItem disabled={disabled} destructive onClick={() => onAction(plan, "delete")}>
        <Trash2 />
        {t("schedules:scheduleMenu.delete")}
      </MenuItem>
    </>
  );
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            variant="ghost-muted"
            size="icon-xs"
            aria-label={t("schedules:scheduleMenu.taskActionsFor", { label: label })}
          />
        }
      >
        <MoreHorizontal size={15} />
      </MenuTrigger>
      <MenuContent>
        {plans.length === 1
          ? actions(plans[0])
          : plans.map((plan) => (
              <MenuSubmenu key={plan.id}>
                <MenuSubmenuTrigger>
                  <span className="truncate">{plan.name}</span>
                </MenuSubmenuTrigger>
                <MenuContent submenu>{actions(plan)}</MenuContent>
              </MenuSubmenu>
            ))}
      </MenuContent>
    </Menu>
  );
}
