import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, KeyRound, Terminal } from "lucide-react";
import { bindingFromSshTarget, parseSshTargetInput } from "@eta/ssh/parse";
import type {
  SshAuthPrompt,
  SshBinding,
  SshDiscoverySnapshot,
  SshTarget,
} from "@eta/core/shared/ssh";
import { t } from "@/i18n";
import { Dialog, DialogContent, DialogFooter, DialogHeader } from "@/components/ui/dialog";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import {
  ScrollAreaContent,
  ScrollAreaRoot,
  ScrollAreaScrollbar,
  ScrollAreaViewport,
} from "@/components/ui/scroll-area";

function formatConfigDisplay(snapshot?: SshDiscoverySnapshot, configPath?: string): string {
  if (!snapshot) {
    return configPath ?? t("chat:sshDialog.defaultConfig");
  }
  if (snapshot.isDefaultConfig) {
    return t("chat:sshDialog.defaultConfig");
  }
  return snapshot.configPath;
}

function formatHostEndpoint(host: SshTarget): string {
  return `${host.user ? `${host.user}@` : ""}${host.host}${
    host.port && host.port !== 22 ? `:${host.port}` : ""
  }`;
}

function formatHostTooltip(host: SshTarget): string {
  const endpoint = formatHostEndpoint(host);
  return endpoint === host.alias ? host.alias : `${host.alias} (${endpoint})`;
}

export function SshConnectDialog({
  open,
  onOpenChange,
  snapshot,
  loading,
  configPath,
  selected,
  authPrompt,
  authSubmitting,
  authHostLabel,
  onAnswerAuth,
  onCancelAuth,
  onSelect,
  onChooseConfigFile,
  onResetConfigFile,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  snapshot?: SshDiscoverySnapshot;
  loading: boolean;
  configPath?: string;
  selected?: SshBinding;
  authPrompt?: SshAuthPrompt;
  authSubmitting?: boolean;
  authHostLabel?: string;
  onAnswerAuth?: (value: string) => void;
  onCancelAuth?: () => void;
  onSelect: (binding: SshBinding) => void;
  onChooseConfigFile: () => void;
  onResetConfigFile: () => void;
}) {
  useTranslation();
  const [input, setInput] = useState("");
  const [authValue, setAuthValue] = useState("");
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (!open) {
      setInput("");
      setAuthValue("");
      setError(undefined);
    }
  }, [open]);

  useEffect(() => {
    setAuthValue("");
  }, [authPrompt?.id]);

  const hosts = snapshot?.targets ?? [];
  const isCustomConfig = Boolean(snapshot && !snapshot.isDefaultConfig);

  const handleOpenChange = (next: boolean) => {
    if (!next && authPrompt) {
      onCancelAuth?.();
    }
    onOpenChange(next);
  };

  const handleSubmitHost = (event: React.FormEvent) => {
    event.preventDefault();
    const raw = input.trim();
    if (!raw) return;

    const exactAlias = hosts.find((item) => item.alias === raw);
    if (exactAlias) {
      onSelect(bindingFromSshTarget(exactAlias));
      onOpenChange(false);
      return;
    }

    const parsed = parseSshTargetInput(raw);
    if (!parsed) {
      setError(t("chat:sshDialog.invalidHost"));
      return;
    }

    const binding: SshBinding =
      isCustomConfig && snapshot && !parsed.configFile
        ? { ...parsed, configFile: snapshot.configPath }
        : parsed;

    setError(undefined);
    onSelect(binding);
    onOpenChange(false);
  };

  const handleSubmitAuth = (event: React.FormEvent) => {
    event.preventDefault();
    if (!authPrompt || authSubmitting) return;
    onAnswerAuth?.(authValue);
  };

  const handlePickHost = (host: SshTarget) => {
    onSelect(bindingFromSshTarget(host));
    onOpenChange(false);
  };

  const isSelectedHost = (host: SshTarget) =>
    selected !== undefined &&
    selected.target === host.target &&
    (selected.port ?? 22) === (host.port ?? 22) &&
    (selected.configFile ?? undefined) === (host.configFile ?? undefined);

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        variant="compact-form"
        aria-label={
          authPrompt
            ? t("chat:sshAuth.title", { host: authHostLabel ?? selected?.label ?? "" })
            : t("chat:sshDialog.title")
        }
      >
        {authPrompt ? (
          <div className="flex flex-col gap-3">
            <DialogHeader
              icon={<KeyRound size={15} className="shrink-0 text-subtle" aria-hidden="true" />}
              title={t("chat:sshAuth.title", {
                host: authHostLabel ?? selected?.label ?? selected?.target ?? "",
              })}
              closeLabel={t("chat:sshDialog.close")}
            />

            <p className="break-words text-xs/5 text-heading">{authPrompt.message}</p>

            {authPrompt.secret ? (
              <form onSubmit={handleSubmitAuth} className="flex items-center gap-2">
                <div className="min-w-0 flex-1">
                  <Input
                    variant="compact"
                    autoFocus
                    type="password"
                    autoComplete="off"
                    value={authValue}
                    disabled={authSubmitting}
                    onChange={(event) => setAuthValue(event.target.value)}
                    placeholder={t("chat:sshAuth.placeholder")}
                    aria-label={t("chat:sshAuth.placeholder")}
                  />
                </div>
                <Button type="submit" variant="default" size="compact" disabled={authSubmitting}>
                  {authSubmitting && <Spinner size="xs" />}
                  {authSubmitting ? t("chat:sshAuth.submitting") : t("chat:sshAuth.continue")}
                </Button>
              </form>
            ) : (
              <DialogFooter>
                <Button
                  variant="ghost-muted"
                  size="compact"
                  disabled={authSubmitting}
                  onClick={() => handleOpenChange(false)}
                >
                  {t("chat:sshAuth.cancel")}
                </Button>
                <Button
                  variant="default"
                  size="compact"
                  disabled={authSubmitting}
                  onClick={() => onAnswerAuth?.("yes")}
                >
                  {authSubmitting && <Spinner size="xs" />}
                  {authSubmitting ? t("chat:sshAuth.submitting") : t("chat:sshAuth.continue")}
                </Button>
              </DialogFooter>
            )}

            <p className="text-[11px]/4 text-subtle">{t("chat:sshAuth.hint")}</p>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            <DialogHeader
              title={t("chat:sshDialog.title")}
              closeLabel={t("chat:sshDialog.close")}
            />

            <p className="-mt-1 text-xs/4 text-subtle">{t("chat:sshDialog.description")}</p>

            <form onSubmit={handleSubmitHost} className="flex items-center gap-1.5">
              <div className="min-w-0 flex-1">
                <Input
                  variant="compact"
                  autoFocus
                  value={input}
                  onChange={(event) => {
                    setInput(event.target.value);
                    setError(undefined);
                  }}
                  placeholder={t("chat:sshDialog.inputPlaceholder")}
                  aria-label={t("chat:sshDialog.inputPlaceholder")}
                />
              </div>
              <Button type="submit" variant="default" size="compact" disabled={!input.trim()}>
                {t("chat:sshDialog.connect")}
              </Button>
            </form>

            {(error || snapshot?.error) && <Alert size="compact">{error ?? snapshot?.error}</Alert>}

            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-contrast/[0.035] px-3 py-1.5 text-xs">
              <div className="flex min-w-0 items-center gap-1.5">
                <span className="shrink-0 text-subtle">{t("chat:sshDialog.sshConfigLabel")}</span>
                <span
                  className="truncate font-mono text-[11px] font-medium text-heading"
                  title={snapshot?.configPath ?? configPath}
                >
                  {formatConfigDisplay(snapshot, configPath)}
                </span>
                {loading && snapshot && <Spinner size="xs" />}
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <Button variant="link" size="toolbar" onClick={onChooseConfigFile}>
                  {t("chat:sshDialog.chooseFile")}
                </Button>
                {isCustomConfig && (
                  <Button variant="link" size="toolbar" onClick={onResetConfigFile}>
                    {t("chat:sshDialog.useDefault")}
                  </Button>
                )}
              </div>
            </div>

            <div className="flex flex-col gap-1">
              {loading && !snapshot ? (
                <p className="flex items-center gap-2 px-1 py-2 text-xs text-muted">
                  <Spinner size="xs" />
                  <span>{t("chat:sshPicker.scanning")}</span>
                </p>
              ) : snapshot && !snapshot.sshAvailable ? (
                <p className="px-1 py-2 text-xs text-muted">{t("chat:sshPicker.sshUnavailable")}</p>
              ) : hosts.length === 0 ? (
                <p className="px-1 py-2 text-xs text-muted">{t("chat:sshDialog.noHosts")}</p>
              ) : (
                <ScrollAreaRoot
                  className={cn(
                    "rounded-xl bg-contrast/[0.03] transition-opacity duration-(--eta-duration-fast)",
                    loading && "opacity-60",
                  )}
                >
                  <ScrollAreaViewport className="h-auto max-h-[210px]" overscroll="auto">
                    <ScrollAreaContent gutter="overlay">
                      <div className="flex flex-col gap-0.5 p-1">
                        {hosts.map((host) => {
                          const active = isSelectedHost(host);
                          const endpoint = formatHostEndpoint(host);
                          return (
                            <Button
                              key={host.id}
                              variant="menu"
                              size="menu-item"
                              selected={active}
                              title={formatHostTooltip(host)}
                              onClick={() => handlePickHost(host)}
                            >
                              <Terminal aria-hidden="true" />
                              <span className="min-w-0 flex-1 truncate font-medium">
                                {host.label}
                              </span>
                              {endpoint !== host.label && (
                                <span className="max-w-36 shrink-0 truncate font-mono text-[11px] opacity-55">
                                  {endpoint}
                                </span>
                              )}
                              <span className="flex w-3.5 shrink-0 items-center justify-center">
                                {active && <Check aria-hidden="true" />}
                              </span>
                            </Button>
                          );
                        })}
                      </div>
                    </ScrollAreaContent>
                  </ScrollAreaViewport>
                  <ScrollAreaScrollbar />
                </ScrollAreaRoot>
              )}
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
