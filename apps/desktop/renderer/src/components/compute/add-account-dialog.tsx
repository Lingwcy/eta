import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronRight, X } from "lucide-react";
import type { AddComputeAccountInput, ComputeAuthStrategy } from "@eta/compute/types";
import { t } from "@/i18n";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { SegmentedControl } from "@/components/ui/segmented-control";

interface Props {
  open: boolean;
  busy: boolean;
  onOpenChange: (open: boolean) => void;
  onSubmit: (input: AddComputeAccountInput) => Promise<boolean>;
}

export function AddAccountDialog({ open, busy, onOpenChange, onSubmit }: Props) {
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!busy) onOpenChange(next);
      }}
    >
      {open && (
        <AddAccountForm busy={busy} onClose={() => onOpenChange(false)} onSubmit={onSubmit} />
      )}
    </Dialog>
  );
}

function AddAccountForm({
  busy,
  onClose,
  onSubmit,
}: {
  busy: boolean;
  onClose: () => void;
  onSubmit: Props["onSubmit"];
}) {
  useTranslation();
  const nameInput = useRef<HTMLInputElement>(null);
  const [label, setLabel] = useState("");
  const [authStrategy, setAuthStrategy] = useState<ComputeAuthStrategy>("oauth2");
  const [advanced, setAdvanced] = useState(false);
  const [configPath, setConfigPath] = useState("");
  const [oauthConfigPath, setOauthConfigPath] = useState("");

  const submit = async () => {
    const trimmed = label.trim();
    if (!trimmed || busy) return;
    const added = await onSubmit({
      provider: "colab",
      label: trimmed,
      authStrategy,
      ...(configPath.trim() ? { configPath: configPath.trim() } : {}),
      ...(oauthConfigPath.trim() ? { oauthConfigPath: oauthConfigPath.trim() } : {}),
    });
    if (added) onClose();
  };

  return (
    <DialogContent variant="compact-form" initialFocus={nameInput}>
      <form
        className="flex min-h-0 flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <div className="flex items-center justify-between gap-4">
          <DialogTitle className="text-sm font-medium text-foreground">
            {t("compute:add.title")}
          </DialogTitle>
          <DialogClose
            disabled={busy}
            render={
              <Button variant="ghost" size="icon-xs" aria-label={t("compute:action.cancel")}>
                <X size={14} aria-hidden="true" />
              </Button>
            }
          />
        </div>
        <div className="flex items-center gap-2">
          <Input
            ref={nameInput}
            variant="compact"
            aria-label={t("compute:add.name")}
            placeholder={t("compute:add.name")}
            value={label}
            onChange={(event) => setLabel(event.target.value)}
            disabled={busy}
            required
          />
          <SegmentedControl
            aria-label={t("compute:add.auth")}
            value={authStrategy}
            disabled={busy}
            options={[
              { value: "oauth2", label: "OAuth" },
              { value: "adc", label: "ADC" },
            ]}
            onValueChange={setAuthStrategy}
          />
        </div>
        <Button
          variant="ghost-muted"
          size="toolbar"
          aria-expanded={advanced}
          className="self-start"
          onClick={() => setAdvanced((value) => !value)}
        >
          <ChevronRight
            size={13}
            className={advanced ? "rotate-90 transition-transform" : "transition-transform"}
          />
          {t("compute:add.advanced")}
        </Button>
        {advanced && (
          <div className="flex flex-col gap-2">
            <Input
              variant="compact"
              aria-label={t("compute:add.sessionsPath")}
              placeholder="~/.config/colab-cli/sessions.json"
              value={configPath}
              onChange={(event) => setConfigPath(event.target.value)}
              disabled={busy}
            />
            <Input
              variant="compact"
              aria-label={t("compute:add.oauthPath")}
              placeholder={t("compute:add.oauthPath")}
              value={oauthConfigPath}
              onChange={(event) => setOauthConfigPath(event.target.value)}
              disabled={busy}
            />
          </div>
        )}
        <div className="mt-1 flex justify-end gap-2">
          <Button variant="ghost-muted" size="compact" disabled={busy} onClick={onClose}>
            {t("compute:action.cancel")}
          </Button>
          <Button size="compact" type="submit" disabled={busy || !label.trim()}>
            {t("compute:add.submit")}
          </Button>
        </div>
      </form>
    </DialogContent>
  );
}
