import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ComputeCostGuardPolicy, ComputeGuardEvent } from "@eta/compute/types";
import { currentFormatLocale, t } from "@/i18n";
import { SettingsRow } from "@/components/settings/settings-section";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";

type LimitKey = "balanceFloorCu" | "sessionSpendCapCu" | "maxRuntimeMinutes" | "idleStopMinutes";
type Draft = Record<LimitKey | "pollIntervalSec", string>;

const toField = (value: number | null) => (value === null ? "" : String(value));

function draftOf(policy: ComputeCostGuardPolicy): Draft {
  return {
    balanceFloorCu: toField(policy.balanceFloorCu),
    sessionSpendCapCu: toField(policy.sessionSpendCapCu),
    maxRuntimeMinutes: toField(policy.maxRuntimeMinutes),
    idleStopMinutes: toField(policy.idleStopMinutes),
    pollIntervalSec: String(policy.pollIntervalSec),
  };
}

/** Empty or non-positive limits disable that rule. */
function fromField(raw: string): number | null {
  const value = Number(raw.trim());
  return raw.trim() && Number.isFinite(value) && value > 0 ? value : null;
}

function fromPollInterval(raw: string): number {
  const value = Number(raw.trim());
  if (!raw.trim() || !Number.isFinite(value) || value <= 0) return 60;
  return Math.max(15, Math.min(3600, Math.round(value)));
}

interface Props {
  accountId: string;
  currencyLabel?: string;
  policy: ComputeCostGuardPolicy;
  events: readonly ComputeGuardEvent[];
  busy: boolean;
  onSave: (patch: Partial<ComputeCostGuardPolicy>) => Promise<unknown>;
  onCheckNow: () => Promise<unknown>;
}

export function CostGuardPanel({
  accountId,
  currencyLabel = "CU",
  policy,
  events,
  busy,
  onSave,
  onCheckNow,
}: Props) {
  useTranslation();
  const saved = draftOf(policy);
  const savedKey = JSON.stringify(saved);
  const [draft, setDraft] = useState(saved);
  const [pendingAction, setPendingAction] = useState<"check" | "save" | null>(null);
  // Snapshot pushes recreate the policy object; only a real change should reset unsaved edits.
  useEffect(() => setDraft(JSON.parse(savedKey) as Draft), [accountId, savedKey]);

  const dirty = (Object.keys(draft) as Array<keyof Draft>).some((key) => draft[key] !== saved[key]);
  const accountEvents = events.filter((event) => event.accountId === accountId).slice(0, 20);

  const limits: Array<{ key: LimitKey; title: string; unit: string; description?: string }> = [
    { key: "balanceFloorCu", title: t("compute:guard.balanceFloor"), unit: currencyLabel },
    { key: "sessionSpendCapCu", title: t("compute:guard.spendCap"), unit: currencyLabel },
    {
      key: "maxRuntimeMinutes",
      title: t("compute:guard.maxRuntime"),
      unit: t("compute:unit.minutes"),
    },
    {
      key: "idleStopMinutes",
      title: t("compute:guard.idleStop"),
      unit: t("compute:unit.minutes"),
      description: t("compute:guard.idleStopDescription"),
    },
  ];

  const runAction = async (kind: "check" | "save", action: () => Promise<unknown>) => {
    setPendingAction(kind);
    try {
      await action();
    } finally {
      setPendingAction(null);
    }
  };

  const save = () =>
    runAction("save", () =>
      onSave({
        balanceFloorCu: fromField(draft.balanceFloorCu),
        sessionSpendCapCu: fromField(draft.sessionSpendCapCu),
        maxRuntimeMinutes: fromField(draft.maxRuntimeMinutes),
        idleStopMinutes: fromField(draft.idleStopMinutes),
        pollIntervalSec: fromPollInterval(draft.pollIntervalSec),
      }),
    );

  return (
    <div className="flex flex-col gap-5">
      <div>
        <Card>
          <SettingsRow
            title={t("compute:guard.enabled")}
            description={t("compute:guard.enabledDescription")}
          >
            <Switch
              aria-label={t("compute:guard.enabled")}
              checked={policy.enabled}
              disabled={busy}
              onCheckedChange={(enabled) => void onSave({ enabled })}
            />
          </SettingsRow>
          {limits.map((limit) => (
            <SettingsRow key={limit.key} title={limit.title} description={limit.description}>
              <LimitInput
                label={limit.title}
                unit={limit.unit}
                value={draft[limit.key]}
                placeholder={t("compute:guard.off")}
                disabled={busy}
                onChange={(value) => setDraft((current) => ({ ...current, [limit.key]: value }))}
              />
            </SettingsRow>
          ))}
          <SettingsRow title={t("compute:guard.pollInterval")}>
            <LimitInput
              label={t("compute:guard.pollInterval")}
              unit={t("compute:unit.seconds")}
              value={draft.pollIntervalSec}
              min={15}
              max={3600}
              disabled={busy}
              onChange={(value) => setDraft((current) => ({ ...current, pollIntervalSec: value }))}
            />
          </SettingsRow>
        </Card>

        <div className="mt-2.5 flex justify-end gap-1.5">
          <Button
            variant="secondary"
            size="compact"
            disabled={busy}
            onClick={() => void runAction("check", onCheckNow)}
          >
            {pendingAction === "check" && <Spinner size="xs" />}
            {t("compute:guard.checkNow")}
          </Button>
          <Button size="compact" disabled={busy || !dirty} onClick={() => void save()}>
            {pendingAction === "save" && <Spinner size="xs" />}
            {t("compute:action.save")}
          </Button>
        </div>
      </div>

      {accountEvents.length > 0 && (
        <section>
          <h3 className="mb-1.5 px-1 text-[11px] font-medium text-muted">
            {t("compute:guard.activity")}
          </h3>
          <Card>
            {accountEvents.map((event) => (
              <div key={event.id} className="flex items-baseline gap-3 py-2 text-xs">
                <span
                  className={
                    event.severity === "action"
                      ? "min-w-0 flex-1 break-words text-danger-text-600"
                      : "min-w-0 flex-1 break-words text-heading"
                  }
                >
                  {event.message}
                  {event.sessionName && <span className="text-subtle"> · {event.sessionName}</span>}
                </span>
                <span className="shrink-0 tabular-nums text-subtle">
                  {new Date(event.timestamp).toLocaleTimeString(currentFormatLocale())}
                </span>
              </div>
            ))}
          </Card>
        </section>
      )}
    </div>
  );
}

function LimitInput({
  label,
  unit,
  value,
  placeholder,
  min = 0,
  max,
  disabled,
  onChange,
}: {
  label: string;
  unit: string;
  value: string;
  placeholder?: string;
  min?: number;
  max?: number;
  disabled?: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <span className="flex items-center gap-2">
      <span className="w-20">
        <Input
          variant="tonal-compact"
          type="number"
          min={min}
          max={max}
          disabled={disabled}
          aria-label={label}
          placeholder={placeholder}
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
      </span>
      <span className="min-w-8 shrink-0 text-xs text-subtle">{unit}</span>
    </span>
  );
}
