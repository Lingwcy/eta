import { useTranslation } from "react-i18next";
import { t } from "@/i18n";
import { useState } from "react";
import { Check, Eye, ShieldCheck, ShieldAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { Popover, PopoverContent, PopoverSeparator, PopoverTrigger } from "@/components/ui/popover";
import { sandboxModes } from "@eta/core/shared/sandbox";
import type { SandboxMode } from "@eta/core/shared/sandbox";

const options = () => ({
  "read-only": {
    icon: Eye,
    description: t("chat:sandboxPicker.inspectWorkspaceFilesEditsAndExecutionRequire"),
  },
  "workspace-write": {
    icon: ShieldCheck,
    description: t("chat:sandboxPicker.readWriteRunCommandsAndAccessThe"),
  },
  "danger-full-access": {
    icon: ShieldAlert,
    description: t("chat:sandboxPicker.accessFilesOnThisComputerAndThe"),
  },
});

export function SandboxPicker({
  mode,
  defaultMode = "workspace-write",
  allowedModes = sandboxModes,
  disabled = false,
  disabledReason,
  side = "top",
  responsive = false,
  onChange,
}: {
  mode: SandboxMode;
  defaultMode?: SandboxMode;
  allowedModes?: readonly SandboxMode[];
  disabled?: boolean;
  disabledReason?: string;
  side?: "top" | "bottom";
  responsive?: boolean;
  onChange?: (mode: SandboxMode) => void;
}) {
  useTranslation();
  const [open, setOpen] = useState(false);
  const Icon = options()[mode].icon;
  const label = allowedModes.length
    ? t(`chat:sandbox.${mode}`)
    : t("chat:sandboxPicker.sandboxUnavailable");
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            variant={mode === "danger-full-access" ? "accent" : "ghost"}
            size="pill"
            selected={open}
          />
        }
        disabled={!onChange}
        aria-label={t("chat:sandboxPicker.sandboxPolicy", { label: label })}
        title={
          disabled
            ? (disabledReason ?? t("chat:sandboxPicker.thePolicyCannotBeChangedRightNow"))
            : options()[mode].description
        }
      >
        <Icon size={15} aria-hidden="true" />
        <span
          className={cn(
            "truncate",
            responsive
              ? "hidden max-w-28 @min-[640px]/composer:inline"
              : "max-w-28 min-[701px]:max-w-none",
          )}
        >
          {label}
        </span>
      </PopoverTrigger>
      <PopoverContent
        variant="menu"
        size="medium"
        side={side}
        align={side === "bottom" ? "end" : "start"}
        sideOffset={4}
        aria-label={t("chat:sandboxPicker.sandboxPolicy2")}
      >
        {disabled && (
          <>
            <p role="status" className="px-2 py-1 text-[11px]/4 text-subtle">
              {disabledReason ?? t("chat:sandboxPicker.thePolicyCannotBeChangedRightNow")}
            </p>
            <PopoverSeparator />
          </>
        )}
        {sandboxModes.map((value) => {
          const ItemIcon = options()[value].icon;
          const allowed = allowedModes.includes(value);
          return (
            <Button
              key={value}
              variant={value === "danger-full-access" ? "menu-caution" : "menu"}
              size="menu-option"
              disabled={disabled || !allowed}
              aria-pressed={mode === value}
              onClick={() => {
                onChange?.(value);
                setOpen(false);
              }}
            >
              <ItemIcon aria-hidden="true" />
              <span className="min-w-0 flex-1">
                <span className="block truncate leading-4">
                  {t(`chat:sandbox.${value}`)}
                  {value === defaultMode ? t("chat:sandboxPicker.default") : ""}
                </span>
                <span className="mt-0.5 block text-[11px]/3.5 opacity-65">
                  {allowed
                    ? options()[value].description
                    : t("chat:sandboxPicker.thisEnvironmentDoesNotOfferThisPolicy")}
                </span>
              </span>
              <span className="flex w-3.5 shrink-0 items-center justify-center">
                {allowed && mode === value && <Check aria-hidden="true" />}
              </span>
            </Button>
          );
        })}
      </PopoverContent>
    </Popover>
  );
}
