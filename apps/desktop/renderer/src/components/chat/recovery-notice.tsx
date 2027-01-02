import { useTranslation } from "react-i18next";
import { RotateCcw } from "lucide-react";
import { t } from "@/i18n";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
export function RecoveryNotice({
  busy,
  blocked,
  onResume,
  onStop,
}: {
  busy: boolean;
  blocked: boolean;
  onResume: () => void;
  onStop: () => void;
}) {
  useTranslation();
  return (
    <Alert tone="warning" size="compact">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <p className="flex min-w-0 flex-1 items-start gap-1.5">
          <RotateCcw size={13} className="mt-[2.5px] shrink-0 opacity-75" aria-hidden="true" />
          <span className="min-w-0">
            {t("chat:recoveryNotice.anUnfinishedTaskWasFoundResumingMay")}
          </span>
        </p>
        <div className="flex shrink-0 items-center gap-1">
          <Button variant="secondary" size="compact" disabled={busy || blocked} onClick={onResume}>
            {t("chat:recoveryNotice.resumeTask")}
          </Button>
          <Button variant="ghost-muted" size="compact" disabled={busy} onClick={onStop}>
            {t("chat:recoveryNotice.stopTask")}
          </Button>
        </div>
      </div>
    </Alert>
  );
}
