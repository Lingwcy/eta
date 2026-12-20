import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  AlertCircle,
  Cpu,
  Network,
  Plus,
  Puzzle,
  RefreshCw,
  Shield,
  Terminal,
  Trash2,
  Zap,
} from "lucide-react";
import { getOwn, type ComputeSnapshot, type ComputeSwitchImpact } from "@eta/compute/types";
import { DesktopLayout } from "@/components/desktop-layout";
import { NavigationRail } from "@/components/sidebar/navigation-rail";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Spinner } from "@/components/ui/spinner";
import { AddAccountForm } from "./add-account-form";
import { ComputeSidebar } from "./compute-sidebar";
import { ConsolePanel } from "./console-panel";
import { CostGuardPanel } from "./cost-guard-panel";
import { PluginsPanel } from "./plugins-panel";
import { RuntimesPanel } from "./runtimes-panel";
import { TunnelsPanel } from "./tunnels-panel";

type SectionTab = "runtimes" | "guard" | "tunnels" | "plugins" | "console";

interface Props {
  active?: boolean;
  inspectorOpen?: boolean;
  onSchedules?: () => void;
  onSettings: (category?: string) => void;
  onOpenBrowserUrl: (url: string) => void;
  onClose: () => void;
}

export function DesktopCompute({
  active = true,
  inspectorOpen,
  onSchedules,
  onSettings,
  onOpenBrowserUrl,
  onClose,
}: Props) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");

  const [snapshot, setSnapshot] = useState<ComputeSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [section, setSection] = useState<SectionTab>("runtimes");
  const [tunnelTargetSession, setTunnelTargetSession] = useState<string | undefined>(undefined);
  const [showAddAccount, setShowAddAccount] = useState(false);
  const [pendingSwitch, setPendingSwitch] = useState<{
    targetId: string;
    targetLabel: string;
    impact: ComputeSwitchImpact;
  } | null>(null);

  const loadSnapshot = useCallback(async (shouldRefresh: boolean, isCancelled: () => boolean) => {
    setLoading(true);
    setActionError(null);
    try {
      const initial = await window.eta.computeSnapshot();
      if (!isCancelled()) setSnapshot(initial);
      if (shouldRefresh) {
        const refreshed = await window.eta.computeRefresh();
        if (!isCancelled()) setSnapshot(refreshed);
      }
    } catch (error) {
      if (!isCancelled()) setActionError(error instanceof Error ? error.message : String(error));
    } finally {
      if (!isCancelled()) setLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void loadSnapshot(true, () => cancelled);
    const unsubscribe = window.eta.subscribeCompute(() => {
      void window.eta
        .computeSnapshot()
        .then((next) => {
          if (!cancelled) setSnapshot(next);
        })
        .catch(() => {});
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [loadSnapshot]);

  useEffect(() => {
    if (!active) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) {
        if (pendingSwitch) setPendingSwitch(null);
        else if (showAddAccount) setShowAddAccount(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [active, showAddAccount, pendingSwitch]);

  const activeAccountId = snapshot?.activeAccountId ?? null;
  const activeAccount =
    snapshot?.accounts.find((account) => account.id === activeAccountId) ?? null;
  const activeUsage = getOwn(snapshot?.usage, activeAccountId);
  const activeSessions = getOwn(snapshot?.sessions, activeAccountId) ?? [];
  const activeError = getOwn(snapshot?.errors, activeAccountId);
  const activeAccountTunnels = (snapshot?.tunnels ?? []).filter(
    (tunnel) =>
      tunnel.accountId === activeAccountId &&
      (tunnel.status === "starting" || tunnel.status === "active"),
  );

  const runAction = async <T,>(fn: () => Promise<T>): Promise<T | undefined> => {
    setBusy(true);
    setActionError(null);
    try {
      return await fn();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error));
      return undefined;
    } finally {
      setBusy(false);
    }
  };

  const handleRequestSelectAccount = async (targetId: string, targetLabel: string) => {
    if (targetId === activeAccountId) {
      setShowAddAccount(false);
      return;
    }
    const impact = await runAction(() => window.eta.computePreviewSwitch(targetId));
    if (!impact) return;
    if (
      impact.activeSessionCount > 0 ||
      impact.activeTunnelCount > 0 ||
      impact.runningPluginCount > 0
    ) {
      setPendingSwitch({ targetId, targetLabel, impact });
      return;
    }
    const next = await runAction(() => window.eta.computeSelectAccount(targetId));
    if (next) {
      setSnapshot(next);
      setShowAddAccount(false);
    }
  };

  const handleConfirmSwitch = async () => {
    if (!pendingSwitch) return;
    const { targetId } = pendingSwitch;
    setPendingSwitch(null);
    const next = await runAction(() => window.eta.computeSelectAccount(targetId));
    if (next) {
      setSnapshot(next);
      setShowAddAccount(false);
    }
  };

  const navTabs: Array<{ id: SectionTab; label: string; icon: typeof Cpu; badge?: string }> = [
    {
      id: "runtimes",
      label: zh ? "实例与配额" : "Runtimes",
      icon: Cpu,
      badge: activeSessions.length ? String(activeSessions.length) : undefined,
    },
    {
      id: "guard",
      label: zh ? "费用守卫" : "Cost Guard",
      icon: Shield,
      badge: activeAccount?.costGuard.enabled ? "ON" : undefined,
    },
    {
      id: "tunnels",
      label: zh ? "端口转发" : "Port Forwards",
      icon: Network,
      badge: activeAccountTunnels.length ? String(activeAccountTunnels.length) : undefined,
    },
    { id: "plugins", label: zh ? "插件与模型部署" : "Plugins", icon: Puzzle },
    { id: "console", label: zh ? "控制台" : "Console", icon: Terminal },
  ];

  return (
    <DesktopLayout
      collapsed={false}
      inspectorOpen={inspectorOpen}
      sidebar={
        <>
          <NavigationRail
            computeActive
            onSchedules={onSchedules}
            onHome={onClose}
            onSettings={onSettings}
          />
          <ComputeSidebar
            zh={zh}
            snapshot={snapshot}
            activeAccountId={activeAccountId}
            addingAccount={showAddAccount}
            onToggleAdd={() => setShowAddAccount((value) => !value)}
            onSelectAccount={(id, label) => void handleRequestSelectAccount(id, label)}
          />
        </>
      }
    >
      <ScrollArea className="flex-1">
        <div className="mx-auto flex max-w-4xl flex-col gap-5 px-8 py-7">
          <div className="flex items-start justify-between gap-4">
            <div className="flex flex-col gap-1">
              <div className="flex items-center gap-2">
                <Cpu size={18} className="text-subtle" aria-hidden="true" />
                <h1 className="text-lg font-semibold text-heading">
                  {showAddAccount
                    ? zh
                      ? "连接 Colab 账号"
                      : "Connect Colab account"
                    : (activeAccount?.label ?? (zh ? "计算资源" : "Compute"))}
                </h1>
              </div>
              <p className="text-xs text-subtle">
                {showAddAccount
                  ? zh
                    ? "复用本地 google-colab-cli 配置，可为多个账号指定不同的 sessions.json 路径实现隔离。"
                    : "Uses google-colab-cli credentials. Set a distinct sessions.json path per account for multi-account isolation."
                  : activeAccount
                    ? `${activeAccount.provider.toUpperCase()} · ${activeAccount.authStrategy.toUpperCase()} · ${activeAccount.configPath}`
                    : zh
                      ? "管理 Google Colab 账号、CU 配额、费用守卫、端口转发与模型部署插件。"
                      : "Manage Google Colab accounts, CU balance, cost guards, port forwards, and runtime plugins."}
              </p>
            </div>
            <div className="flex items-center gap-2">
              {!showAddAccount && activeAccount && (
                <>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy || loading}
                    onClick={async () => {
                      const next = await runAction(() => window.eta.computeRefresh());
                      if (next) setSnapshot(next);
                    }}
                  >
                    {busy || loading ? <Spinner size="sm" /> : <RefreshCw size={14} />}
                    <span>{zh ? "刷新全部" : "Refresh"}</span>
                  </Button>
                  <Button
                    variant="ghost-destructive"
                    size="icon-sm"
                    title={zh ? "移除账号" : "Remove account"}
                    aria-label={zh ? "移除账号" : "Remove account"}
                    disabled={busy}
                    onClick={async () => {
                      const next = await runAction(() =>
                        window.eta.computeRemoveAccount(activeAccount.id),
                      );
                      if (next) setSnapshot(next);
                    }}
                  >
                    <Trash2 size={14} />
                  </Button>
                </>
              )}
              <Button
                variant={showAddAccount ? "outline" : "default"}
                size="sm"
                onClick={() => setShowAddAccount((value) => !value)}
              >
                {showAddAccount ? (
                  <span>{zh ? "返回" : "Back"}</span>
                ) : (
                  <>
                    <Plus size={14} />
                    <span>{zh ? "添加账号" : "Add account"}</span>
                  </>
                )}
              </Button>
            </div>
          </div>

          {pendingSwitch && (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-brand/40 bg-surface-subtle px-4 py-3 text-xs"
            >
              <div className="flex flex-col gap-0.5">
                <span className="font-medium text-heading">
                  {zh
                    ? `切换到「${pendingSwitch.targetLabel}」前请注意：`
                    : `Resources still active before switching to ${pendingSwitch.targetLabel}:`}
                </span>
                <span className="text-subtle">
                  {zh
                    ? `当前账号有 ${pendingSwitch.impact.activeSessionCount} 个活跃实例（${pendingSwitch.impact.affectedSessions.join(", ")}）、${pendingSwitch.impact.activeTunnelCount} 条端口转发。切换视角不会终止它们，后台费用守卫将继续运行。`
                    : `${pendingSwitch.impact.activeSessionCount} active runtime(s) (${pendingSwitch.impact.affectedSessions.join(", ")}), ${pendingSwitch.impact.activeTunnelCount} active tunnel(s). Switching keeps them running in the background.`}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <Button variant="ghost" size="compact" onClick={() => setPendingSwitch(null)}>
                  {zh ? "取消" : "Cancel"}
                </Button>
                <Button variant="default" size="compact" onClick={() => void handleConfirmSwitch()}>
                  {zh ? "确认切换" : "Switch account"}
                </Button>
              </div>
            </div>
          )}

          {(actionError || activeError || (snapshot && !snapshot.cli.available)) && (
            <div
              role="alert"
              className="flex items-start gap-2.5 rounded-xl border border-border bg-surface-subtle px-4 py-3 text-xs text-danger-text-600"
            >
              <AlertCircle size={15} className="mt-0.5 shrink-0" aria-hidden="true" />
              <div className="flex min-w-0 flex-col gap-1">
                <span className="font-medium">
                  {actionError
                    ? actionError
                    : !snapshot?.cli.available
                      ? zh
                        ? "无法调用 Colab CLI"
                        : "Colab CLI unavailable"
                      : zh
                        ? "读取算力状态失败"
                        : "Failed to read compute status"}
                </span>
                {!actionError && (snapshot?.cli.error || activeError) && (
                  <pre className="whitespace-pre-wrap break-words font-mono text-[11px] opacity-80">
                    {activeError ?? snapshot?.cli.error}
                  </pre>
                )}
              </div>
            </div>
          )}

          {showAddAccount ? (
            <AddAccountForm
              zh={zh}
              busy={busy}
              onCancel={() => setShowAddAccount(false)}
              onSubmit={async (input) => {
                const next = await runAction(() => window.eta.computeAddAccount(input));
                if (next) {
                  setSnapshot(next);
                  setShowAddAccount(false);
                }
              }}
            />
          ) : !activeAccount ? (
            <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-border py-14 text-center">
              <Zap size={24} className="text-subtle" aria-hidden="true" />
              <p className="text-sm font-medium text-heading">
                {zh ? "连接你的第一个算力账号" : "Connect your first compute account"}
              </p>
              <p className="max-w-sm text-xs text-subtle">
                {zh
                  ? "连接 Google Colab 账号后，可管理多账号 CU 配额、目标显存重试、费用守卫、端口转发和 GGUF 模型部署。"
                  : "Connect a Google Colab account to manage CU balances, targeted GPU provisioning, cost guards, port forwarding, and GGUF model deployment."}
              </p>
              <Button variant="default" size="sm" onClick={() => setShowAddAccount(true)}>
                <Plus size={14} />
                <span>{zh ? "连接 Colab" : "Connect Colab"}</span>
              </Button>
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-1 border-b border-border pb-2.5">
                {navTabs.map((tab) => {
                  const Icon = tab.icon;
                  return (
                    <Button
                      key={tab.id}
                      variant="ghost"
                      size="sm"
                      selected={section === tab.id}
                      onClick={() => setSection(tab.id)}
                    >
                      <Icon size={14} aria-hidden="true" />
                      <span>{tab.label}</span>
                      {tab.badge && (
                        <span className="rounded-md bg-surface-subtle px-1.5 py-0.5 text-[10px] font-medium text-subtle">
                          {tab.badge}
                        </span>
                      )}
                    </Button>
                  );
                })}
              </div>

              {section === "runtimes" && (
                <RuntimesPanel
                  zh={zh}
                  accountId={activeAccount.id}
                  cliAvailable={Boolean(snapshot?.cli.available)}
                  busy={busy}
                  usage={activeUsage}
                  sessions={activeSessions}
                  onCreateSession={async (input) => {
                    const next = await runAction(() => window.eta.computeCreateSession(input));
                    if (next) setSnapshot(next);
                  }}
                  onStopSession={async (name) => {
                    const next = await runAction(() =>
                      window.eta.computeStopSession(activeAccount.id, name),
                    );
                    if (next) setSnapshot(next);
                  }}
                  onRestartKernel={async (name) => {
                    const next = await runAction(() =>
                      window.eta.computeRestartKernel(activeAccount.id, name),
                    );
                    if (next) setSnapshot(next);
                  }}
                  onInspectHardware={async (name) => {
                    await runAction(() =>
                      window.eta.computeInspectHardware(activeAccount.id, name),
                    );
                    setSnapshot(await window.eta.computeSnapshot());
                  }}
                  onOpenSessionUrl={async (name) => {
                    const url = await runAction(() =>
                      window.eta.computeSessionUrl(activeAccount.id, name),
                    );
                    if (url) onOpenBrowserUrl(url);
                  }}
                  onJumpToTunnel={(name) => {
                    setTunnelTargetSession(name);
                    setSection("tunnels");
                  }}
                />
              )}

              {section === "guard" && (
                <CostGuardPanel
                  zh={zh}
                  accountId={activeAccount.id}
                  policy={activeAccount.costGuard}
                  events={snapshot?.guardEvents ?? []}
                  busy={busy}
                  onSave={async (patch) => {
                    const next = await runAction(() =>
                      window.eta.computeUpdateCostGuard(activeAccount.id, patch),
                    );
                    if (next) setSnapshot(next);
                  }}
                  onCheckNow={async () => {
                    const next = await runAction(() =>
                      window.eta.computeCheckCostGuard(activeAccount.id),
                    );
                    if (next) setSnapshot(next);
                  }}
                />
              )}

              {section === "tunnels" && (
                <TunnelsPanel
                  zh={zh}
                  accountId={activeAccount.id}
                  sessions={activeSessions}
                  tunnels={snapshot?.tunnels ?? []}
                  defaultSessionName={tunnelTargetSession}
                  busy={busy}
                  onStartTunnel={async (input) => {
                    await runAction(() => window.eta.computeStartTunnel(input));
                    setSnapshot(await window.eta.computeSnapshot());
                  }}
                  onStopTunnel={async (tunnelId) => {
                    const next = await runAction(() => window.eta.computeStopTunnel(tunnelId));
                    if (next) setSnapshot(next);
                  }}
                  onOpenUrl={onOpenBrowserUrl}
                />
              )}

              {section === "plugins" && (
                <PluginsPanel
                  zh={zh}
                  accountId={activeAccount.id}
                  sessions={activeSessions}
                  plugins={snapshot?.plugins ?? []}
                  pluginRuns={snapshot?.pluginRuns ?? []}
                  busy={busy}
                  onRunPlugin={async (input) => {
                    await runAction(() => window.eta.computeRunPlugin(input));
                    setSnapshot(await window.eta.computeSnapshot());
                  }}
                  onSaveCustomPlugin={async (input) => {
                    const next = await runAction(() => window.eta.computeSaveCustomPlugin(input));
                    if (next) setSnapshot(next);
                  }}
                  onRemoveCustomPlugin={async (pluginId) => {
                    const next = await runAction(() =>
                      window.eta.computeRemoveCustomPlugin(pluginId),
                    );
                    if (next) setSnapshot(next);
                  }}
                  onOpenUrl={onOpenBrowserUrl}
                />
              )}

              {section === "console" && (
                <ConsolePanel
                  zh={zh}
                  accountId={activeAccount.id}
                  sessions={activeSessions}
                  onExec={async (input) => {
                    const res = await runAction(() => window.eta.computeExec(input));
                    if (!res) throw new Error("Execution failed");
                    return res;
                  }}
                  onUpload={async (input) => {
                    await runAction(() => window.eta.computeUploadFile(input));
                  }}
                  onDownload={async (input) => {
                    await runAction(() => window.eta.computeDownloadFile(input));
                  }}
                />
              )}
            </>
          )}
        </div>
      </ScrollArea>
    </DesktopLayout>
  );
}
