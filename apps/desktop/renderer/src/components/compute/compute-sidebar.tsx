import { CreditCard, Plus } from "lucide-react";
import { COLAB_PAY_URL, getOwn, type ComputeSnapshot } from "@eta/compute/types";
import { Button } from "@/components/ui/button";

interface Props {
  zh: boolean;
  snapshot: ComputeSnapshot | null;
  activeAccountId: string | null;
  addingAccount: boolean;
  onToggleAdd: () => void;
  onSelectAccount: (accountId: string, label: string) => void;
}

export function ComputeSidebar({
  zh,
  snapshot,
  activeAccountId,
  addingAccount,
  onToggleAdd,
  onSelectAccount,
}: Props) {
  return (
    <aside className="flex w-[var(--sidebar-width)] shrink-0 flex-col gap-2 px-2 py-3">
      <div className="flex items-center justify-between px-2">
        <h2 className="text-xs font-medium text-subtle">{zh ? "算力账号" : "Compute accounts"}</h2>
        <Button
          variant="ghost-muted"
          size="icon-tiny"
          title={zh ? "添加账号" : "Add account"}
          aria-label={zh ? "添加账号" : "Add account"}
          onClick={onToggleAdd}
        >
          <Plus size={14} />
        </Button>
      </div>

      <div className="flex flex-1 flex-col gap-0.5 overflow-y-auto">
        {snapshot?.accounts.map((account) => {
          const usage = getOwn(snapshot.usage, account.id);
          const sessions = getOwn(snapshot.sessions, account.id) ?? [];
          return (
            <Button
              key={account.id}
              variant="ghost"
              size="row-sm"
              selected={account.id === activeAccountId && !addingAccount}
              onClick={() => onSelectAccount(account.id, account.label)}
            >
              <div className="flex w-full min-w-0 flex-col gap-0.5">
                <div className="flex items-center gap-1.5">
                  <span
                    aria-hidden="true"
                    className={
                      account.connected
                        ? "size-1.5 shrink-0 rounded-full bg-emerald-500"
                        : "size-1.5 shrink-0 rounded-full bg-muted-foreground/40"
                    }
                  />
                  <span className="truncate text-[13px]">{account.label}</span>
                </div>
                <div className="flex items-center justify-between pl-3 text-[11px] text-subtle">
                  <span>
                    {usage?.balance !== null && usage?.balance !== undefined
                      ? `${usage.balance.toFixed(1)} CU`
                      : "—"}
                  </span>
                  <span>
                    {sessions.length > 0
                      ? `${sessions.length} ${zh ? "运行中" : "active"}`
                      : account.costGuard.enabled
                        ? "Guard"
                        : ""}
                  </span>
                </div>
              </div>
            </Button>
          );
        })}
        {snapshot && snapshot.accounts.length === 0 && (
          <p className="px-2 py-2 text-xs text-muted">
            {zh ? "尚未连接任何算力账号" : "No accounts connected yet"}
          </p>
        )}
      </div>

      <div className="flex flex-col gap-1.5 border-t border-border/60 px-2 pt-2 text-[11px] text-subtle">
        <span>
          {snapshot?.cli.available
            ? `Colab CLI ${snapshot.cli.version ?? ""}`.trim()
            : zh
              ? "未检测到 Colab CLI"
              : "Colab CLI not found"}
        </span>
        <Button
          variant="ghost"
          size="compact"
          onClick={() => void window.eta.openExternalUrl(COLAB_PAY_URL)}
        >
          <CreditCard size={12} />
          <span>{zh ? "管理 Colab CU 订阅" : "Manage Colab CU"}</span>
        </Button>
      </div>
    </aside>
  );
}
