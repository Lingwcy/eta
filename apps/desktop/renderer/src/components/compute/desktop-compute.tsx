import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Cpu, CreditCard, Plus, RefreshCw, Trash2 } from "lucide-react";
import { getOwn, type ComputeSnapshot, type ComputeSwitchImpact } from "@eta/compute/types";
import { t } from "@/i18n";
import { localizedMessage, type Message } from "@/i18n/messages";
import { DesktopLayout } from "@/components/desktop-layout";
import { NavigationRail } from "@/components/sidebar/navigation-rail";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { MenuItem, MenuSeparator } from "@/components/ui/menu";
import { Dialog, DialogContent, DialogFooter, DialogHeader } from "@/components/ui/dialog";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ToastNotice, ToastScope } from "@/components/ui/toast";
import { AddAccountDialog } from "./add-account-dialog";
import { ComputeSidebar } from "./compute-sidebar";
import { ConsolePanel } from "./console-panel";
import { CostGuardPanel } from "./cost-guard-panel";
import { computePlatform } from "./platforms";
import { PluginsPanel } from "./plugins-panel";
import { RuntimesPanel } from "./runtimes-panel";
import { ActionMenu, formatNumber } from "./shared";
import { TunnelsPanel } from "./tunnels-panel";
import { readCachedComputeSnapshot, writeCachedComputeSnapshot } from "../tabs/panel-snapshots";

type Section = "runtimes" | "guard" | "tunnels" | "plugins" | "console";

interface PendingSwitch {
  targetId: string;
  targetLabel: string;
  impact: ComputeSwitchImpact;
}

interface Props {
  active?: boolean;
  inspectorOpen?: boolean;
  onSchedules?: () => void;
  onPlugins?: () => void;
  onSettings: (category?: string) => void;
  onOpenBrowserUrl: (url: string) => void;
  onClose: () => void;
}

export function DesktopCompute({
  active = true,
  inspectorOpen,
  onSchedules,
  onPlugins,
  onSettings,
  onOpenBrowserUrl,
  onClose,
}: Props) {
  useTranslation();
  const [snapshot, setSnapshot] = useState<ComputeSnapshot | null>(() =>
    readCachedComputeSnapshot(),
  );
  const [loading, setLoading] = useState(() => !readCachedComputeSnapshot());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Message | null>(null);
  const [section, setSection] = useState<Section>("runtimes");
  const [tunnelTarget, setTunnelTarget] = useState<string>();
  const [adding, setAdding] = useState(false);
  const [pendingSwitch, setPendingSwitch] = useState<PendingSwitch | null>(null);

  const commitSnapshot = useCallback((bridge: Window["eta"], next: ComputeSnapshot) => {
    writeCachedComputeSnapshot(bridge, next);
    setSnapshot(next);
  }, []);

  const load = useCallback(
    async (refresh: boolean, isCancelled: () => boolean) => {
      const bridge = window.eta;
      setLoading(true);
      try {
        const initial = await bridge.computeSnapshot();
        if (!isCancelled()) commitSnapshot(bridge, initial);
        if (refresh) {
          const refreshed = await bridge.computeRefresh();
          if (!isCancelled()) commitSnapshot(bridge, refreshed);
        }
      } catch (cause) {
        if (!isCancelled()) setError(cause instanceof Error ? cause.message : String(cause));
      } finally {
        if (!isCancelled()) setLoading(false);
      }
    },
    [commitSnapshot],
  );

  useEffect(() => {
    let cancelled = false;
    const bridge = window.eta;
    void load(true, () => cancelled);
    const unsubscribe = bridge.subscribeCompute(() => {
      void bridge
        .computeSnapshot()
        .then((next) => {
          if (!cancelled) commitSnapshot(bridge, next);
        })
        .catch(() => {});
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [commitSnapshot, load]);

  /** Runs one IPC action, surfacing its failure as a toast instead of throwing. */
  const run = async <T,>(action: () => Promise<T>): Promise<T | undefined> => {
    setBusy(true);
    setError(null);
    try {
      return await action();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      return undefined;
    } finally {
      setBusy(false);
    }
  };
  const apply = async (action: () => Promise<ComputeSnapshot>) => {
    const bridge = window.eta;
    const next = await run(action);
    if (next) commitSnapshot(bridge, next);
    return Boolean(next);
  };
  const resync = async (action: () => Promise<unknown>) => {
    const bridge = window.eta;
    await run(action);
    commitSnapshot(bridge, await bridge.computeSnapshot());
  };

  const activeAccountId = snapshot?.activeAccountId ?? null;
  const account = snapshot?.accounts.find((item) => item.id === activeAccountId) ?? null;
  const platform = account ? computePlatform(account.provider) : null;
  const capabilities = platform?.capabilities;
  const usage = getOwn(snapshot?.usage, activeAccountId);
  const currencyLabel = usage?.currencyLabel ?? capabilities?.currencyLabel ?? "CU";
  const sessions = getOwn(snapshot?.sessions, activeAccountId) ?? [];
  const providerReady = capabilities?.kind === "api" ? true : Boolean(snapshot?.cli.available);
  const problem =
    getOwn(snapshot?.errors, activeAccountId) ??
    (account?.provider === "colab" && snapshot && !snapshot.cli.available
      ? (snapshot.cli.error ?? t("compute:account.cliUnavailable"))
      : null);

  const sectionOptions: Array<{ value: Section; label: string }> = [
    { value: "runtimes", label: t("compute:section.runtimes") },
    { value: "guard", label: t("compute:section.guard") },
    ...(capabilities?.supportsTunnels
      ? [{ value: "tunnels" as const, label: t("compute:section.tunnels") }]
      : []),
    ...(capabilities?.supportsExec
      ? [
          { value: "plugins" as const, label: t("compute:section.plugins") },
          { value: "console" as const, label: t("compute:section.console") },
        ]
      : []),
  ];
  const visibleSection = sectionOptions.some((item) => item.value === section)
    ? section
    : "runtimes";

  useEffect(() => {
    if (account && visibleSection !== section) {
      setSection("runtimes");
    }
  }, [account, visibleSection, section]);

  const selectAccount = async (targetId: string, targetLabel: string) => {
    if (targetId === activeAccountId) return;
    const impact = await run(() => window.eta.computePreviewSwitch(targetId));
    if (!impact) return;
    if (impact.activeSessionCount || impact.activeTunnelCount || impact.runningPluginCount) {
      setPendingSwitch({ targetId, targetLabel, impact });
      return;
    }
    await apply(() => window.eta.computeSelectAccount(targetId));
  };

  const balance = formatNumber(usage?.balance);
  const burn = formatNumber(usage?.burnRatePerHour);
  const hours = formatNumber(usage?.estimatedHoursRemaining, 1);
  const spent = formatNumber(usage?.spentSinceBaseline);
  const usageDetail = [
    burn ? t("compute:usage.burnRate", { value: burn, unit: currencyLabel }) : null,
    hours ? t("compute:usage.hoursLeft", { value: hours }) : null,
    spent && usage?.spentSinceBaseline
      ? t("compute:usage.spent", { value: spent, unit: currencyLabel })
      : null,
  ].filter(Boolean);

  return (
    <DesktopLayout
      inspectorOpen={inspectorOpen}
      sidebar={
        <>
          <NavigationRail
            computeActive
            onSchedules={onSchedules}
            onPlugins={onPlugins}
            onHome={onClose}
            onSettings={onSettings}
          />
          <ComputeSidebar
            snapshot={snapshot}
            activeAccountId={activeAccountId}
            onAddAccount={() => setAdding(true)}
            onSelectAccount={(id, label) => void selectAccount(id, label)}
          />
        </>
      }
    >
      <ToastScope active={active}>
        <ToastNotice message={error} title={localizedMessage("compute:action.failed")} />
        <ScrollArea className="flex-1">
          <div className="mx-auto w-full max-w-[790px] px-6 pt-6 pb-12 min-[901px]:px-8 min-[901px]:pt-7">
            {account ? (
              <>
                <header className="flex items-center justify-between gap-4">
                  <h2
                    className="min-w-0 truncate text-[20px] font-semibold tracking-tight text-heading"
                    title={account.configPath}
                  >
                    {account.label}
                  </h2>
                  <div className="flex shrink-0 items-center gap-1">
                    <Button
                      variant="ghost-muted"
                      size="icon-xs"
                      aria-label={t("compute:account.refresh")}
                      title={t("compute:account.refresh")}
                      disabled={busy || loading}
                      onClick={() => void apply(() => window.eta.computeRefresh())}
                    >
                      {loading ? <Spinner size="xs" /> : <RefreshCw size={13.5} />}
                    </Button>
                    <ActionMenu label={t("compute:account.actions")}>
                      <MenuItem
                        onClick={() => void window.eta.openExternalUrl(capabilities!.billingUrl)}
                      >
                        <CreditCard />
                        {account.provider === "colab"
                          ? t("compute:account.manageCu")
                          : t("compute:account.manageBilling")}
                      </MenuItem>
                      <MenuSeparator />
                      <MenuItem
                        destructive
                        disabled={busy}
                        onClick={() =>
                          void apply(() => window.eta.computeRemoveAccount(account.id))
                        }
                      >
                        <Trash2 />
                        {t("compute:account.remove")}
                      </MenuItem>
                    </ActionMenu>
                  </div>
                </header>

                <div className="mt-1 flex flex-wrap items-baseline gap-x-3 gap-y-1">
                  {balance ? (
                    <span className="text-lg font-semibold tabular-nums text-heading">
                      {balance}{" "}
                      <span className="text-xs font-normal text-subtle">{currencyLabel}</span>
                    </span>
                  ) : (
                    <span className="text-sm text-subtle">
                      {loading ? "—" : t("compute:usage.unavailable")}
                    </span>
                  )}
                  {usageDetail.length > 0 && (
                    <span className="text-xs tabular-nums text-subtle">
                      {usageDetail.join(" · ")}
                    </span>
                  )}
                </div>

                {problem && (
                  <div className="mt-3" title={problem}>
                    <Alert size="compact">
                      <span className="line-clamp-2 min-w-0 break-words">{problem}</span>
                    </Alert>
                  </div>
                )}

                <div className="mt-4">
                  <Tabs
                    value={visibleSection}
                    onValueChange={(next) => {
                      if (
                        next === "runtimes" ||
                        next === "guard" ||
                        next === "tunnels" ||
                        next === "plugins" ||
                        next === "console"
                      ) {
                        setSection(next);
                      }
                    }}
                  >
                    <TabsList variant="segmented" aria-label={t("compute:section.label")}>
                      {sectionOptions.map((option) => (
                        <TabsTrigger key={option.value} variant="segmented" value={option.value}>
                          {option.label}
                        </TabsTrigger>
                      ))}
                    </TabsList>
                  </Tabs>
                </div>

                <div className="mt-4">
                  {visibleSection === "runtimes" && (
                    <RuntimesPanel
                      accountId={account.id}
                      provider={account.provider}
                      cliAvailable={providerReady}
                      busy={busy}
                      usage={usage}
                      sessions={sessions}
                      onCreateSession={(input) =>
                        apply(() => window.eta.computeCreateSession(input))
                      }
                      onStartSession={(name) =>
                        apply(() => window.eta.computeStartSession(account.id, name))
                      }
                      onStopSession={(name) =>
                        apply(() => window.eta.computeStopSession(account.id, name))
                      }
                      onRestartKernel={(name) =>
                        apply(() => window.eta.computeRestartKernel(account.id, name))
                      }
                      onInspectHardware={(name) =>
                        resync(() => window.eta.computeInspectHardware(account.id, name))
                      }
                      onOpenSessionUrl={async (name) => {
                        const url = await run(() => window.eta.computeSessionUrl(account.id, name));
                        if (url) onOpenBrowserUrl(url);
                      }}
                      onForwardPort={(name) => {
                        setTunnelTarget(name);
                        setSection("tunnels");
                      }}
                    />
                  )}
                  {visibleSection === "guard" && (
                    <CostGuardPanel
                      accountId={account.id}
                      currencyLabel={currencyLabel}
                      policy={account.costGuard}
                      events={snapshot?.guardEvents ?? []}
                      busy={busy}
                      onSave={(patch) =>
                        apply(() => window.eta.computeUpdateCostGuard(account.id, patch))
                      }
                      onCheckNow={() => apply(() => window.eta.computeCheckCostGuard(account.id))}
                    />
                  )}
                  {visibleSection === "tunnels" && (
                    <TunnelsPanel
                      accountId={account.id}
                      sessions={sessions}
                      tunnels={snapshot?.tunnels ?? []}
                      preferredSession={tunnelTarget}
                      busy={busy}
                      onStartTunnel={(input) => resync(() => window.eta.computeStartTunnel(input))}
                      onStopTunnel={(id) => apply(() => window.eta.computeStopTunnel(id))}
                      onOpenUrl={onOpenBrowserUrl}
                    />
                  )}
                  {visibleSection === "plugins" && (
                    <PluginsPanel
                      accountId={account.id}
                      sessions={sessions}
                      plugins={snapshot?.plugins ?? []}
                      pluginRuns={snapshot?.pluginRuns ?? []}
                      busy={busy}
                      onRunPlugin={(input) => resync(() => window.eta.computeRunPlugin(input))}
                      onSaveCustomPlugin={(input) =>
                        apply(() => window.eta.computeSaveCustomPlugin(input))
                      }
                      onRemoveCustomPlugin={(id) =>
                        apply(() => window.eta.computeRemoveCustomPlugin(id))
                      }
                      onOpenUrl={onOpenBrowserUrl}
                    />
                  )}
                  {visibleSection === "console" && (
                    <ConsolePanel
                      accountId={account.id}
                      sessions={sessions}
                      onExec={(input) => run(() => window.eta.computeExec(input))}
                      onUpload={async (input) =>
                        (await run(() => window.eta.computeUploadFile(input))) !== undefined
                      }
                      onDownload={async (input) =>
                        (await run(() => window.eta.computeDownloadFile(input))) !== undefined
                      }
                    />
                  )}
                </div>
              </>
            ) : snapshot ? (
              <div className="flex flex-col items-center gap-3 py-24 text-center">
                <div className="flex size-10 items-center justify-center rounded-xl bg-contrast/[0.04] text-subtle">
                  <Cpu size={19} strokeWidth={1.6} aria-hidden="true" />
                </div>
                <p className="text-xs text-subtle">{t("compute:empty.title")}</p>
                <Button size="compact" onClick={() => setAdding(true)}>
                  <Plus size={13.5} />
                  {t("compute:sidebar.addAccount")}
                </Button>
              </div>
            ) : (
              <div className="flex justify-center py-24 motion-safe:animate-[eta-delayed-fade-in_380ms_ease-out_both]">
                <Spinner size="default" />
              </div>
            )}
          </div>
        </ScrollArea>
      </ToastScope>

      <AddAccountDialog
        open={adding}
        busy={busy}
        onOpenChange={setAdding}
        onSubmit={(input) => apply(() => window.eta.computeAddAccount(input))}
      />

      <Dialog
        open={pendingSwitch !== null}
        onOpenChange={(open) => {
          if (!open) setPendingSwitch(null);
        }}
      >
        {pendingSwitch && (
          <DialogContent variant="compact-form">
            <div className="flex flex-col gap-3">
              <DialogHeader
                title={t("compute:switch.title", { label: pendingSwitch.targetLabel })}
                closeLabel={t("compute:action.cancel")}
              />
              <p className="text-xs/5 text-subtle">
                {t("compute:switch.body", {
                  sessions: pendingSwitch.impact.activeSessionCount,
                  tunnels: pendingSwitch.impact.activeTunnelCount,
                })}
              </p>
              <DialogFooter>
                <Button variant="ghost-muted" size="compact" onClick={() => setPendingSwitch(null)}>
                  {t("compute:action.cancel")}
                </Button>
                <Button
                  size="compact"
                  onClick={() => {
                    const { targetId } = pendingSwitch;
                    setPendingSwitch(null);
                    void apply(() => window.eta.computeSelectAccount(targetId));
                  }}
                >
                  {t("compute:switch.confirm")}
                </Button>
              </DialogFooter>
            </div>
          </DialogContent>
        )}
      </Dialog>
    </DesktopLayout>
  );
}
