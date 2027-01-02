import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, ChevronRight, Cloud, Laptop, Plus, RotateCw, Terminal } from "lucide-react";
import { bindingFromSshTarget } from "@eta/ssh/parse";
import type { SshBinding, SshDiscoverySnapshot, SshTarget } from "@eta/core/shared/ssh";
import { t } from "@/i18n";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverSeparator, PopoverTrigger } from "@/components/ui/popover";
import { Spinner } from "@/components/ui/spinner";
import { Tooltip } from "@/components/ui/tooltip";
import {
  Command,
  CommandGroup,
  CommandGroupLabel,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import type { ComposerEnvironment } from "@/agent/desktop-tabs";
import { SshConnectDialog } from "./ssh-connect-dialog";
import { sshHostKey, type SshConnectionView } from "./use-ssh-connection";

function formatHostTooltip(host: SshTarget): string {
  const endpoint = `${host.user ? `${host.user}@` : ""}${host.host}${
    host.port && host.port !== 22 ? `:${host.port}` : ""
  }`;
  return endpoint === host.alias ? host.alias : `${host.alias} (${endpoint})`;
}

function SshStatusDot({ connection }: { connection: SshConnectionView }) {
  if (connection.status === "idle") return null;

  if (connection.status === "connected") {
    return (
      <span
        data-ssh-status="connected"
        className="relative inline-flex size-2 shrink-0 items-center justify-center"
        aria-label={t("chat:sshStatus.connected", { ms: connection.latencyMs })}
      >
        <span
          key={connection.connectedTick}
          className="eta-ssh-flash-once pointer-events-none absolute inset-0 rounded-full bg-success-text-500"
          aria-hidden="true"
        />
        <span className="relative size-2 rounded-full bg-success-text-500" aria-hidden="true" />
      </span>
    );
  }

  if (connection.status === "failed") {
    return (
      <span
        data-ssh-status="failed"
        className="size-2 shrink-0 rounded-full bg-danger-fill-500"
        aria-label={t("chat:sshStatus.failed", { error: connection.error })}
      />
    );
  }

  return (
    <span
      data-ssh-status={connection.status}
      className="size-2 shrink-0 rounded-full bg-subtle motion-safe:animate-pulse"
      aria-label={
        connection.status === "prompt"
          ? t("chat:sshStatus.authRequired")
          : t("chat:sshStatus.connecting")
      }
    />
  );
}

export function EnvironmentPicker({
  environment,
  sshTarget,
  sshConfigPath,
  sshConnection,
  onRetrySsh,
  onAnswerSshAuth,
  onCancelSshAuth,
  connected,
  disabled,
  onChange,
  onSelectSsh,
  onConfigPathChange,
  onSettings,
}: {
  environment: ComposerEnvironment;
  sshTarget?: SshBinding;
  sshConfigPath?: string;
  sshConnection: SshConnectionView;
  onRetrySsh: () => void;
  onAnswerSshAuth: (value: string) => void;
  onCancelSshAuth: () => void;
  connected: boolean;
  disabled: boolean;
  onChange: (next: ComposerEnvironment) => void;
  onSelectSsh: (binding: SshBinding) => void;
  onConfigPathChange?: (configPath: string | null) => Promise<void> | void;
  onSettings: () => void;
}) {
  useTranslation();
  const [open, setOpen] = useState(false);
  const [sshOpen, setSshOpen] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [snapshot, setSnapshot] = useState<SshDiscoverySnapshot>();
  const [loading, setLoading] = useState(false);
  const requestIdRef = useRef(0);

  const loadSnapshot = useCallback(async (overridePath?: string) => {
    const requestId = ++requestIdRef.current;
    setLoading(true);
    try {
      const next = await window.eta.sshSnapshot(overridePath);
      if (requestIdRef.current === requestId) {
        setSnapshot(next);
      }
    } catch {
      // Leave prior snapshot untouched if read fails transiently.
    } finally {
      if (requestIdRef.current === requestId) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    if (!sshOpen && !dialogOpen) return;
    void loadSnapshot(sshConfigPath);
  }, [sshOpen, dialogOpen, sshConfigPath, loadSnapshot]);

  // Automatically open the compact auth modal whenever OpenSSH requests a password/passphrase/confirmation.
  const authPrompt = sshConnection.status === "prompt" ? sshConnection.prompt : undefined;
  const authSubmitting = sshConnection.status === "prompt" && Boolean(sshConnection.submitting);
  const effectiveDialogOpen = dialogOpen || Boolean(authPrompt);

  const hosts = snapshot?.targets ?? [];
  const filtered = useMemo(() => {
    const q = query.trim().toLocaleLowerCase();
    if (!q) return hosts;
    return hosts.filter(
      (host) =>
        host.alias.toLocaleLowerCase().includes(q) ||
        host.host.toLocaleLowerCase().includes(q) ||
        (host.user?.toLocaleLowerCase().includes(q) ?? false),
    );
  }, [hosts, query]);

  const isSelectedHost = (host: SshTarget) =>
    environment === "ssh" &&
    sshTarget !== undefined &&
    sshTarget.target === host.target &&
    (sshTarget.port ?? 22) === (host.port ?? 22) &&
    (sshTarget.configFile ?? undefined) === (host.configFile ?? undefined);

  const handleSelectBinding = (binding: SshBinding) => {
    const sameHost = environment === "ssh" && sshHostKey(binding) === sshHostKey(sshTarget);
    onSelectSsh(binding);
    if (sameHost && sshConnection.status === "failed") {
      onRetrySsh();
    }
  };

  const handleSelectHost = (host: SshTarget) => {
    handleSelectBinding(bindingFromSshTarget(host));
    setSshOpen(false);
    setOpen(false);
    setQuery("");
  };

  const handleChooseConfigFile = async () => {
    const chosen = await window.eta.chooseSshConfigFile();
    if (!chosen) return;
    await onConfigPathChange?.(chosen);
    await loadSnapshot(chosen);
  };

  const handleResetConfigFile = async () => {
    await onConfigPathChange?.(null);
    await loadSnapshot(undefined);
  };

  const triggerLabel =
    environment === "cloud"
      ? "Bot"
      : environment === "ssh"
        ? (sshTarget?.label ?? sshTarget?.target ?? t("chat:environmentPicker.sshHost"))
        : t("chat:environmentPicker.thisComputer");

  const sshTriggerTitle =
    environment !== "ssh"
      ? undefined
      : sshConnection.status === "connected"
        ? t("chat:sshStatus.connected", { ms: sshConnection.latencyMs })
        : sshConnection.status === "failed"
          ? t("chat:sshStatus.failed", { error: sshConnection.error })
          : sshConnection.status === "prompt"
            ? t("chat:sshStatus.authRequired")
            : sshConnection.status === "connecting"
              ? t("chat:sshStatus.connecting")
              : undefined;

  return (
    <>
      <div className="inline-flex min-w-0 items-center gap-0.5">
        <Popover
          open={open}
          onOpenChange={(next) => {
            setOpen(next);
            if (!next) {
              setSshOpen(false);
              setQuery("");
            }
          }}
        >
          <PopoverTrigger
            disabled={disabled}
            render={<Button variant="ghost" size="pill" selected={open} />}
            aria-label={t("chat:environmentPicker.chooseWhereToRun")}
            title={sshTriggerTitle}
          >
            {environment === "cloud" ? (
              <Cloud size={15.5} aria-hidden="true" />
            ) : environment === "ssh" ? (
              <Terminal size={14.5} aria-hidden="true" />
            ) : (
              <Laptop size={15.5} aria-hidden="true" />
            )}
            <span className="max-w-44 truncate">{triggerLabel}</span>
            {environment === "ssh" && sshTarget && <SshStatusDot connection={sshConnection} />}
          </PopoverTrigger>
          <PopoverContent variant="menu" aria-label={t("chat:environmentPicker.chooseWhereToRun")}>
            <Button
              variant="menu"
              size="menu-item"
              onClick={() => {
                onChange("local");
                setOpen(false);
              }}
            >
              <Laptop size={17} aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate text-left">
                {t("chat:environmentPicker.thisComputer")}
              </span>
              {environment === "local" && <Check size={16} aria-hidden="true" />}
            </Button>

            <Popover
              open={sshOpen}
              onOpenChange={(next) => {
                setSshOpen(next);
                if (!next) setQuery("");
              }}
            >
              <PopoverTrigger
                openOnHover
                delay={120}
                closeDelay={150}
                render={<Button variant="menu" size="menu-item" />}
              >
                <Terminal size={15} aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate text-left">
                  {t("chat:environmentPicker.sshHost")}
                </span>
                {environment === "ssh" && sshTarget && (
                  <span className="max-w-20 truncate text-right opacity-60">
                    {sshTarget.label ?? sshTarget.target}
                  </span>
                )}
                <ChevronRight size={14} aria-hidden="true" />
              </PopoverTrigger>
              <PopoverContent
                variant="menu"
                side="inline-end"
                aria-label={t("chat:environmentPicker.sshHost")}
              >
                <Command
                  items={filtered}
                  mode="none"
                  inline
                  open
                  autoHighlight={false}
                  value={query}
                  onValueChange={setQuery}
                  itemToStringValue={(host) => host.label}
                >
                  <CommandInput
                    variant="menu-search"
                    aria-label={t("chat:sshPicker.searchHosts")}
                    placeholder={t("chat:sshPicker.searchHosts")}
                    onClear={query ? () => setQuery("") : undefined}
                  />
                  <PopoverSeparator />
                  <CommandList size="menu">
                    {filtered.length > 0 ? (
                      <CommandGroup>
                        <CommandGroupLabel>{t("chat:sshPicker.sshConfig")}</CommandGroupLabel>
                        {filtered.map((host) => (
                          <CommandItem
                            key={host.id}
                            variant="menu"
                            value={host}
                            title={formatHostTooltip(host)}
                            onClick={() => handleSelectHost(host)}
                          >
                            <Terminal size={15} aria-hidden="true" />
                            <span className="min-w-0 flex-1 truncate">{host.label}</span>
                            {isSelectedHost(host) && <Check size={16} aria-hidden="true" />}
                          </CommandItem>
                        ))}
                      </CommandGroup>
                    ) : loading && !snapshot ? (
                      <p className="flex items-center gap-2 px-2 py-3 text-xs text-muted">
                        <Spinner size="xs" />
                        <span>{t("chat:sshPicker.scanning")}</span>
                      </p>
                    ) : (
                      <p className="px-2 py-3 text-xs text-muted">
                        {snapshot && !snapshot.sshAvailable
                          ? t("chat:sshPicker.sshUnavailable")
                          : query.trim()
                            ? t("chat:sshPicker.noMatchingHosts")
                            : (snapshot?.error ?? t("chat:sshPicker.noHostsFound"))}
                      </p>
                    )}
                  </CommandList>
                </Command>
                <PopoverSeparator />
                <Button
                  variant="menu"
                  size="menu-item"
                  onClick={() => {
                    setSshOpen(false);
                    setOpen(false);
                    setDialogOpen(true);
                  }}
                >
                  <Plus size={14} aria-hidden="true" />
                  <span className="min-w-0 flex-1 truncate">
                    {t("chat:sshPicker.connectToSshHost")}
                  </span>
                </Button>
              </PopoverContent>
            </Popover>

            <Button
              variant="menu"
              size="menu-item"
              disabled={!connected}
              onClick={() => {
                onChange("cloud");
                setOpen(false);
              }}
            >
              <Cloud size={17} aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate text-left">Bot</span>
              {environment === "cloud" && <Check size={16} aria-hidden="true" />}
            </Button>
            {!connected && (
              <Button
                variant="menu"
                size="menu-item"
                onClick={() => {
                  onSettings();
                  setOpen(false);
                }}
              >
                {t("chat:environmentPicker.connectToBot")}
              </Button>
            )}
          </PopoverContent>
        </Popover>

        {environment === "ssh" && sshTarget && sshConnection.status === "failed" && (
          <Tooltip content={t("chat:sshStatus.failed", { error: sshConnection.error })}>
            <Button
              variant="ghost-muted"
              size="icon-tiny"
              disabled={disabled}
              aria-label={t("chat:sshStatus.retry")}
              onClick={onRetrySsh}
            >
              <RotateCw size={13} aria-hidden="true" />
            </Button>
          </Tooltip>
        )}
      </div>

      <SshConnectDialog
        open={effectiveDialogOpen}
        onOpenChange={(next) => {
          setDialogOpen(next);
        }}
        snapshot={snapshot}
        loading={loading}
        configPath={sshConfigPath}
        selected={environment === "ssh" ? sshTarget : undefined}
        authPrompt={authPrompt}
        authSubmitting={authSubmitting}
        authHostLabel={sshTarget?.label ?? sshTarget?.target}
        onAnswerAuth={onAnswerSshAuth}
        onCancelAuth={onCancelSshAuth}
        onSelect={handleSelectBinding}
        onChooseConfigFile={() => void handleChooseConfigFile()}
        onResetConfigFile={() => void handleResetConfigFile()}
      />
    </>
  );
}
