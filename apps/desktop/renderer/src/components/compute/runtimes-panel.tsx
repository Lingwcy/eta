import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Activity, ExternalLink, Network, RotateCw, SlidersHorizontal, Square } from "lucide-react";
import {
  COLAB_GPU_VARIANTS,
  COLAB_TPU_VARIANTS,
  type ComputeGpuVariant,
  type ComputeSession,
  type ComputeTpuVariant,
  type ComputeUsage,
  type CreateComputeSessionInput,
} from "@eta/compute/types";
import { t } from "@/i18n";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ContextMenuItem, ContextMenuSeparator } from "@/components/ui/context-menu";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { ActionMenu, formatAccelerator, formatElapsed, StatusDot } from "./shared";

const hardwareOptions = [
  { value: "cpu", label: "CPU" },
  ...COLAB_GPU_VARIANTS.map((gpu) => ({ value: gpu, label: gpu })),
  ...COLAB_TPU_VARIANTS.map((tpu) => ({ value: tpu, label: `TPU ${tpu}` })),
];

interface Props {
  accountId: string;
  cliAvailable: boolean;
  busy: boolean;
  usage: ComputeUsage | undefined;
  sessions: readonly ComputeSession[];
  onCreateSession: (input: CreateComputeSessionInput) => Promise<unknown>;
  onStopSession: (name: string) => Promise<unknown>;
  onRestartKernel: (name: string) => Promise<unknown>;
  onInspectHardware: (name: string) => Promise<unknown>;
  onOpenSessionUrl: (name: string) => Promise<unknown>;
  onForwardPort: (name: string) => void;
}

export function RuntimesPanel({
  accountId,
  cliAvailable,
  busy,
  usage,
  sessions,
  onCreateSession,
  onStopSession,
  onRestartKernel,
  onInspectHardware,
  onOpenSessionUrl,
  onForwardPort,
}: Props) {
  useTranslation();
  const [pending, setPending] = useState<string | null>(null);

  /** Tracks which runtime row owns the in-flight action so only it shows progress. */
  const act = async (key: string, action: () => Promise<unknown>) => {
    setPending(key);
    try {
      await action();
    } finally {
      setPending(null);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <LaunchBar
        accountId={accountId}
        disabled={busy || !cliAvailable}
        launching={pending === "launch"}
        onLaunch={(input) => act("launch", () => onCreateSession(input))}
      />

      {sessions.length === 0 ? (
        <p className="py-6 text-center text-xs text-subtle">{t("compute:runtimes.empty")}</p>
      ) : (
        <Card>
          {sessions.map((session) => {
            const hw = session.hardware;
            const meta = [
              formatAccelerator(session.accelerator),
              session.machineShape,
              formatElapsed(session.startedAt),
            ].filter(Boolean);
            const details = [
              hw?.gpuName,
              hw?.vramTotalGb !== undefined ? `${hw.vramUsedGb ?? 0}/${hw.vramTotalGb} GB` : null,
              hw?.gpuUtilizationPct !== undefined ? `${hw.gpuUtilizationPct}%` : null,
              hw?.ramTotalGb !== undefined ? `RAM ${hw.ramTotalGb} GB` : null,
              hw?.diskFreeGb !== undefined
                ? t("compute:runtimes.diskFree", { value: hw.diskFreeGb })
                : null,
            ].filter(Boolean);
            const rowBusy = pending?.endsWith(`:${session.name}`) ?? false;
            return (
              <div key={session.id} className="flex items-center gap-3 py-2.5">
                <StatusDot
                  tone={session.status === "running" ? "success" : "neutral"}
                  label={session.status}
                />
                <div className="min-w-0 flex-1">
                  <p
                    className="truncate text-[13px] font-medium text-heading"
                    title={session.endpoint ?? session.rawText}
                  >
                    {session.name}
                  </p>
                  <p className="mt-0.5 truncate text-xs text-subtle">
                    {meta.join(" · ")}
                    {details.length > 0 && ` — ${details.join(" · ")}`}
                  </p>
                </div>
                {rowBusy && <Spinner size="sm" />}
                <Button
                  variant="ghost-muted"
                  size="icon-xs"
                  aria-label={t("compute:runtimes.stop")}
                  title={t("compute:runtimes.stop")}
                  disabled={pending !== null}
                  onClick={() =>
                    void act(`stop:${session.name}`, () => onStopSession(session.name))
                  }
                >
                  <Square size={13} />
                </Button>
                <ActionMenu
                  label={t("compute:runtimes.actions", { name: session.name })}
                  disabled={pending !== null}
                >
                  <ContextMenuItem
                    onClick={() =>
                      void act(`hw:${session.name}`, () => onInspectHardware(session.name))
                    }
                  >
                    <Activity />
                    {t("compute:runtimes.inspect")}
                  </ContextMenuItem>
                  <ContextMenuItem onClick={() => onForwardPort(session.name)}>
                    <Network />
                    {t("compute:runtimes.forward")}
                  </ContextMenuItem>
                  <ContextMenuItem
                    onClick={() =>
                      void act(`url:${session.name}`, () => onOpenSessionUrl(session.name))
                    }
                  >
                    <ExternalLink />
                    {t("compute:runtimes.openColab")}
                  </ContextMenuItem>
                  <ContextMenuSeparator />
                  <ContextMenuItem
                    onClick={() =>
                      void act(`restart:${session.name}`, () => onRestartKernel(session.name))
                    }
                  >
                    <RotateCw />
                    {t("compute:runtimes.restart")}
                  </ContextMenuItem>
                </ActionMenu>
              </div>
            );
          })}
        </Card>
      )}

      {usage?.rawText && usage.balance === null && (
        <pre className="whitespace-pre-wrap break-words rounded-lg bg-surface-subtle p-3 font-mono text-[11px] text-subtle">
          {usage.rawText}
        </pre>
      )}
    </div>
  );
}

function LaunchBar({
  accountId,
  disabled,
  launching,
  onLaunch,
}: {
  accountId: string;
  disabled: boolean;
  launching: boolean;
  onLaunch: (input: CreateComputeSessionInput) => Promise<void>;
}) {
  const [name, setName] = useState("");
  const [hardware, setHardware] = useState("cpu");
  const [highMem, setHighMem] = useState(false);
  const [minVramGb, setMinVramGb] = useState("");
  const [maxRetries, setMaxRetries] = useState("3");
  const gpu = (COLAB_GPU_VARIANTS as readonly string[]).includes(hardware);
  const tpu = (COLAB_TPU_VARIANTS as readonly string[]).includes(hardware);

  const launch = async () => {
    const vram = Number(minVramGb.trim());
    const retries = Number(maxRetries.trim());
    await onLaunch({
      accountId,
      ...(name.trim() ? { name: name.trim() } : {}),
      ...(gpu ? { gpu: hardware as ComputeGpuVariant } : {}),
      ...(tpu ? { tpu: hardware as ComputeTpuVariant } : {}),
      ...(highMem ? { highMem: true } : {}),
      ...(gpu && minVramGb.trim() && Number.isFinite(vram) && vram > 0
        ? { minVramGb: vram, maxRetries: Number.isFinite(retries) && retries > 0 ? retries : 3 }
        : {}),
    });
    setName("");
  };

  return (
    <form
      className="flex items-center gap-2 rounded-xl border border-border/70 bg-surface p-1.5 pl-3"
      onSubmit={(event) => {
        event.preventDefault();
        void launch();
      }}
    >
      <Input
        variant="embedded-compact"
        aria-label={t("compute:launch.name")}
        placeholder={t("compute:launch.name")}
        value={name}
        onChange={(event) => setName(event.target.value)}
      />
      <Select
        value={hardware}
        options={hardwareOptions}
        size="compact"
        variant="menu"
        popupSizing="content"
        label={t("compute:launch.hardware")}
        onValueChange={setHardware}
      />
      <Popover>
        <PopoverTrigger
          render={
            <Button
              variant="ghost-muted"
              size="icon-xs"
              aria-label={t("compute:launch.options")}
              title={t("compute:launch.options")}
            />
          }
        >
          <SlidersHorizontal size={14} />
        </PopoverTrigger>
        <PopoverContent variant="menu" side="bottom">
          <label className="flex h-7 items-center justify-between gap-3 px-2">
            {t("compute:launch.highMem")}
            <Switch checked={highMem} onCheckedChange={setHighMem} />
          </label>
          {gpu && (
            <>
              <label className="flex h-7 items-center justify-between gap-3 px-2">
                <span className="shrink-0">{t("compute:launch.minVram")}</span>
                <span className="w-16">
                  <Input
                    variant="menu"
                    type="number"
                    min="0"
                    placeholder={t("compute:launch.any")}
                    value={minVramGb}
                    onChange={(event) => setMinVramGb(event.target.value)}
                  />
                </span>
              </label>
              <label className="flex h-7 items-center justify-between gap-3 px-2">
                <span className="shrink-0">{t("compute:launch.retries")}</span>
                <span className="w-16">
                  <Input
                    variant="menu"
                    type="number"
                    min="1"
                    max="10"
                    value={maxRetries}
                    onChange={(event) => setMaxRetries(event.target.value)}
                  />
                </span>
              </label>
            </>
          )}
        </PopoverContent>
      </Popover>
      <Button size="compact" type="submit" disabled={disabled}>
        {launching && <Spinner size="xs" />}
        {t("compute:launch.submit")}
      </Button>
    </form>
  );
}
