import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Blocks,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronRight,
  CircleAlert,
  Copy,
  Download,
  FolderOpen,
  HeartPulse,
  Power,
  PowerOff,
  RefreshCw,
  Trash2,
  Wrench,
  X,
} from "lucide-react";
import type {
  DesktopPluginHealthResult,
  DesktopPluginInfo,
  DesktopPluginTaskProgress,
  DesktopPluginsSnapshot,
} from "../../../../src/shared/plugins.ts";
import { t } from "@/i18n";
import { localizedMessage, type Message } from "@/i18n/messages";
import { DesktopLayout } from "@/components/desktop-layout";
import { MessageMarkdown } from "@/components/chat/message-markdown";
import { NavigationRail } from "@/components/sidebar/navigation-rail";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader } from "@/components/ui/dialog";
import { ScrollArea } from "@/components/ui/scroll-area";
import { SearchInput } from "@/components/ui/search-input";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ToastNotice, ToastScope } from "@/components/ui/toast";
import { cn } from "@/lib/utils";
import { readCachedPluginsSnapshot, writeCachedPluginsSnapshot } from "../tabs/panel-snapshots";
import { PluginIcon } from "./plugin-icon";

function CopyIdButton({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  const [statusMessage, setStatusMessage] = useState("");
  const timerRef = useRef<number | undefined>(undefined);

  useEffect(
    () => () => {
      if (timerRef.current !== undefined) window.clearTimeout(timerRef.current);
    },
    [],
  );

  const handleCopy = () => {
    void navigator.clipboard
      ?.writeText(value)
      .then(() => {
        if (timerRef.current !== undefined) window.clearTimeout(timerRef.current);
        setCopied(true);
        setStatusMessage(t("chat:codeBlock.copied"));
        timerRef.current = window.setTimeout(() => {
          setCopied(false);
          setStatusMessage("");
          timerRef.current = undefined;
        }, 1500);
      })
      .catch(() => {
        setCopied(false);
      });
  };

  return (
    <span className="inline-flex shrink-0 items-center">
      <Button
        variant="ghost-muted"
        size="icon-tiny"
        aria-label={t(copied ? "chat:codeBlock.copied" : "chat:codeBlock.copy")}
        title={t(copied ? "chat:codeBlock.copied" : "chat:codeBlock.copy")}
        onClick={handleCopy}
      >
        {copied ? (
          <Check size={11} strokeWidth={2} className="text-success-text-600" aria-hidden="true" />
        ) : (
          <Copy size={11} strokeWidth={1.85} aria-hidden="true" />
        )}
      </Button>
      <span className="sr-only" role="status">
        {statusMessage}
      </span>
    </span>
  );
}

type DetailTab = "details" | "features" | "runtime";

interface Props {
  active?: boolean;
  inspectorOpen?: boolean;
  onSchedules?: () => void;
  onCompute?: () => void;
  onSettings: (category?: string) => void;
  onClose: () => void;
}

function localizedPluginText(locale: string, en: string, zh?: string): string {
  return locale.startsWith("zh") && zh ? zh : en;
}

function isPluginInstalled(plugin: DesktopPluginInfo): boolean {
  return !plugin.runtime || plugin.runtime.installed;
}

function taskPhaseLabel(task: DesktopPluginTaskProgress): string {
  switch (task.phase) {
    case "downloading-pixi":
      return t("plugins:detail.phaseDownloadingPixi", {
        step: task.step,
        total: task.totalSteps,
      });
    case "installing-env":
      return t("plugins:detail.phaseInstallingEnv", {
        step: task.step,
        total: task.totalSteps,
      });
    case "post-install":
      return t("plugins:detail.phasePostInstall", {
        step: task.step,
        total: task.totalSteps,
      });
    case "uninstalling":
      return t("plugins:detail.phaseUninstalling");
  }
}

function formatHealthValue(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value);
}

function StatusLabel({ plugin }: { plugin: DesktopPluginInfo }) {
  if (plugin.task?.kind === "install") {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs text-muted">
        <Spinner size="xs" />
        {t("plugins:detail.installingRuntime")}
      </span>
    );
  }
  if (plugin.task?.kind === "uninstall") {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs text-muted">
        <Spinner size="xs" />
        {t("plugins:detail.uninstalling")}
      </span>
    );
  }
  if (plugin.status === "enabled") {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs text-success-text-600">
        <span aria-hidden="true" className="size-1.5 rounded-full bg-success-text-500" />
        {t("plugins:detail.statusEnabled")}
      </span>
    );
  }
  if (plugin.status === "error") {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs text-danger-text-600">
        <span aria-hidden="true" className="size-1.5 rounded-full bg-danger-text-500" />
        {t("plugins:detail.statusError")}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-subtle">
      <span aria-hidden="true" className="size-1.5 rounded-full bg-subtle/45" />
      {t("plugins:detail.statusDisabled")}
    </span>
  );
}

function SidebarPluginRow({
  plugin,
  locale,
  selected,
  busy,
  onSelect,
  onQuickInstall,
}: {
  plugin: DesktopPluginInfo;
  locale: string;
  selected: boolean;
  busy: boolean;
  onSelect: () => void;
  onQuickInstall: () => void;
}) {
  const title = localizedPluginText(locale, plugin.name, plugin.nameZh);
  const needsRuntime = Boolean(plugin.runtime && !plugin.runtime.installed);

  const statusText =
    plugin.task?.kind === "install"
      ? t("plugins:sidebar.installing")
      : plugin.task?.kind === "uninstall"
        ? t("plugins:sidebar.uninstalling")
        : plugin.status === "enabled"
          ? t("plugins:sidebar.enabled")
          : plugin.status === "error"
            ? t("plugins:sidebar.error")
            : t("plugins:sidebar.disabled");

  return (
    <div
      className={`flex items-center gap-1.5 rounded-[6px] px-2 py-1.5 transition-colors duration-(--eta-duration-fast) ${
        selected ? "bg-contrast/[0.075] text-heading" : "hover:bg-contrast/[0.045]"
      }`}
    >
      <button
        type="button"
        onClick={onSelect}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-[4px] text-left outline-none focus-visible:ring-2 focus-visible:ring-focus-ring-400"
      >
        <PluginIcon icon={plugin.icon} size="sm" />
        <div className="min-w-0 flex-1">
          <div className="truncate text-[13px]/snug font-medium text-heading">{title}</div>
          <div className="mt-0.5 flex items-center gap-1.5 text-[11px] leading-none text-subtle">
            {plugin.task ? (
              <Spinner size="xs" />
            ) : (
              <span
                aria-hidden="true"
                className={`size-1.5 shrink-0 rounded-full ${
                  plugin.status === "enabled"
                    ? "bg-success-text-500"
                    : plugin.status === "error"
                      ? "bg-danger-text-500"
                      : "bg-subtle/35"
                }`}
              />
            )}
            <span className="truncate">{statusText}</span>
          </div>
        </div>
      </button>
      {needsRuntime && !plugin.task && (
        <Button
          variant="secondary"
          size="compact"
          disabled={busy}
          onClick={(event) => {
            event.stopPropagation();
            onSelect();
            onQuickInstall();
          }}
        >
          {t("plugins:sidebar.installShort")}
        </Button>
      )}
    </div>
  );
}

function SidebarSectionHeader({
  label,
  count,
  open,
  onToggle,
}: {
  label: string;
  count: number;
  open: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      aria-expanded={open}
      onClick={onToggle}
      className="flex w-full cursor-pointer items-center justify-between rounded px-1.5 py-1 text-[11px] font-medium text-muted outline-none transition-colors duration-(--eta-duration-fast) hover:text-heading focus-visible:ring-2 focus-visible:ring-focus-ring-400"
    >
      <span className="flex items-center gap-1">
        <ChevronRight
          size={12}
          aria-hidden="true"
          className={`transition-transform duration-(--eta-duration-fast) motion-reduce:transition-none ${
            open ? "rotate-90" : ""
          }`}
        />
        <span>{label}</span>
      </span>
      <span className="text-[11px] text-subtle/80 tabular-nums">{count}</span>
    </button>
  );
}

export function DesktopPlugins({
  active = true,
  inspectorOpen,
  onSchedules,
  onCompute,
  onSettings,
  onClose,
}: Props) {
  const { i18n } = useTranslation();
  const locale = i18n.language || "en";
  const initialSnapshot = readCachedPluginsSnapshot();
  const [snapshot, setSnapshot] = useState<DesktopPluginsSnapshot | null>(initialSnapshot);
  const [selectedId, setSelectedId] = useState<string | null>(
    () => initialSnapshot?.plugins[0]?.id ?? null,
  );
  const [query, setQuery] = useState("");
  const [installedOpen, setInstalledOpen] = useState(true);
  const [availableOpen, setAvailableOpen] = useState(true);
  const [activeTab, setActiveTab] = useState<DetailTab>("details");
  const [loading, setLoading] = useState(() => !initialSnapshot);
  const [busy, setBusy] = useState(false);
  const [checkingId, setCheckingId] = useState<string | null>(null);
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [confirmUninstall, setConfirmUninstall] = useState<DesktopPluginInfo | null>(null);
  const [healthById, setHealthById] = useState<Record<string, DesktopPluginHealthResult>>({});
  const [error, setError] = useState<Message | null>(null);

  const applySnapshot = useCallback((bridge: Window["eta"], next: DesktopPluginsSnapshot) => {
    writeCachedPluginsSnapshot(bridge, next);
    setSnapshot(next);
    setSelectedId((prev) =>
      prev && next.plugins.some((p) => p.id === prev) ? prev : (next.plugins[0]?.id ?? null),
    );
  }, []);

  const load = useCallback(
    async (isCancelled: () => boolean) => {
      const bridge = window.eta;
      if (!readCachedPluginsSnapshot()) setLoading(true);
      try {
        const next = await bridge.pluginsSnapshot();
        if (!isCancelled()) {
          applySnapshot(bridge, next);
        }
      } catch (cause) {
        if (!isCancelled()) setError(cause instanceof Error ? cause.message : String(cause));
      } finally {
        if (!isCancelled()) setLoading(false);
      }
    },
    [applySnapshot],
  );

  useEffect(() => {
    let cancelled = false;
    const bridge = window.eta;
    void load(() => cancelled);
    const unsubscribe = bridge.subscribePlugins(() => {
      void bridge
        .pluginsSnapshot()
        .then((next) => {
          if (!cancelled) {
            applySnapshot(bridge, next);
          }
        })
        .catch(() => {});
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [applySnapshot, load]);

  useEffect(() => {
    if (active === false || confirmUninstall !== null) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.isContentEditable ||
          target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT")
      ) {
        target.blur();
        return;
      }
      onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, active, confirmUninstall]);

  const runAction = async <T,>(action: () => Promise<T>): Promise<T | undefined> => {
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

  const togglePlugin = async (pluginId: string, enabled: boolean) => {
    const bridge = window.eta;
    const next = await runAction(() => bridge.pluginsSetEnabled(pluginId, enabled));
    if (next) applySnapshot(bridge, next);
  };

  const refreshPlugins = async () => {
    const bridge = window.eta;
    const next = await runAction(() => bridge.pluginsRefresh());
    if (next) applySnapshot(bridge, next);
  };

  const installRuntime = async (pluginId: string) => {
    const bridge = window.eta;
    setError(null);
    try {
      const next = await bridge.pluginsSetupRuntime(pluginId);
      applySnapshot(bridge, next);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  const cancelSetup = async (pluginId: string) => {
    setCancellingId(pluginId);
    try {
      await window.eta.pluginsCancelSetup(pluginId);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setCancellingId(null);
    }
  };

  const uninstallPlugin = async (pluginId: string) => {
    const bridge = window.eta;
    setError(null);
    setHealthById((prev) => {
      const next = { ...prev };
      delete next[pluginId];
      return next;
    });
    try {
      const next = await bridge.pluginsUninstall(pluginId);
      applySnapshot(bridge, next);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  const checkHealth = async (pluginId: string) => {
    setCheckingId(pluginId);
    try {
      const result = await runAction(() => window.eta.pluginsCheckHealth(pluginId));
      if (result) {
        setHealthById((prev) => ({ ...prev, [pluginId]: result }));
      }
    } finally {
      setCheckingId(null);
    }
  };

  const filteredPlugins = useMemo(() => {
    const all = snapshot?.plugins ?? [];
    const q = query.trim().toLowerCase();
    if (!q) return all;
    return all.filter((plugin) => {
      const haystack = [
        plugin.id,
        plugin.name,
        plugin.nameZh,
        plugin.description,
        plugin.descriptionZh,
        plugin.publisher,
        plugin.category,
        ...plugin.tags,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [snapshot?.plugins, query]);

  const installedPlugins = useMemo(
    () => filteredPlugins.filter((plugin) => isPluginInstalled(plugin)),
    [filteredPlugins],
  );
  const availablePlugins = useMemo(
    () => filteredPlugins.filter((plugin) => !isPluginInstalled(plugin)),
    [filteredPlugins],
  );

  const selected =
    snapshot?.plugins.find((item) => item.id === selectedId) ?? snapshot?.plugins[0] ?? null;
  const effectiveTab: DetailTab =
    activeTab === "runtime" && !selected?.runtime ? "details" : activeTab;
  const health = selected ? healthById[selected.id] : undefined;
  const selectedTask = selected?.task;
  const displayTools = selected
    ? selected.enabled && selected.tools.length > 0
      ? selected.tools
      : selected.declaredTools
    : [];
  const selectedReadme = selected
    ? localizedPluginText(locale, selected.readme ?? "", selected.readmeZh)
    : "";
  const categoryTags = selected
    ? [...new Set([selected.category, ...selected.tags].filter((v): v is string => Boolean(v)))]
    : [];

  return (
    <DesktopLayout
      inspectorOpen={inspectorOpen}
      sidebar={
        <>
          <NavigationRail
            pluginsActive
            onSchedules={onSchedules}
            onCompute={onCompute}
            onHome={onClose}
            onSettings={onSettings}
          />
          <aside
            aria-label={t("plugins:sidebar.label")}
            className="flex w-[var(--sidebar-width)] shrink-0 flex-col px-2 py-2"
          >
            <div className="flex items-center justify-between pb-1.5">
              <h1 className="px-2 text-[14px] font-semibold tracking-tight text-heading">
                {t("plugins:sidebar.title")}
              </h1>
              <Button
                variant="ghost-muted"
                size="icon-xs"
                aria-label={t("plugins:sidebar.refresh")}
                title={t("plugins:sidebar.refresh")}
                disabled={busy || loading}
                onClick={() => void refreshPlugins()}
              >
                {loading ? (
                  <Spinner size="xs" />
                ) : (
                  <RefreshCw size={13.5} className={cn(busy && "motion-safe:animate-spin")} />
                )}
              </Button>
            </div>

            <div className="mb-2">
              <SearchInput
                value={query}
                onValueChange={setQuery}
                clearLabel={t("plugins:sidebar.clearSearch")}
                placeholder={t("plugins:sidebar.searchPlaceholder")}
                aria-label={t("plugins:sidebar.searchPlaceholder")}
              />
            </div>

            <ScrollArea className="-mr-2 flex-1" gutter="overlay">
              <nav className="flex flex-col gap-2 pr-2 pb-4">
                {installedPlugins.length > 0 && (
                  <div className="space-y-0.5">
                    <SidebarSectionHeader
                      label={t("plugins:sidebar.sectionInstalled")}
                      count={installedPlugins.length}
                      open={installedOpen}
                      onToggle={() => setInstalledOpen((prev) => !prev)}
                    />
                    {installedOpen && (
                      <div className="flex flex-col gap-0.5">
                        {installedPlugins.map((plugin) => (
                          <SidebarPluginRow
                            key={plugin.id}
                            plugin={plugin}
                            locale={locale}
                            selected={selected?.id === plugin.id}
                            busy={busy}
                            onSelect={() => setSelectedId(plugin.id)}
                            onQuickInstall={() => void installRuntime(plugin.id)}
                          />
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {availablePlugins.length > 0 && (
                  <div className="space-y-0.5">
                    <SidebarSectionHeader
                      label={t("plugins:sidebar.sectionAvailable")}
                      count={availablePlugins.length}
                      open={availableOpen}
                      onToggle={() => setAvailableOpen((prev) => !prev)}
                    />
                    {availableOpen && (
                      <div className="flex flex-col gap-0.5">
                        {availablePlugins.map((plugin) => (
                          <SidebarPluginRow
                            key={plugin.id}
                            plugin={plugin}
                            locale={locale}
                            selected={selected?.id === plugin.id}
                            busy={busy}
                            onSelect={() => setSelectedId(plugin.id)}
                            onQuickInstall={() => void installRuntime(plugin.id)}
                          />
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {snapshot && snapshot.plugins.length === 0 && (
                  <p className="px-2 py-2 text-xs text-subtle">{t("plugins:sidebar.empty")}</p>
                )}
                {snapshot && snapshot.plugins.length > 0 && filteredPlugins.length === 0 && (
                  <p className="px-2 py-2 text-xs text-subtle">
                    {t("plugins:sidebar.emptySearch", { query: query.trim() })}
                  </p>
                )}
              </nav>
            </ScrollArea>
          </aside>
        </>
      }
    >
      <ToastScope active={active}>
        <ToastNotice message={error} title={localizedMessage("plugins:action.failed")} />
        <ScrollArea className="flex-1">
          <div className="mx-auto w-full max-w-[960px] px-6 pt-6 pb-12 min-[960px]:px-9 min-[960px]:pt-7">
            {selected ? (
              <div className="flex flex-col">
                {/* Extension Editor Hero Header */}
                <header className="flex flex-col gap-4 pb-4 sm:flex-row sm:items-start">
                  <PluginIcon icon={selected.icon} size="lg" />
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
                      <h2 className="min-w-0 text-[20px] leading-snug font-semibold tracking-tight text-heading">
                        {localizedPluginText(locale, selected.name, selected.nameZh)}
                      </h2>
                      <span className="font-mono text-xs tabular-nums text-subtle">
                        {t("plugins:detail.version", { version: selected.version })}
                      </span>
                      <StatusLabel plugin={selected} />
                    </div>

                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-subtle">
                      <span className="text-muted">{selected.publisher ?? "Eta Extensions"}</span>
                      <span aria-hidden="true" className="text-muted/50">
                        ·
                      </span>
                      <code className="font-mono text-[11px]">{selected.id}</code>
                      {selected.runtime?.estimatedSize && (
                        <>
                          <span aria-hidden="true" className="text-muted/50">
                            ·
                          </span>
                          <span className="tabular-nums">{selected.runtime.estimatedSize}</span>
                        </>
                      )}
                    </div>

                    <p className="max-w-2xl text-[13px] leading-relaxed text-muted">
                      {localizedPluginText(locale, selected.description, selected.descriptionZh)}
                    </p>

                    {/* Action Bar */}
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      {selected.runtime && !selected.runtime.installed && !selectedTask && (
                        <Button
                          variant="default"
                          size="compact"
                          disabled={busy}
                          onClick={() => void installRuntime(selected.id)}
                        >
                          <Download size={13} />
                          {t("plugins:detail.installRuntime")}
                        </Button>
                      )}

                      {selectedTask?.kind === "install" && (
                        <Button
                          variant="ghost-muted"
                          size="compact"
                          disabled={cancellingId === selected.id}
                          onClick={() => void cancelSetup(selected.id)}
                        >
                          <X size={13} />
                          {t("plugins:detail.cancelInstall")}
                        </Button>
                      )}

                      {(!selected.runtime || selected.runtime.installed) && !selectedTask && (
                        <Button
                          variant={selected.enabled ? "secondary" : "default"}
                          size="compact"
                          disabled={busy}
                          onClick={() => void togglePlugin(selected.id, !selected.enabled)}
                        >
                          {selected.enabled ? <PowerOff size={13} /> : <Power size={13} />}
                          {selected.enabled
                            ? t("plugins:detail.disable")
                            : t("plugins:detail.enable")}
                        </Button>
                      )}

                      {selected.supportsHealthCheck &&
                        (!selected.runtime || selected.runtime.installed) &&
                        !selectedTask && (
                          <Button
                            variant="secondary"
                            size="compact"
                            disabled={busy || checkingId === selected.id}
                            onClick={() => void checkHealth(selected.id)}
                          >
                            {checkingId === selected.id ? (
                              <Spinner size="xs" />
                            ) : (
                              <HeartPulse size={13} />
                            )}
                            {checkingId === selected.id
                              ? t("plugins:detail.checkingHealth")
                              : t("plugins:detail.checkHealth")}
                          </Button>
                        )}

                      {selected.canUninstall && !selectedTask && (
                        <Button
                          variant="ghost-destructive"
                          size="compact"
                          disabled={busy}
                          onClick={() => setConfirmUninstall(selected)}
                        >
                          <Trash2 size={13} />
                          {t("plugins:detail.uninstall")}
                        </Button>
                      )}

                      <Button
                        variant="ghost-muted"
                        size="compact"
                        onClick={() => void window.eta.pluginsOpenFolder(selected.id)}
                      >
                        <FolderOpen size={13} />
                        {t("plugins:detail.openFolder")}
                      </Button>
                    </div>
                  </div>
                </header>

                {/* Live Task Progress Banner */}
                {selectedTask && (
                  <div className="mb-4 space-y-2 rounded-xl bg-contrast/[0.04] px-3.5 py-3 text-xs">
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2 font-medium text-heading">
                        <Spinner size="xs" />
                        <span>{taskPhaseLabel(selectedTask)}</span>
                      </div>
                      <span className="font-mono text-[11px] text-subtle tabular-nums">
                        {selectedTask.step}/{selectedTask.totalSteps}
                      </span>
                    </div>
                    <div className="h-1 w-full overflow-hidden rounded-full bg-surface-subtle">
                      <div
                        className="h-full rounded-full bg-heading/80 transition-[width] duration-(--eta-duration-panel) ease-(--eta-ease-out) motion-reduce:transition-none"
                        style={{
                          width: `${Math.min(100, Math.max(12, Math.round((selectedTask.step / Math.max(1, selectedTask.totalSteps)) * 100)))}%`,
                        }}
                      />
                    </div>
                    {selectedTask.detail && (
                      <p className="truncate font-mono text-[11px] text-subtle">
                        {selectedTask.detail}
                      </p>
                    )}
                  </div>
                )}

                {/* Error Banner */}
                {selected.error && (
                  <div className="mb-3">
                    <Alert tone="error" size="compact">
                      <div className="flex items-start gap-2">
                        <CircleAlert size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
                        <span className="break-words">{selected.error}</span>
                      </div>
                    </Alert>
                  </div>
                )}

                {/* Health Check Banner */}
                {health && !selectedTask && (
                  <div className="mb-3.5">
                    <Alert tone={health.ok ? "success" : "error"} size="compact">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0 flex-1 space-y-1.5">
                          <div className="flex items-center gap-1.5 font-medium">
                            {health.ok ? (
                              <CheckCircle2 size={14} className="shrink-0" aria-hidden="true" />
                            ) : (
                              <CircleAlert size={14} className="shrink-0" aria-hidden="true" />
                            )}
                            <span>
                              {health.ok
                                ? t("plugins:detail.healthOk")
                                : t("plugins:detail.healthFailed")}
                            </span>
                          </div>
                          {health.details && Object.keys(health.details).length > 0 ? (
                            <dl className="flex flex-wrap gap-1.5">
                              {Object.entries(health.details).map(([key, value]) => (
                                <div
                                  key={key}
                                  className="inline-flex items-center gap-1 rounded-md bg-contrast/[0.06] px-2 py-0.5 text-[11px]"
                                >
                                  <dt className="text-subtle">{key}</dt>
                                  <dd className="font-mono font-medium tabular-nums text-heading">
                                    {formatHealthValue(value)}
                                  </dd>
                                </div>
                              ))}
                            </dl>
                          ) : (
                            <p className="break-words text-[11px] opacity-90">{health.summary}</p>
                          )}
                        </div>
                        <Button
                          variant="ghost-muted"
                          size="icon-tiny"
                          aria-label={t("plugins:detail.cancel")}
                          onClick={() =>
                            setHealthById((prev) => {
                              const next = { ...prev };
                              delete next[selected.id];
                              return next;
                            })
                          }
                        >
                          <X size={12} aria-hidden="true" />
                        </Button>
                      </div>
                    </Alert>
                  </div>
                )}

                {/* Segmented Pill Tab Strip */}
                <div className="pt-1">
                  <Tabs
                    value={effectiveTab}
                    onValueChange={(next) => {
                      if (next === "details" || next === "features" || next === "runtime") {
                        setActiveTab(next);
                      }
                    }}
                  >
                    <TabsList variant="segmented" aria-label={t("plugins:sidebar.title")}>
                      <TabsTrigger variant="segmented" value="details">
                        {t("plugins:detail.tabDetails")}
                      </TabsTrigger>
                      <TabsTrigger variant="segmented" value="features">
                        <span>{t("plugins:detail.tabFeatures")}</span>
                        {displayTools.length > 0 && (
                          <span className="font-mono text-[11px] text-muted tabular-nums">
                            {displayTools.length}
                          </span>
                        )}
                      </TabsTrigger>
                      {selected.runtime && (
                        <TabsTrigger variant="segmented" value="runtime">
                          {t("plugins:detail.tabRuntime")}
                        </TabsTrigger>
                      )}
                    </TabsList>
                  </Tabs>
                </div>

                {/* Two-Column Body: Main Content + Right Metadata Sidebar */}
                <div className="grid grid-cols-1 gap-6 pt-4 min-[860px]:grid-cols-[minmax(0,1fr)_224px]">
                  <div className="min-w-0 space-y-5">
                    {effectiveTab === "details" && (
                      <>
                        {selectedReadme ? (
                          <article className="space-y-3 text-[13px] leading-relaxed text-muted [&_blockquote]:my-3 [&_blockquote]:rounded-lg [&_blockquote]:bg-contrast/[0.035] [&_blockquote]:px-3.5 [&_blockquote]:py-2.5 [&_blockquote]:text-xs [&_blockquote]:text-subtle [&_h1]:pb-1 [&_h1]:text-base [&_h1]:font-semibold [&_h1]:text-heading [&_h2]:mt-5 [&_h2]:text-sm [&_h2]:font-semibold [&_h2]:tracking-tight [&_h2]:text-heading [&_h3]:mt-4 [&_h3]:text-[13px] [&_h3]:font-semibold [&_h3]:text-heading [&_li]:my-1 [&_ol]:list-decimal [&_ol]:pl-5 [&_strong]:font-medium [&_strong]:text-heading [&_table]:text-xs [&_ul]:list-disc [&_ul]:pl-5">
                            <MessageMarkdown text={selectedReadme} />
                          </article>
                        ) : (
                          <div className="space-y-3 text-[13px] leading-relaxed text-muted">
                            <p>
                              {localizedPluginText(
                                locale,
                                selected.description,
                                selected.descriptionZh,
                              )}
                            </p>
                            <p className="rounded-xl bg-contrast/[0.035] px-3.5 py-2.5 text-xs text-subtle">
                              {t("plugins:detail.enableHint")}
                            </p>
                          </div>
                        )}
                      </>
                    )}

                    {effectiveTab === "features" && (
                      <div className="space-y-5">
                        {!selected.enabled && (
                          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-contrast/[0.035] px-3.5 py-2.5 text-xs text-subtle">
                            <span>{t("plugins:detail.toolsDisabledHint")}</span>
                            {(!selected.runtime || selected.runtime.installed) && !selectedTask && (
                              <Button
                                variant="default"
                                size="compact"
                                disabled={busy}
                                onClick={() => void togglePlugin(selected.id, true)}
                              >
                                <Power size={12} />
                                {t("plugins:detail.enable")}
                              </Button>
                            )}
                          </div>
                        )}

                        <section className="space-y-2.5">
                          <div className="flex items-center gap-1.5 text-xs font-medium text-subtle">
                            <Wrench size={13} aria-hidden="true" />
                            <span>
                              {t("plugins:detail.toolsTitle", { count: displayTools.length })}
                            </span>
                          </div>
                          {displayTools.length > 0 ? (
                            <div className="divide-y divide-contrast/[0.06] rounded-xl bg-contrast/[0.03]">
                              {displayTools.map((tool) => (
                                <div key={tool.name} className="px-3.5 py-2.5">
                                  <div className="flex flex-wrap items-center gap-2">
                                    <span
                                      aria-hidden="true"
                                      className={`size-1.5 rounded-full ${
                                        selected.enabled ? "bg-success-text-500" : "bg-subtle/40"
                                      }`}
                                    />
                                    <code className="font-mono text-xs font-medium text-heading">
                                      {tool.name}
                                    </code>
                                    {tool.label && (
                                      <span className="text-[11px] text-subtle">{tool.label}</span>
                                    )}
                                  </div>
                                  <p className="mt-1 pl-3.5 text-xs leading-relaxed text-muted">
                                    {tool.description}
                                  </p>
                                </div>
                              ))}
                            </div>
                          ) : (
                            <p className="rounded-xl bg-contrast/[0.035] px-3.5 py-2.5 text-xs text-subtle">
                              {t("plugins:detail.toolsDisabledHint")}
                            </p>
                          )}
                        </section>

                        {selected.skillCount > 0 && (
                          <section className="space-y-2">
                            <div className="flex items-center gap-1.5 text-xs font-medium text-subtle">
                              <BookOpen size={13} aria-hidden="true" />
                              <span>{t("plugins:detail.skillsTitle")}</span>
                            </div>
                            <p className="rounded-xl bg-contrast/[0.03] px-3.5 py-2.5 text-xs text-muted">
                              {t("plugins:detail.skillsSummary", { count: selected.skillCount })}
                            </p>
                          </section>
                        )}
                      </div>
                    )}

                    {effectiveTab === "runtime" && selected.runtime && (
                      <section className="space-y-4">
                        <div className="rounded-xl bg-contrast/[0.03] p-4">
                          <div className="flex flex-wrap items-center justify-between gap-3">
                            <div className="space-y-1">
                              <div className="flex items-center gap-2 text-sm font-medium text-heading">
                                <span>{t("plugins:detail.runtimeTitle")}</span>
                                <span
                                  className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                                    selected.runtime.installed
                                      ? "bg-success-tint-50 text-success-text-700"
                                      : "bg-contrast/[0.06] text-muted"
                                  }`}
                                >
                                  {selected.runtime.installed
                                    ? t("plugins:detail.runtimeInstalled")
                                    : t("plugins:detail.runtimeMissing")}
                                </span>
                              </div>
                              {selected.runtime.estimatedSize && (
                                <p className="text-xs text-subtle">
                                  {t("plugins:detail.runtimeSize", {
                                    size: selected.runtime.estimatedSize,
                                  })}
                                </p>
                              )}
                            </div>
                            <div className="flex flex-wrap items-center gap-2">
                              {!selected.runtime.installed && !selectedTask && (
                                <Button
                                  variant="default"
                                  size="compact"
                                  disabled={busy}
                                  onClick={() => void installRuntime(selected.id)}
                                >
                                  <Download size={13} />
                                  {t("plugins:detail.installRuntime")}
                                </Button>
                              )}
                              {selected.runtime.installed && !selectedTask && (
                                <Button
                                  variant="secondary"
                                  size="compact"
                                  disabled={busy || checkingId === selected.id}
                                  onClick={() => void checkHealth(selected.id)}
                                >
                                  {checkingId === selected.id ? (
                                    <Spinner size="xs" />
                                  ) : (
                                    <HeartPulse size={13} />
                                  )}
                                  {checkingId === selected.id
                                    ? t("plugins:detail.checkingHealth")
                                    : t("plugins:detail.checkHealth")}
                                </Button>
                              )}
                              {selected.canUninstall && !selectedTask && (
                                <Button
                                  variant="ghost-destructive"
                                  size="compact"
                                  disabled={busy}
                                  onClick={() => setConfirmUninstall(selected)}
                                >
                                  <Trash2 size={13} />
                                  {t("plugins:detail.uninstall")}
                                </Button>
                              )}
                            </div>
                          </div>

                          <dl className="mt-3.5 grid grid-cols-1 gap-2 rounded-lg bg-surface/75 px-3 py-2.5 text-xs dark:bg-contrast/[0.03] sm:grid-cols-[112px_minmax(0,1fr)]">
                            <dt className="text-subtle">{t("plugins:detail.runtimeManager")}</dt>
                            <dd className="text-strong">
                              {selected.runtime.binaryAvailable
                                ? t("plugins:detail.runtimeManagerReady")
                                : t("plugins:detail.runtimeManagerAuto")}
                            </dd>
                            {selected.runtime.runtimeDir && (
                              <>
                                <dt className="text-subtle">{t("plugins:detail.runtimePath")}</dt>
                                <dd className="break-all font-mono text-[11px] text-muted">
                                  {selected.runtime.runtimeDir}
                                </dd>
                              </>
                            )}
                          </dl>
                        </div>

                        <p className="rounded-xl bg-contrast/[0.035] px-3.5 py-2.5 text-xs text-subtle">
                          {t("plugins:detail.enableHint")}
                        </p>
                      </section>
                    )}
                  </div>

                  {/* Right Metadata Sidebar */}
                  <aside className="self-start divide-y divide-contrast/[0.06] rounded-xl bg-contrast/[0.03] px-3.5 py-1 text-xs">
                    <section className="space-y-2.5 py-3">
                      <h3 className="text-[11px] font-medium text-muted">
                        {t("plugins:detail.metaInstallation")}
                      </h3>
                      <dl className="grid grid-cols-[64px_minmax(0,1fr)] items-center gap-x-2 gap-y-2">
                        <dt className="text-subtle">{t("plugins:detail.metaIdentifier")}</dt>
                        <dd className="flex min-w-0 items-center gap-1">
                          <span
                            title={selected.id}
                            className="min-w-0 flex-1 truncate font-mono text-[11px] text-strong"
                          >
                            {selected.id}
                          </span>
                          <CopyIdButton value={selected.id} />
                        </dd>

                        <dt className="text-subtle">{t("plugins:detail.metaVersion")}</dt>
                        <dd className="font-mono text-[11px] tabular-nums text-strong">
                          {selected.version}
                        </dd>

                        <dt className="text-subtle">{t("plugins:detail.metaStatus")}</dt>
                        <dd className="text-strong">
                          {selected.status === "enabled"
                            ? t("plugins:detail.statusEnabled")
                            : selected.status === "error"
                              ? t("plugins:detail.statusError")
                              : t("plugins:detail.statusDisabled")}
                        </dd>

                        {selected.runtime && (
                          <>
                            <dt className="text-subtle">{t("plugins:detail.metaRuntime")}</dt>
                            <dd className="text-strong">
                              {selected.runtime.installed
                                ? `Pixi · ${t("plugins:detail.runtimeInstalled")}`
                                : `Pixi · ${t("plugins:detail.runtimeMissing")}`}
                            </dd>
                          </>
                        )}

                        {selected.runtime?.estimatedSize && (
                          <>
                            <dt className="text-subtle">{t("plugins:detail.metaSize")}</dt>
                            <dd className="tabular-nums text-strong">
                              {selected.runtime.estimatedSize}
                            </dd>
                          </>
                        )}

                        {selected.license && (
                          <>
                            <dt className="text-subtle">{t("plugins:detail.metaLicense")}</dt>
                            <dd className="text-strong">{selected.license}</dd>
                          </>
                        )}
                      </dl>
                    </section>

                    {categoryTags.length > 0 && (
                      <section className="space-y-2 py-3">
                        <h3 className="text-[11px] font-medium text-muted">
                          {t("plugins:detail.metaCategories")}
                        </h3>
                        <div className="flex flex-wrap gap-1.5">
                          {categoryTags.map((tag) => (
                            <span
                              key={tag}
                              className="rounded-full bg-contrast/[0.06] px-2 py-0.5 text-[11px] text-muted"
                            >
                              {tag}
                            </span>
                          ))}
                        </div>
                      </section>
                    )}

                    <section className="space-y-1 py-3">
                      <h3 className="pb-0.5 text-[11px] font-medium text-muted">
                        {t("plugins:detail.metaResources")}
                      </h3>
                      <div className="-mx-1.5 flex flex-col gap-0.5">
                        <button
                          type="button"
                          onClick={() => void window.eta.pluginsOpenFolder(selected.id)}
                          className="flex h-[26px] w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left text-xs text-subtle outline-none transition-colors duration-(--eta-duration-fast) hover:bg-contrast/[0.06] hover:text-heading focus-visible:ring-2 focus-visible:ring-focus-ring-400 motion-safe:active:scale-[0.985]"
                        >
                          <FolderOpen size={12.5} aria-hidden="true" className="shrink-0" />
                          <span className="truncate">{t("plugins:detail.openFolder")}</span>
                        </button>
                        {selected.supportsHealthCheck &&
                          (!selected.runtime || selected.runtime.installed) && (
                            <button
                              type="button"
                              disabled={busy || checkingId === selected.id || Boolean(selectedTask)}
                              onClick={() => void checkHealth(selected.id)}
                              className="flex h-[26px] w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left text-xs text-subtle outline-none transition-colors duration-(--eta-duration-fast) hover:bg-contrast/[0.06] hover:text-heading focus-visible:ring-2 focus-visible:ring-focus-ring-400 disabled:pointer-events-none disabled:opacity-40 motion-safe:active:scale-[0.985]"
                            >
                              <HeartPulse size={12.5} aria-hidden="true" className="shrink-0" />
                              <span className="truncate">{t("plugins:detail.checkHealth")}</span>
                            </button>
                          )}
                        <button
                          type="button"
                          disabled={busy || loading}
                          onClick={() => void refreshPlugins()}
                          className="flex h-[26px] w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left text-xs text-subtle outline-none transition-colors duration-(--eta-duration-fast) hover:bg-contrast/[0.06] hover:text-heading focus-visible:ring-2 focus-visible:ring-focus-ring-400 disabled:pointer-events-none disabled:opacity-40 motion-safe:active:scale-[0.985]"
                        >
                          <RefreshCw size={12.5} aria-hidden="true" className="shrink-0" />
                          <span className="truncate">{t("plugins:sidebar.refresh")}</span>
                        </button>
                      </div>
                    </section>
                  </aside>
                </div>
              </div>
            ) : loading ? (
              <div className="flex items-center justify-center py-20 motion-safe:animate-[eta-delayed-fade-in_380ms_ease-out_both]">
                <Spinner />
              </div>
            ) : (
              <div className="flex flex-col items-center justify-center gap-2.5 py-20 text-center">
                <div className="flex size-10 items-center justify-center rounded-xl bg-contrast/[0.04] text-subtle">
                  <Blocks size={19} strokeWidth={1.6} aria-hidden="true" />
                </div>
                <h2 className="text-sm font-medium text-heading">{t("plugins:empty.title")}</h2>
                <p className="max-w-md text-xs text-subtle">{t("plugins:empty.description")}</p>
              </div>
            )}
          </div>
        </ScrollArea>
      </ToastScope>

      <Dialog
        open={confirmUninstall !== null}
        onOpenChange={(open) => {
          if (!open) setConfirmUninstall(null);
        }}
      >
        {confirmUninstall && (
          <DialogContent variant="compact-form">
            <div className="flex flex-col gap-3">
              <DialogHeader
                title={t("plugins:detail.uninstallConfirmTitle", {
                  name: localizedPluginText(locale, confirmUninstall.name, confirmUninstall.nameZh),
                })}
                closeLabel={t("plugins:detail.cancel")}
              />
              <p className="text-xs/5 text-subtle">
                {confirmUninstall.removablePackage
                  ? t("plugins:detail.uninstallConfirmBodyPackage")
                  : t("plugins:detail.uninstallConfirmBodyRuntime", {
                      size: confirmUninstall.runtime?.estimatedSize ?? "",
                    })}
              </p>
              <DialogFooter>
                <Button
                  variant="ghost-muted"
                  size="compact"
                  onClick={() => setConfirmUninstall(null)}
                >
                  {t("plugins:detail.cancel")}
                </Button>
                <Button
                  variant="ghost-destructive"
                  size="compact"
                  onClick={() => {
                    const targetId = confirmUninstall.id;
                    setConfirmUninstall(null);
                    void uninstallPlugin(targetId);
                  }}
                >
                  {t("plugins:detail.uninstallConfirmAction")}
                </Button>
              </DialogFooter>
            </div>
          </DialogContent>
        )}
      </Dialog>
    </DesktopLayout>
  );
}
