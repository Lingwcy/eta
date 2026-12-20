import { useState } from "react";
import {
  Activity,
  CheckCircle2,
  ExternalLink,
  Network,
  Plus,
  RotateCw,
  Square,
} from "lucide-react";
import {
  COLAB_GPU_VARIANTS,
  COLAB_TPU_VARIANTS,
  type ComputeAccelerator,
  type ComputeSession,
  type ComputeUsage,
  type CreateComputeSessionInput,
  type ComputeGpuVariant,
  type ComputeTpuVariant,
} from "@eta/compute/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { SELECT_CLASS_NAME } from "./shared";

function formatAccelerator(accelerator: ComputeAccelerator): string {
  const base =
    accelerator.kind === "cpu"
      ? "CPU"
      : accelerator.variant
        ? `${accelerator.kind.toUpperCase()} · ${accelerator.variant}`
        : accelerator.kind.toUpperCase();
  return accelerator.highMem ? `${base} (High-RAM)` : base;
}

function formatDuration(startedAt: number | undefined): string | null {
  if (!startedAt) return null;
  const mins = Math.max(0, Math.floor((Date.now() - startedAt) / 60_000));
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  return `${hrs}h ${mins % 60}m`;
}

interface Props {
  zh: boolean;
  accountId: string;
  cliAvailable: boolean;
  busy: boolean;
  usage: ComputeUsage | undefined;
  sessions: readonly ComputeSession[];
  onCreateSession: (input: CreateComputeSessionInput) => Promise<void>;
  onStopSession: (sessionName: string) => Promise<void>;
  onRestartKernel: (sessionName: string) => Promise<void>;
  onInspectHardware: (sessionName: string) => Promise<void>;
  onOpenSessionUrl: (sessionName: string) => Promise<void>;
  onJumpToTunnel: (sessionName: string) => void;
}

export function RuntimesPanel({
  zh,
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
  onJumpToTunnel,
}: Props) {
  const [sessionName, setSessionName] = useState("");
  const [hardware, setHardware] = useState<string>("cpu");
  const [highMem, setHighMem] = useState(false);
  const [minVramGb, setMinVramGb] = useState("");
  const [maxRetries, setMaxRetries] = useState("3");
  const [activeOp, setActiveOp] = useState<string | null>(null);

  const isGpu = (COLAB_GPU_VARIANTS as readonly string[]).includes(hardware);
  const isTpu = (COLAB_TPU_VARIANTS as readonly string[]).includes(hardware);

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    const parsedVram = minVramGb.trim() ? Number(minVramGb.trim()) : undefined;
    const parsedRetries = maxRetries.trim() ? Number(maxRetries.trim()) : undefined;
    await onCreateSession({
      accountId,
      ...(sessionName.trim() ? { name: sessionName.trim() } : {}),
      ...(isGpu ? { gpu: hardware as ComputeGpuVariant } : {}),
      ...(isTpu ? { tpu: hardware as ComputeTpuVariant } : {}),
      ...(highMem ? { highMem: true } : {}),
      ...(isGpu && parsedVram && Number.isFinite(parsedVram) && parsedVram > 0
        ? {
            minVramGb: parsedVram,
            maxRetries: parsedRetries && Number.isFinite(parsedRetries) ? parsedRetries : 3,
          }
        : {}),
    });
    setSessionName("");
  };

  const runSessionAction = async (key: string, fn: () => Promise<void>) => {
    setActiveOp(key);
    try {
      await fn();
    } finally {
      setActiveOp(null);
    }
  };

  return (
    <div className="flex flex-col gap-5">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <MetricCard
          label={zh ? "剩余 CU" : "Remaining CU"}
          value={
            usage?.balance !== null && usage?.balance !== undefined ? usage.balance.toFixed(2) : "—"
          }
          suffix={usage?.currencyLabel ?? "CU"}
        />
        <MetricCard
          label={zh ? "消耗速率" : "Burn rate"}
          value={
            usage?.burnRatePerHour !== null && usage?.burnRatePerHour !== undefined
              ? usage.burnRatePerHour.toFixed(2)
              : "—"
          }
          suffix="CU/hr"
        />
        <MetricCard
          label={zh ? "预计可用" : "Est. remaining"}
          value={
            usage?.estimatedHoursRemaining !== null && usage?.estimatedHoursRemaining !== undefined
              ? `${usage.estimatedHoursRemaining}`
              : "—"
          }
          suffix={zh ? "小时" : "hrs"}
        />
        <MetricCard
          label={zh ? "本次已消耗" : "Session spend"}
          value={
            usage?.spentSinceBaseline !== null && usage?.spentSinceBaseline !== undefined
              ? usage.spentSinceBaseline.toFixed(2)
              : "—"
          }
          suffix="CU"
        />
      </div>

      <section className="flex flex-col gap-3 rounded-xl border border-border bg-surface p-4">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-medium text-heading">
            {zh ? "启动新实例（支持目标显存重试）" : "Launch runtime (targeted hardware)"}
          </h2>
        </div>
        <form onSubmit={(event) => void handleSubmit(event)} className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="min-w-[160px] flex-1">
              <Input
                value={sessionName}
                onChange={(event) => setSessionName(event.target.value)}
                placeholder={zh ? "实例名称（可选）" : "Session name (optional)"}
              />
            </div>
            <select
              value={hardware}
              onChange={(event) => setHardware(event.target.value)}
              aria-label={zh ? "硬件类型" : "Accelerator"}
              className={SELECT_CLASS_NAME}
            >
              <option value="cpu">CPU</option>
              <optgroup label="GPU">
                {COLAB_GPU_VARIANTS.map((gpu) => (
                  <option key={gpu} value={gpu}>
                    {gpu}
                  </option>
                ))}
              </optgroup>
              <optgroup label="TPU">
                {COLAB_TPU_VARIANTS.map((tpu) => (
                  <option key={tpu} value={tpu}>
                    {tpu}
                  </option>
                ))}
              </optgroup>
            </select>
            <label className="flex items-center gap-1.5 text-xs text-subtle">
              <input
                type="checkbox"
                checked={highMem}
                onChange={(event) => setHighMem(event.target.checked)}
              />
              <span>{zh ? "高内存" : "High-RAM"}</span>
            </label>
            <Button variant="default" size="sm" type="submit" disabled={busy || !cliAvailable}>
              {busy ? <Spinner size="sm" /> : <Plus size={14} />}
              <span>{zh ? "启动" : "Launch"}</span>
            </Button>
          </div>

          {isGpu && (
            <div className="flex flex-wrap items-center gap-3 rounded-lg bg-surface-subtle px-3 py-2 text-xs text-subtle">
              <span>{zh ? "显存保底策略：" : "VRAM guard:"}</span>
              <label className="flex items-center gap-1.5">
                <span>{zh ? "最小显存 (GB)" : "Min VRAM (GB)"}</span>
                <div className="w-20">
                  <Input
                    type="number"
                    min="0"
                    step="1"
                    value={minVramGb}
                    onChange={(event) => setMinVramGb(event.target.value)}
                    placeholder={zh ? "不限" : "Any"}
                  />
                </div>
              </label>
              <label className="flex items-center gap-1.5">
                <span>{zh ? "不达标自动释放并重试次数" : "Auto-release retries"}</span>
                <div className="w-16">
                  <Input
                    type="number"
                    min="1"
                    max="10"
                    value={maxRetries}
                    onChange={(event) => setMaxRetries(event.target.value)}
                  />
                </div>
              </label>
            </div>
          )}
        </form>
      </section>

      <section className="flex flex-col gap-3">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-medium text-heading">
            {zh ? "活跃实例" : "Active runtimes"}
          </h2>
          <span className="text-xs text-subtle">{sessions.length}</span>
        </div>

        {sessions.length === 0 ? (
          <div className="rounded-xl border border-border/80 bg-surface-subtle px-4 py-8 text-center text-xs text-subtle">
            {zh ? "当前没有运行中的实例" : "No active runtimes right now"}
          </div>
        ) : (
          <div className="flex flex-col divide-y divide-border rounded-xl border border-border bg-surface">
            {sessions.map((session) => {
              const duration = formatDuration(session.startedAt);
              const hw = session.hardware;
              return (
                <div key={session.id} className="flex flex-col gap-2.5 px-4 py-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex min-w-0 items-center gap-2">
                      <CheckCircle2
                        size={14}
                        className="shrink-0 text-emerald-500"
                        aria-hidden="true"
                      />
                      <span className="truncate text-sm font-medium text-heading">
                        {session.name}
                      </span>
                      <span className="rounded-md bg-surface-subtle px-1.5 py-0.5 text-[11px] text-subtle">
                        {formatAccelerator(session.accelerator)}
                      </span>
                      {duration && <span className="text-[11px] text-subtle">· {duration}</span>}
                      {session.provisionAttempts && session.provisionAttempts > 1 && (
                        <span className="text-[11px] text-subtle">
                          ·{" "}
                          {zh
                            ? `第 ${session.provisionAttempts} 次命中`
                            : `attempt #${session.provisionAttempts}`}
                        </span>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Button
                        variant="ghost"
                        size="compact"
                        disabled={activeOp !== null}
                        onClick={() =>
                          void runSessionAction(`hw:${session.name}`, () =>
                            onInspectHardware(session.name),
                          )
                        }
                      >
                        {activeOp === `hw:${session.name}` ? (
                          <Spinner size="sm" />
                        ) : (
                          <Activity size={13} />
                        )}
                        <span>{zh ? "检测 GPU" : "Inspect"}</span>
                      </Button>
                      <Button
                        variant="ghost"
                        size="compact"
                        onClick={() => onJumpToTunnel(session.name)}
                      >
                        <Network size={13} />
                        <span>{zh ? "转发端口" : "Forward"}</span>
                      </Button>
                      <Button
                        variant="ghost"
                        size="compact"
                        disabled={activeOp !== null}
                        onClick={() =>
                          void runSessionAction(`url:${session.name}`, () =>
                            onOpenSessionUrl(session.name),
                          )
                        }
                      >
                        <ExternalLink size={13} />
                        <span>Colab</span>
                      </Button>
                      <Button
                        variant="ghost"
                        size="compact"
                        disabled={activeOp !== null}
                        onClick={() =>
                          void runSessionAction(`restart:${session.name}`, () =>
                            onRestartKernel(session.name),
                          )
                        }
                      >
                        {activeOp === `restart:${session.name}` ? (
                          <Spinner size="sm" />
                        ) : (
                          <RotateCw size={13} />
                        )}
                        <span>{zh ? "重启内核" : "Restart"}</span>
                      </Button>
                      <Button
                        variant="outline"
                        size="compact"
                        disabled={activeOp !== null}
                        onClick={() =>
                          void runSessionAction(`stop:${session.name}`, () =>
                            onStopSession(session.name),
                          )
                        }
                      >
                        {activeOp === `stop:${session.name}` ? (
                          <Spinner size="sm" />
                        ) : (
                          <Square size={12} />
                        )}
                        <span>{zh ? "停止" : "Stop"}</span>
                      </Button>
                    </div>
                  </div>
                  {(session.machineShape || hw) && (
                    <div className="flex flex-wrap gap-x-4 gap-y-1 pl-5 text-xs text-subtle">
                      {session.machineShape && <span>{session.machineShape}</span>}
                      {hw?.gpuName && <span>GPU: {hw.gpuName}</span>}
                      {hw?.vramTotalGb !== undefined && (
                        <span>
                          VRAM: {hw.vramUsedGb ?? 0} / {hw.vramTotalGb} GB
                        </span>
                      )}
                      {hw?.gpuUtilizationPct !== undefined && (
                        <span>Util: {hw.gpuUtilizationPct}%</span>
                      )}
                      {hw?.ramTotalGb !== undefined && <span>RAM: {hw.ramTotalGb} GB</span>}
                      {hw?.diskFreeGb !== undefined && (
                        <span>
                          {zh ? "可用磁盘" : "Disk free"}: {hw.diskFreeGb} GB
                        </span>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {usage?.rawText && usage.balance === null && (
        <section className="flex flex-col gap-1.5 rounded-xl border border-border bg-surface-subtle p-4">
          <span className="text-xs font-medium text-subtle">
            {zh ? "CLI 原始配额输出" : "Raw CLI usage output"}
          </span>
          <pre className="whitespace-pre-wrap break-words font-mono text-xs text-heading">
            {usage.rawText}
          </pre>
        </section>
      )}
    </div>
  );
}

function MetricCard({ label, value, suffix }: { label: string; value: string; suffix: string }) {
  return (
    <div className="flex flex-col gap-1 rounded-xl border border-border bg-surface px-4 py-3.5">
      <span className="text-xs text-subtle">{label}</span>
      <div className="flex items-baseline gap-1.5">
        <span className="text-2xl font-semibold tabular-nums text-heading">{value}</span>
        <span className="text-xs text-subtle">{suffix}</span>
      </div>
    </div>
  );
}
