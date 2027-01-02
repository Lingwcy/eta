import { useTranslation } from "react-i18next";
import { Plus } from "lucide-react";
import { getOwn, type ComputeSnapshot } from "@eta/compute/types";
import { t } from "@/i18n";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { computePlatform, PlatformIcon } from "./platforms";
import { formatNumber, StatusDot } from "./shared";

interface Props {
  snapshot: ComputeSnapshot | null;
  activeAccountId: string | null;
  onAddAccount: () => void;
  onSelectAccount: (accountId: string, label: string) => void;
}

export function ComputeSidebar({
  snapshot,
  activeAccountId,
  onAddAccount,
  onSelectAccount,
}: Props) {
  useTranslation();
  return (
    <aside
      aria-label={t("compute:sidebar.label")}
      className="flex w-[var(--sidebar-width)] shrink-0 flex-col py-2"
    >
      <div className="px-2 py-1">
        <Button variant="ghost" size="row-sm" onClick={onAddAccount}>
          <Plus size={14.5} />
          {t("compute:sidebar.addAccount")}
        </Button>
      </div>
      <div className="px-3 pt-2 pb-1 text-[11px] font-medium text-muted">
        {t("compute:sidebar.accounts")}
      </div>
      <ScrollArea className="flex-1" gutter="overlay">
        <nav className="flex flex-col gap-0.5 px-2">
          {snapshot?.accounts.map((account) => {
            const usage = getOwn(snapshot.usage, account.id);
            const unit =
              usage?.currencyLabel ?? computePlatform(account.provider).capabilities.currencyLabel;
            const balance = formatNumber(usage?.balance, 1);
            const running = (getOwn(snapshot.sessions, account.id) ?? []).filter(
              (session) => session.status === "running" || session.status === "starting",
            ).length;
            const error = Boolean(getOwn(snapshot.errors, account.id));
            return (
              <Button
                key={account.id}
                variant="ghost"
                size="row-sm"
                selected={account.id === activeAccountId}
                onClick={() => onSelectAccount(account.id, account.label)}
              >
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="relative flex shrink-0">
                      <PlatformIcon provider={account.provider} dimmed={!account.connected} />
                      {error && (
                        <span className="absolute -right-0.5 -bottom-0.5 flex rounded-full bg-shell p-px">
                          <StatusDot tone="danger" label={t("compute:account.statusFailed")} />
                        </span>
                      )}
                    </span>
                    <span className="truncate font-medium">{account.label}</span>
                  </span>
                  <span className="truncate pl-6 text-[11px] tabular-nums text-muted">
                    {[
                      balance ? `${balance} ${unit}` : null,
                      running ? t("compute:sidebar.running", { count: running }) : null,
                    ]
                      .filter(Boolean)
                      .join(" · ") || "—"}
                  </span>
                </span>
              </Button>
            );
          })}
          {snapshot && snapshot.accounts.length === 0 && (
            <p className="px-2 py-1.5 text-xs text-subtle">{t("compute:sidebar.empty")}</p>
          )}
        </nav>
      </ScrollArea>
      {snapshot &&
        !snapshot.cli.available &&
        snapshot.accounts.some((account) => account.provider === "colab") && (
          <p className="px-4 pt-2 text-xs text-danger-text-600">
            {t("compute:sidebar.cliMissing")}
          </p>
        )}
    </aside>
  );
}
