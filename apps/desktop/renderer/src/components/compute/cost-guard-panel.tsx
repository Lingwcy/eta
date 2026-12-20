import { useEffect, useState } from "react";
import { ShieldAlert, ShieldCheck, Play } from "lucide-react";
import type { ComputeCostGuardPolicy, ComputeGuardEvent } from "@eta/compute/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";

interface Props {
  zh: boolean;
  accountId: string;
  policy: ComputeCostGuardPolicy;
  events: readonly ComputeGuardEvent[];
  busy: boolean;
  onSave: (patch: Partial<ComputeCostGuardPolicy>) => Promise<void>;
  onCheckNow: () => Promise<void>;
}

function toField(value: number | null): string {
  return value === null ? "" : String(value);
}

function fromField(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const num = Number(trimmed);
  return Number.isFinite(num) && num > 0 ? num : null;
}

export function CostGuardPanel({ zh, accountId, policy, events, busy, onSave, onCheckNow }: Props) {
  const [enabled, setEnabled] = useState(policy.enabled);
  const [pollIntervalSec, setPollIntervalSec] = useState(String(policy.pollIntervalSec));
  const [balanceFloorCu, setBalanceFloorCu] = useState(toField(policy.balanceFloorCu));
  const [sessionSpendCapCu, setSessionSpendCapCu] = useState(toField(policy.sessionSpendCapCu));
  const [maxRuntimeMinutes, setMaxRuntimeMinutes] = useState(toField(policy.maxRuntimeMinutes));
  const [idleStopMinutes, setIdleStopMinutes] = useState(toField(policy.idleStopMinutes));

  useEffect(() => {
    setEnabled(policy.enabled);
    setPollIntervalSec(String(policy.pollIntervalSec));
    setBalanceFloorCu(toField(policy.balanceFloorCu));
    setSessionSpendCapCu(toField(policy.sessionSpendCapCu));
    setMaxRuntimeMinutes(toField(policy.maxRuntimeMinutes));
    setIdleStopMinutes(toField(policy.idleStopMinutes));
  }, [accountId, policy]);

  const accountEvents = events.filter((event) => event.accountId === accountId);

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    await onSave({
      enabled,
      pollIntervalSec: Math.max(15, Number(pollIntervalSec) || 60),
      balanceFloorCu: fromField(balanceFloorCu),
      sessionSpendCapCu: fromField(sessionSpendCapCu),
      maxRuntimeMinutes: fromField(maxRuntimeMinutes),
      idleStopMinutes: fromField(idleStopMinutes),
    });
  };

  return (
    <div className="flex flex-col gap-5">
      <form
        onSubmit={(event) => void handleSubmit(event)}
        className="flex flex-col gap-4 rounded-xl border border-border bg-surface p-5"
      >
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-2">
            {enabled ? (
              <ShieldCheck size={18} className="text-emerald-500" aria-hidden="true" />
            ) : (
              <ShieldAlert size={18} className="text-subtle" aria-hidden="true" />
            )}
            <div className="flex flex-col">
              <h2 className="text-sm font-medium text-heading">
                {zh ? "费用守卫（Cost Guard）" : "Cost Guard protection"}
              </h2>
              <p className="text-xs text-subtle">
                {zh
                  ? "定时轮询 CU 余额、消耗量与实例运行时长，触发阈值时自动停机并释放隧道。"
                  : "Polls CU balance, spend delta, runtime age, and idle duration; automatically stops runtimes when limits are hit."}
              </p>
            </div>
          </div>
          <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-heading">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(event) => setEnabled(event.target.checked)}
            />
            <span>{enabled ? (zh ? "已启用" : "Enabled") : zh ? "已停用" : "Disabled"}</span>
          </label>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <label className="flex flex-col gap-1.5 text-xs font-medium text-heading">
            <span>{zh ? "CU 余额底线（低于等于此值自动停机）" : "Balance floor (CU)"}</span>
            <Input
              type="number"
              min="0"
              step="0.5"
              value={balanceFloorCu}
              onChange={(event) => setBalanceFloorCu(event.target.value)}
              placeholder={zh ? "留空表示不限制" : "Leave empty to disable"}
            />
          </label>

          <label className="flex flex-col gap-1.5 text-xs font-medium text-heading">
            <span>{zh ? "单次消耗上限（CU）" : "Spend cap since baseline (CU)"}</span>
            <Input
              type="number"
              min="0"
              step="0.5"
              value={sessionSpendCapCu}
              onChange={(event) => setSessionSpendCapCu(event.target.value)}
              placeholder={zh ? "留空表示不限制" : "Leave empty to disable"}
            />
          </label>

          <label className="flex flex-col gap-1.5 text-xs font-medium text-heading">
            <span>{zh ? "单实例最长运行时间（分钟）" : "Max runtime duration (minutes)"}</span>
            <Input
              type="number"
              min="1"
              step="5"
              value={maxRuntimeMinutes}
              onChange={(event) => setMaxRuntimeMinutes(event.target.value)}
              placeholder={zh ? "例如 240" : "e.g. 240"}
            />
          </label>

          <label className="flex flex-col gap-1.5 text-xs font-medium text-heading">
            <span>
              {zh
                ? "空闲自动停机（分钟，有活跃隧道时不计空闲）"
                : "Idle auto-stop (minutes; active tunnels exempt)"}
            </span>
            <Input
              type="number"
              min="1"
              step="5"
              value={idleStopMinutes}
              onChange={(event) => setIdleStopMinutes(event.target.value)}
              placeholder={zh ? "例如 45" : "e.g. 45"}
            />
          </label>

          <label className="flex flex-col gap-1.5 text-xs font-medium text-heading">
            <span>{zh ? "检查间隔（秒，最小 15 秒）" : "Poll interval (seconds, min 15)"}</span>
            <Input
              type="number"
              min="15"
              max="3600"
              value={pollIntervalSec}
              onChange={(event) => setPollIntervalSec(event.target.value)}
            />
          </label>
        </div>

        <div className="flex items-center justify-end gap-2 pt-1">
          <Button
            variant="outline"
            size="sm"
            type="button"
            disabled={busy}
            onClick={() => void onCheckNow()}
          >
            {busy ? <Spinner size="sm" /> : <Play size={13} />}
            <span>{zh ? "立即检查" : "Check now"}</span>
          </Button>
          <Button variant="default" size="sm" type="submit" disabled={busy}>
            {busy && <Spinner size="sm" />}
            <span>{zh ? "保存策略" : "Save policy"}</span>
          </Button>
        </div>
      </form>

      <section className="flex flex-col gap-2.5">
        <h3 className="text-sm font-medium text-heading">
          {zh ? "守卫日志" : "Guard activity log"}
        </h3>
        {accountEvents.length === 0 ? (
          <div className="rounded-xl border border-border/80 bg-surface-subtle px-4 py-6 text-center text-xs text-subtle">
            {zh ? "暂无守卫事件记录" : "No guard events recorded yet"}
          </div>
        ) : (
          <div className="flex flex-col divide-y divide-border rounded-xl border border-border bg-surface">
            {accountEvents.map((item) => (
              <div
                key={item.id}
                className="flex items-start justify-between gap-3 px-4 py-2.5 text-xs"
              >
                <div className="flex min-w-0 flex-col gap-0.5">
                  <span
                    className={
                      item.severity === "action"
                        ? "font-medium text-danger-text-600"
                        : "text-heading"
                    }
                  >
                    {item.message}
                  </span>
                  <span className="text-[11px] text-subtle">
                    {item.rule}
                    {item.sessionName ? ` · ${item.sessionName}` : ""}
                  </span>
                </div>
                <span className="shrink-0 font-mono text-[11px] text-subtle">
                  {new Date(item.timestamp).toLocaleTimeString()}
                </span>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
