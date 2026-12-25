import { useTranslation } from "react-i18next";
import { t } from "@/i18n";
import { Cloud, Laptop, Terminal, Check } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverTrigger, PopoverContent } from "@/components/ui/popover";
import type { ComposerEnvironment } from "@/agent/desktop-tabs";

export function EnvironmentPicker({
  environment,
  connected,
  disabled,
  onChange,
  onSettings,
}: {
  environment: ComposerEnvironment;
  connected: boolean;
  disabled: boolean;
  onChange: (next: ComposerEnvironment) => void;
  onSettings: () => void;
}) {
  useTranslation();
  const [open, setOpen] = useState(false);
  const triggerLabel =
    environment === "cloud"
      ? "Bot"
      : environment === "ssh"
        ? t("chat:environmentPicker.ssh")
        : t("chat:environmentPicker.thisComputer");

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        disabled={disabled}
        render={<Button variant="ghost" size="pill" selected={open} />}
        aria-label={t("chat:environmentPicker.chooseWhereToRun")}
      >
        {environment === "cloud" ? (
          <Cloud size={18} aria-hidden="true" />
        ) : environment === "ssh" ? (
          <Terminal size={17} aria-hidden="true" />
        ) : (
          <Laptop size={18} aria-hidden="true" />
        )}
        <span className="truncate">{triggerLabel}</span>
      </PopoverTrigger>
      <PopoverContent variant="menu" aria-label={t("chat:environmentPicker.chooseWhereToRun")}>
        <Button
          variant="menu"
          size="menu-item"
          onClick={() => {
            onChange("local");
            setOpen(false);
          }}
        >
          <Laptop size={17} aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate text-left">
            {t("chat:environmentPicker.thisComputer")}
          </span>
          {environment === "local" && <Check size={16} aria-hidden="true" />}
        </Button>
        <Button
          variant="menu"
          size="menu-item"
          onClick={() => {
            onChange("ssh");
            setOpen(false);
          }}
        >
          <Terminal size={16} aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate text-left">
            {t("chat:environmentPicker.ssh")}
          </span>
          {environment === "ssh" && <Check size={16} aria-hidden="true" />}
        </Button>
        <Button
          variant="menu"
          size="menu-item"
          disabled={!connected}
          onClick={() => {
            onChange("cloud");
            setOpen(false);
          }}
        >
          <Cloud size={17} aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate text-left">Bot</span>
          {environment === "cloud" && <Check size={16} aria-hidden="true" />}
        </Button>
        {!connected && (
          <Button
            variant="menu"
            size="menu-item"
            onClick={() => {
              onSettings();
              setOpen(false);
            }}
          >
            {t("chat:environmentPicker.connectToBot")}
          </Button>
        )}
      </PopoverContent>
    </Popover>
  );
}
