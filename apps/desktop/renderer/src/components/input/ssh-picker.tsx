import { useTranslation } from "react-i18next";
import { t } from "@/i18n";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  AlertCircle,
  Check,
  CheckCircle2,
  FolderClosed,
  Plus,
  RefreshCw,
  Server,
  Settings2,
  Terminal,
  X,
} from "lucide-react";
import type {
  SshBinding,
  SshDiscoverySnapshot,
  SshProbeResult,
  SshSourceKind,
  SshTarget,
} from "@eta/core/shared/ssh";
import { bindingFromSshTarget, parseSshTargetInput } from "@eta/ssh/parse";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Command, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Tooltip } from "@/components/ui/tooltip";

type ProbeState =
  | { readonly status: "idle" }
  | { readonly status: "testing" }
  | { readonly status: "ok"; readonly result: SshProbeResult }
  | { readonly status: "error"; readonly message: string };

const SOURCE_KEY_MAP: Record<SshSourceKind, `chat:sshPicker.source.${SshSourceKind}`> = {
  "ssh-config": "chat:sshPicker.source.ssh-config",
  vscode: "chat:sshPicker.source.vscode",
  cursor: "chat:sshPicker.source.cursor",
  windsurf: "chat:sshPicker.source.windsurf",
  trae: "chat:sshPicker.source.trae",
  jetbrains: "chat:sshPicker.source.jetbrains",
  tabby: "chat:sshPicker.source.tabby",
  windterm: "chat:sshPicker.source.windterm",
  iterm2: "chat:sshPicker.source.iterm2",
  finalshell: "chat:sshPicker.source.finalshell",
  xshell: "chat:sshPicker.source.xshell",
  mobaxterm: "chat:sshPicker.source.mobaxterm",
  "known-hosts": "chat:sshPicker.source.known-hosts",
  manual: "chat:sshPicker.source.manual",
};

function formatEndpoint(target: SshTarget): string {
  const userHost = target.user ? `${target.user}@${target.host}` : target.host;
  return target.port && target.port !== 22 ? `${userHost}:${target.port}` : userHost;
}

function bindingKey(binding: SshBinding | undefined): string {
  if (!binding) return "";
  return `${binding.target}|${binding.host ?? ""}|${binding.user ?? ""}|${binding.port ?? ""}|${binding.remoteCwd ?? ""}`;
}

export function SshPicker({
  selected,
  disabled,
  onSelect,
  onSettings,
}: {
  selected?: SshBinding;
  disabled: boolean;
  onSelect: (binding: SshBinding | undefined) => void;
  onSettings?: () => void;
}) {
  useTranslation();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [snapshot, setSnapshot] = useState<SshDiscoverySnapshot | null>(null);
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState<string>();
  const [mode, setMode] = useState<"list" | "custom" | "cwd">("list");
  const [customValue, setCustomValue] = useState("");
  const [customError, setCustomError] = useState<string>();
  const [cwdValue, setCwdValue] = useState("");
  const [probe, setProbe] = useState<ProbeState>({ status: "idle" });

  const scanGenRef = useRef(0);
  const probeGenRef = useRef(0);
  const selectedKey = bindingKey(selected);

  const runScan = useCallback(async (refresh: boolean) => {
    if (typeof window.eta?.sshSnapshot !== "function") return;
    const gen = ++scanGenRef.current;
    setScanning(true);
    setScanError(undefined);
    try {
      const next = await window.eta.sshSnapshot(refresh);
      if (scanGenRef.current === gen) setSnapshot(next);
    } catch (error) {
      if (scanGenRef.current === gen) {
        setScanError(error instanceof Error ? error.message : String(error));
      }
    } finally {
      if (scanGenRef.current === gen) setScanning(false);
    }
  }, []);

  const runProbe = useCallback(async (binding: SshBinding) => {
    if (typeof window.eta?.sshProbe !== "function") return;
    const gen = ++probeGenRef.current;
    setProbe({ status: "testing" });
    try {
      const result = await window.eta.sshProbe(binding);
      if (probeGenRef.current !== gen) return;
      if (result.ok) {
        setProbe({ status: "ok", result });
      } else {
        setProbe({ status: "error", message: result.error ?? result.target });
      }
    } catch (error) {
      if (probeGenRef.current !== gen) return;
      setProbe({
        status: "error",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }, []);

  // Scan on initial mount in SSH mode and whenever the popover opens.
  useEffect(() => {
    void runScan(false);
  }, [runScan]);

  useEffect(() => {
    if (open) void runScan(false);
  }, [open, runScan]);

  // Reset probe status when selection changes away from the previously probed host.
  useEffect(() => {
    if (!selectedKey) {
      probeGenRef.current++;
      setProbe({ status: "idle" });
    }
  }, [selectedKey]);

  const targets = snapshot?.targets ?? [];
  const filtered = useMemo(() => {
    const q = query.trim().toLocaleLowerCase();
    if (!q) return targets;
    return targets.filter((target) => {
      const sourceText = target.sources.map((s) => t(SOURCE_KEY_MAP[s])).join(" ");
      return `${target.label} ${target.target} ${target.host} ${target.user ?? ""} ${sourceText} ${target.remotePaths.join(" ")}`
        .toLocaleLowerCase()
        .includes(q);
    });
  }, [targets, query]);

  const matchedDiscoveredTarget = useMemo(
    () =>
      selected
        ? targets.find(
            (target) =>
              target.target === selected.target &&
              (selected.port === undefined || target.port === selected.port),
          )
        : undefined,
    [targets, selected],
  );

  const selectTarget = (target: SshTarget) => {
    const binding = bindingFromSshTarget(target);
    onSelect(binding);
    setOpen(false);
    setQuery("");
    setMode("list");
    void runProbe(binding);
  };

  const confirmCustomHost = () => {
    const parsed = parseSshTargetInput(customValue);
    if (!parsed) {
      setCustomError(t("chat:sshPicker.invalidHost"));
      return;
    }
    setCustomError(undefined);
    onSelect(parsed);
    setCustomValue("");
    setMode("list");
    setOpen(false);
    void runProbe(parsed);
  };

  const confirmRemoteCwd = (nextCwd: string) => {
    if (!selected) return;
    const trimmed = nextCwd.trim();
    const { remoteCwd: _prev, ...rest } = selected;
    const updated: SshBinding = trimmed ? { ...rest, remoteCwd: trimmed } : rest;
    onSelect(updated);
    setMode("list");
    void runProbe(updated);
  };

  const triggerText = selected
    ? (selected.label ?? selected.target)
    : t("chat:sshPicker.chooseSshInstance");
  const tooltipText = selected
    ? `${selected.label ?? selected.target}${selected.remoteCwd ? ` · ${selected.remoteCwd}` : ""}`
    : t("chat:sshPicker.chooseSshInstance");

  return (
    <div className="group/ssh relative flex min-w-0 items-center">
      <Popover
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) {
            setQuery("");
            setMode("list");
            setCustomError(undefined);
          }
        }}
      >
        <Tooltip content={tooltipText}>
          <PopoverTrigger
            disabled={disabled}
            aria-label={t(
              selected ? "chat:sshPicker.changeSshInstance" : "chat:sshPicker.chooseSshInstance",
            )}
            render={
              <Button variant={selected ? "ghost" : "ghost-muted"} size="pill" selected={open} />
            }
          >
            <span
              className={
                selected ? "group-hover/ssh:opacity-0 group-focus-within/ssh:opacity-0" : undefined
              }
            >
              <Terminal size={16} aria-hidden="true" />
            </span>
            <span className="max-w-36 truncate min-[901px]:max-w-48">{triggerText}</span>
            {selected && probe.status === "ok" && (
              <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-emerald-500" />
            )}
            {selected && probe.status === "error" && (
              <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-danger" />
            )}
          </PopoverTrigger>
        </Tooltip>

        <PopoverContent variant="menu" aria-label={t("chat:sshPicker.chooseSshInstance")}>
          {mode === "custom" ? (
            <div className="flex flex-col gap-1">
              <div className="flex items-center gap-1 px-1">
                <Terminal
                  size={14}
                  className="shrink-0 stroke-[1.7] text-muted"
                  aria-hidden="true"
                />
                <Input
                  autoFocus
                  variant="menu"
                  aria-label={t("chat:sshPicker.customHost")}
                  placeholder={t("chat:sshPicker.customHostPlaceholder")}
                  value={customValue}
                  onChange={(event) => {
                    setCustomValue(event.target.value);
                    if (customError) setCustomError(undefined);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      confirmCustomHost();
                    } else if (event.key === "Escape") {
                      event.preventDefault();
                      setMode("list");
                      setCustomError(undefined);
                    }
                  }}
                />
                <Button
                  variant="ghost"
                  size="icon-tiny"
                  aria-label={t("chat:sshPicker.useCustomHost")}
                  title={t("chat:sshPicker.useCustomHost")}
                  disabled={!customValue.trim()}
                  onClick={confirmCustomHost}
                >
                  <Check size={14} aria-hidden="true" />
                </Button>
              </div>
              {customError && <p className="px-2 pb-1 text-[11px] text-danger">{customError}</p>}
            </div>
          ) : mode === "cwd" && selected ? (
            <div className="flex flex-col gap-1">
              <div className="flex items-center gap-1 px-1">
                <FolderClosed
                  size={14}
                  className="shrink-0 stroke-[1.7] text-muted"
                  aria-hidden="true"
                />
                <Input
                  autoFocus
                  variant="menu"
                  aria-label={t("chat:sshPicker.remoteFolder")}
                  placeholder={t("chat:sshPicker.remoteFolderPlaceholder")}
                  value={cwdValue}
                  onChange={(event) => setCwdValue(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      confirmRemoteCwd(cwdValue);
                    } else if (event.key === "Escape") {
                      event.preventDefault();
                      setMode("list");
                    }
                  }}
                />
                <Button
                  variant="ghost"
                  size="icon-tiny"
                  aria-label={t("chat:sshPicker.applyRemoteFolder")}
                  title={t("chat:sshPicker.applyRemoteFolder")}
                  onClick={() => confirmRemoteCwd(cwdValue)}
                >
                  <Check size={14} aria-hidden="true" />
                </Button>
              </div>
              {matchedDiscoveredTarget && matchedDiscoveredTarget.remotePaths.length > 0 && (
                <>
                  <hr
                    aria-hidden="true"
                    className="mx-1.5 my-0.5 border-0 border-t border-contrast/10"
                  />
                  <div className="flex flex-col">
                    {matchedDiscoveredTarget.remotePaths.slice(0, 5).map((remotePath) => (
                      <Button
                        key={remotePath}
                        variant="menu"
                        size="menu-item"
                        title={remotePath}
                        onClick={() => confirmRemoteCwd(remotePath)}
                      >
                        <FolderClosed size={14} aria-hidden="true" />
                        <span className="min-w-0 flex-1 truncate text-left">{remotePath}</span>
                        {selected.remoteCwd === remotePath && (
                          <Check size={14} aria-hidden="true" />
                        )}
                      </Button>
                    ))}
                  </div>
                </>
              )}
            </div>
          ) : (
            <>
              <Command
                items={filtered}
                mode="none"
                inline
                open
                autoHighlight={false}
                value={query}
                onValueChange={setQuery}
                itemToStringValue={(item) => item.label}
              >
                <div className="flex items-center gap-0.5">
                  <div className="min-w-0 flex-1">
                    <CommandInput
                      variant="menu-search"
                      aria-label={t("chat:sshPicker.searchSshHosts")}
                      placeholder={t("chat:sshPicker.searchSshHosts")}
                    />
                  </div>
                  <Button
                    variant="ghost-muted"
                    size="icon-tiny"
                    disabled={scanning}
                    aria-label={t("chat:sshPicker.rescanHosts")}
                    title={t("chat:sshPicker.rescanHosts")}
                    onClick={() => void runScan(true)}
                  >
                    <RefreshCw
                      size={13}
                      aria-hidden="true"
                      className={scanning ? "animate-spin motion-reduce:animate-none" : undefined}
                    />
                  </Button>
                </div>
                <hr
                  aria-hidden="true"
                  className="mx-1.5 my-1 border-0 border-t border-contrast/10"
                />
                <CommandList size="menu">
                  {filtered.map((target) => {
                    const isSelected =
                      selected?.target === target.target &&
                      (selected.port ?? undefined) === (target.port ?? undefined);
                    const primarySource = target.sources[0];
                    const detail = `${formatEndpoint(target)}${primarySource ? ` · ${t(SOURCE_KEY_MAP[primarySource])}` : ""}`;
                    return (
                      <CommandItem
                        variant="menu-detail"
                        key={target.id}
                        value={target}
                        title={`${target.label} (${formatEndpoint(target)})`}
                        onClick={() => selectTarget(target)}
                      >
                        <Server size={14} aria-hidden="true" />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate">{target.label}</span>
                          <span className="block truncate text-[11px] opacity-60">{detail}</span>
                        </span>
                        {isSelected && <Check size={15} aria-hidden="true" />}
                      </CommandItem>
                    );
                  })}
                  {!filtered.length && (
                    <p className="px-2 py-3 text-xs text-muted">
                      {scanning
                        ? t("chat:sshPicker.scanningHosts")
                        : snapshot && !snapshot.sshAvailable
                          ? t("chat:sshPicker.sshUnavailable")
                          : query
                            ? t("chat:sshPicker.noMatchingHosts")
                            : (scanError ?? t("chat:sshPicker.noHostsFound"))}
                    </p>
                  )}
                </CommandList>
              </Command>

              <hr aria-hidden="true" className="mx-1.5 my-1 border-0 border-t border-contrast/10" />

              <div className="shrink-0">
                {selected && (
                  <>
                    <Button
                      variant="menu"
                      size="menu-item"
                      disabled={disabled}
                      onClick={() => {
                        setCwdValue(selected.remoteCwd ?? "~");
                        setMode("cwd");
                      }}
                    >
                      <FolderClosed size={14} aria-hidden="true" />
                      <span className="shrink-0">{t("chat:sshPicker.remoteFolder")}</span>
                      <span className="ml-auto min-w-0 flex-1 truncate text-right opacity-60">
                        {selected.remoteCwd ?? "~"}
                      </span>
                    </Button>
                    <Button
                      variant="menu"
                      size="menu-item"
                      disabled={disabled || probe.status === "testing"}
                      onClick={() => void runProbe(selected)}
                    >
                      {probe.status === "ok" ? (
                        <CheckCircle2 size={14} aria-hidden="true" className="text-emerald-500" />
                      ) : probe.status === "error" ? (
                        <AlertCircle size={14} aria-hidden="true" className="text-danger" />
                      ) : (
                        <Activity size={14} aria-hidden="true" />
                      )}
                      <span className="min-w-0 flex-1 truncate text-left">
                        {probe.status === "testing"
                          ? t("chat:sshPicker.testingConnection")
                          : probe.status === "ok"
                            ? t("chat:sshPicker.connectedIn", { ms: probe.result.latencyMs })
                            : t("chat:sshPicker.testConnection")}
                      </span>
                    </Button>
                    {probe.status === "error" && (
                      <p
                        className="truncate px-2 pb-1 text-[11px] text-danger"
                        title={probe.message}
                      >
                        {probe.message}
                      </p>
                    )}
                  </>
                )}
                <Button
                  variant="menu"
                  size="menu-item"
                  disabled={disabled}
                  onClick={() => {
                    setCustomValue("");
                    setCustomError(undefined);
                    setMode("custom");
                  }}
                >
                  <Plus size={15} aria-hidden="true" />
                  {t("chat:sshPicker.customHost")}
                </Button>
                {onSettings && (
                  <Button
                    variant="menu"
                    size="menu-item"
                    disabled={disabled}
                    onClick={() => {
                      setOpen(false);
                      onSettings();
                    }}
                  >
                    <Settings2 size={14} aria-hidden="true" />
                    {t("chat:sshPicker.manageSsh")}
                  </Button>
                )}
              </div>
            </>
          )}
        </PopoverContent>
      </Popover>

      {selected && (
        <span className="absolute top-1 left-1 opacity-0 group-hover/ssh:opacity-100 group-focus-within/ssh:opacity-100">
          <Tooltip content={t("chat:sshPicker.clearSshInstance")}>
            <Button
              variant="ghost-muted"
              size="icon-tiny"
              disabled={disabled}
              aria-label={t("chat:sshPicker.clearSshInstance")}
              onClick={() => {
                onSelect(undefined);
                setOpen(false);
              }}
            >
              <span className="flex size-4 items-center justify-center rounded-full bg-control-mid text-white">
                <X size={11} aria-hidden="true" />
              </span>
            </Button>
          </Tooltip>
        </span>
      )}
    </div>
  );
}
