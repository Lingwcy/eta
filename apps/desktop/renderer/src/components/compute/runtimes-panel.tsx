import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Activity,
  Check,
  Copy,
  ExternalLink,
  Network,
  Play,
  RotateCw,
  SlidersHorizontal,
  Square,
} from "lucide-react";
import {
  COLAB_GPU_VARIANTS,
  COLAB_TPU_VARIANTS,
  type ComputeProviderId,
  type ComputeSession,
  type ComputeTpuVariant,
  type ComputeUsage,
  type CreateComputeSessionInput,
} from "@eta/compute/types";
import { t } from "@/i18n";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { MenuItem, MenuSeparator } from "@/components/ui/menu";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { computePlatform } from "./platforms";
import { ActionMenu, formatAccelerator, formatElapsed, StatusDot } from "./shared";

interface Props {
  accountId: string;
  provider: ComputeProviderId;
  cliAvailable: boolean;
  busy: boolean;
  usage: ComputeUsage | undefined;
  sessions: readonly ComputeSession[];
  onCreateSession: (input: CreateComputeSessionInput) => Promise<unknown>;
  onStartSession: (name: string) => Promise<unknown>;
  onStopSession: (name: string) => Promise<unknown>;
  onRestartKernel: (name: string) => Promise<unknown>;
  onInspectHardware: (name: string) => Promise<unknown>;
  onOpenSessionUrl: (name: string) => Promise<unknown>;
  onForwardPort: (name: string) => void;
}

export function RuntimesPanel({
  accountId,
  provider,
  cliAvailable,
  busy,
  usage,
  sessions,
  onCreateSession,
  onStartSession,
  onStopSession,
  onRestartKernel,
  onInspectHardware,
  onOpenSessionUrl,
  onForwardPort,
}: Props) {
  useTranslation();
  const [pending, setPending] = useState<string | null>(null);
  const [copiedSsh, setCopiedSsh] = useState<string | null>(null);
  const copyTimerRef = useRef<number | undefined>(undefined);
  const platform = computePlatform(provider);
  const capabilities = platform.capabilities;

  useEffect(
    () => () => {
      if (copyTimerRef.current !== undefined) window.clearTimeout(copyTimerRef.current);
    },
    [],
  );

  /** Tracks which runtime row owns the in-flight action so only it shows progress. */
  const act = async (key: string, action: () => Promise<unknown>) => {
    setPending(key);
    try {
      await action();
    } finally {
      setPending(null);
    }
  };

  const copySsh = (sessionName: string, command: string) => {
    void navigator.clipboard?.writeText(command);
    if (copyTimerRef.current !== undefined) window.clearTimeout(copyTimerRef.current);
    setCopiedSsh(sessionName);
    copyTimerRef.current = window.setTimeout(() => {
      setCopiedSsh((curr) => (curr === sessionName ? null : curr));
      copyTimerRef.current = undefined;
    }, 1500);
  };

  return (
    <div className="flex flex-col gap-4">
      <LaunchBar
        accountId={accountId}
        provider={provider}
        disabled={busy || !cliAvailable}
        launching={pending === "launch"}
        onLaunch={(input) => act("launch", () => onCreateSession(input))}
      />

      {sessions.length === 0 ? (
        <p className="rounded-xl bg-contrast/[0.025] py-7 text-center text-xs text-subtle">
          {t("compute:runtimes.empty")}
        </p>
      ) : (
        <Card>
          {sessions.map((session) => {
            const hw = session.hardware;
            const meta = [
              formatAccelerator(session.accelerator),
              session.machineShape,
              session.region,
              session.hourlyCost !== undefined
                ? `${session.hourlyCost.toFixed(2)} ${session.costCurrency ?? capabilities.currencyLabel}/hr`
                : null,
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
            const stopped = session.status === "stopped";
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
                  <p className="mt-0.5 truncate text-xs tabular-nums text-subtle">
                    {meta.join(" · ")}
                    {details.length > 0 && ` — ${details.join(" · ")}`}
                  </p>
                </div>
                {rowBusy && <Spinner size="xs" />}
                {stopped && capabilities.supportsStart ? (
                  <Button
                    variant="ghost-muted"
                    size="icon-xs"
                    aria-label={t("compute:runtimes.start")}
                    title={t("compute:runtimes.start")}
                    disabled={pending !== null}
                    onClick={() =>
                      void act(`start:${session.name}`, () => onStartSession(session.name))
                    }
                  >
                    <Play size={13} />
                  </Button>
                ) : (
                  <Button
                    variant="ghost-muted"
                    size="icon-xs"
                    aria-label={t("compute:runtimes.stop")}
                    title={t("compute:runtimes.stop")}
                    disabled={pending !== null || stopped}
                    onClick={() =>
                      void act(`stop:${session.name}`, () => onStopSession(session.name))
                    }
                  >
                    <Square size={13} />
                  </Button>
                )}
                <ActionMenu
                  label={t("compute:runtimes.actions", { name: session.name })}
                  disabled={pending !== null}
                >
                  <MenuItem
                    onClick={() =>
                      void act(`hw:${session.name}`, () => onInspectHardware(session.name))
                    }
                  >
                    <Activity />
                    {t("compute:runtimes.inspect")}
                  </MenuItem>
                  {capabilities.supportsTunnels && !stopped && (
                    <MenuItem onClick={() => onForwardPort(session.name)}>
                      <Network />
                      {t("compute:runtimes.forward")}
                    </MenuItem>
                  )}
                  {session.sshCommand && (
                    <MenuItem onClick={() => copySsh(session.name, session.sshCommand!)}>
                      {copiedSsh === session.name ? (
                        <Check className="text-success-text-600" />
                      ) : (
                        <Copy />
                      )}
                      {copiedSsh === session.name
                        ? t("compute:runtimes.sshCopied")
                        : t("compute:runtimes.copySsh")}
                    </MenuItem>
                  )}
                  <MenuItem
                    onClick={() =>
                      void act(`url:${session.name}`, () => onOpenSessionUrl(session.name))
                    }
                  >
                    <ExternalLink />
                    {provider === "colab"
                      ? t("compute:runtimes.openColab")
                      : t("compute:runtimes.openConsole")}
                  </MenuItem>
                  {capabilities.supportsRestart && !stopped && (
                    <>
                      <MenuSeparator />
                      <MenuItem
                        onClick={() =>
                          void act(`restart:${session.name}`, () => onRestartKernel(session.name))
                        }
                      >
                        <RotateCw />
                        {t("compute:runtimes.restart")}
                      </MenuItem>
                    </>
                  )}
                </ActionMenu>
              </div>
            );
          })}
        </Card>
      )}

      {usage?.rawText && usage.balance === null && (
        <pre className="whitespace-pre-wrap break-words rounded-xl bg-contrast/[0.035] p-3 font-mono text-[11px] text-subtle">
          {usage.rawText}
        </pre>
      )}
    </div>
  );
}

function LaunchBar({
  accountId,
  provider,
  disabled,
  launching,
  onLaunch,
}: {
  accountId: string;
  provider: ComputeProviderId;
  disabled: boolean;
  launching: boolean;
  onLaunch: (input: CreateComputeSessionInput) => Promise<void>;
}) {
  const platform = computePlatform(provider);
  const options = platform.hardwareOptions;
  const isColab = provider === "colab";
  const [name, setName] = useState("");
  const [hardware, setHardware] = useState(options[0]!.value);
  const [highMem, setHighMem] = useState(false);
  const [minVramGb, setMinVramGb] = useState("");
  const [maxRetries, setMaxRetries] = useState("3");
  const [gpuCount, setGpuCount] = useState("1");
  const [diskGb, setDiskGb] = useState("");
  const [image, setImage] = useState("");
  const [region, setRegion] = useState("");

  useEffect(() => {
    setHardware((current) =>
      options.some((item) => item.value === current) ? current : options[0]!.value,
    );
  }, [provider, options]);

  const colabGpu = isColab && (COLAB_GPU_VARIANTS as readonly string[]).includes(hardware);
  const colabTpu = isColab && (COLAB_TPU_VARIANTS as readonly string[]).includes(hardware);

  const launch = async () => {
    const vram = Number(minVramGb.trim());
    const retries = Number(maxRetries.trim());
    const count = Number(gpuCount.trim());
    const disk = Number(diskGb.trim());
    await onLaunch({
      accountId,
      ...(name.trim() ? { name: name.trim() } : {}),
      ...(isColab
        ? {
            ...(colabGpu ? { gpu: hardware } : {}),
            ...(colabTpu ? { tpu: hardware as ComputeTpuVariant } : {}),
            ...(highMem ? { highMem: true } : {}),
            ...(colabGpu && minVramGb.trim() && Number.isFinite(vram) && vram > 0
              ? {
                  minVramGb: vram,
                  maxRetries: Number.isFinite(retries) && retries > 0 ? retries : 3,
                }
              : {}),
          }
        : {
            gpu: hardware,
            ...(Number.isInteger(count) && count > 1 ? { gpuCount: count } : {}),
            ...(image.trim() ? { image: image.trim() } : {}),
            ...(diskGb.trim() && Number.isInteger(disk) && disk >= 0 ? { diskGb: disk } : {}),
            ...(region.trim() ? { region: region.trim() } : {}),
            ...(provider === "vast" && minVramGb.trim() && Number.isFinite(vram) && vram > 0
              ? { minVramGb: vram }
              : {}),
          }),
    });
    setName("");
  };

  return (
    <form
      className="flex items-center gap-1.5 rounded-xl bg-contrast/[0.035] p-1.5 transition-colors duration-(--eta-duration-fast) focus-within:bg-contrast/[0.05]"
      onSubmit={(event) => {
        event.preventDefault();
        void launch();
      }}
    >
      <div className="min-w-0 flex-1">
        <Input
          variant="menu"
          aria-label={t("compute:launch.name")}
          placeholder={t("compute:launch.name")}
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </div>
      <div className="shrink-0">
        <Select
          value={hardware}
          options={options}
          size="compact"
          variant="menu"
          popupSizing="content"
          label={t("compute:launch.hardware")}
          onValueChange={setHardware}
        />
      </div>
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
          {isColab ? (
            <>
              <label className="flex h-7 items-center justify-between gap-3 px-2">
                {t("compute:launch.highMem")}
                <Switch checked={highMem} onCheckedChange={setHighMem} />
              </label>
              {colabGpu && (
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
            </>
          ) : (
            <>
              <label className="flex h-7 items-center justify-between gap-3 px-2">
                <span className="shrink-0">{t("compute:launch.gpuCount")}</span>
                <span className="w-16">
                  <Input
                    variant="menu"
                    type="number"
                    min="1"
                    max={provider === "autodl" ? "4" : "8"}
                    value={gpuCount}
                    onChange={(event) => setGpuCount(event.target.value)}
                  />
                </span>
              </label>
              <label className="flex h-7 items-center justify-between gap-3 px-2">
                <span className="shrink-0">{t("compute:launch.diskGb")}</span>
                <span className="w-16">
                  <Input
                    variant="menu"
                    type="number"
                    min="0"
                    placeholder={t("compute:launch.any")}
                    value={diskGb}
                    onChange={(event) => setDiskGb(event.target.value)}
                  />
                </span>
              </label>
              {provider === "vast" && (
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
              )}
              <label className="flex h-7 items-center justify-between gap-3 px-2">
                <span className="shrink-0">{t("compute:launch.image")}</span>
                <span className="w-28">
                  <Input
                    variant="menu"
                    placeholder={provider === "autodl" ? "image-uuid" : "default"}
                    value={image}
                    onChange={(event) => setImage(event.target.value)}
                  />
                </span>
              </label>
              {provider !== "vast" && (
                <label className="flex h-7 items-center justify-between gap-3 px-2">
                  <span className="shrink-0">{t("compute:launch.region")}</span>
                  <span className="w-28">
                    <Input
                      variant="menu"
                      placeholder={t("compute:launch.any")}
                      value={region}
                      onChange={(event) => setRegion(event.target.value)}
                    />
                  </span>
                </label>
              )}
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
