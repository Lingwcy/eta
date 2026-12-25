import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, KeyRound, Terminal, X } from "lucide-react";
import { bindingFromSshTarget, parseSshTargetInput } from "@eta/ssh/parse";
import type {
  SshAuthPrompt,
  SshBinding,
  SshDiscoverySnapshot,
  SshTarget,
} from "@eta/core/shared/ssh";
import { t } from "@/i18n";
import { Dialog, DialogClose, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ScrollArea, ScrollAreaViewport } from "@/components/ui/scroll-area";

function formatConfigDisplay(snapshot?: SshDiscoverySnapshot, configPath?: string): string {
  if (!snapshot) {
    return configPath ?? t("chat:sshDialog.defaultConfig");
  }
  if (snapshot.isDefaultConfig) {
    return t("chat:sshDialog.defaultConfig");
  }
  return snapshot.configPath;
}

function formatHostTooltip(host: SshTarget): string {
  const endpoint = `${host.user ? `${host.user}@` : ""}${host.host}${
    host.port && host.port !== 22 ? `:${host.port}` : ""
  }`;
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
          <>
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <KeyRound size={16} className="shrink-0 text-subtle" aria-hidden="true" />
                <DialogTitle className="truncate text-[16px] font-semibold tracking-tight text-heading">
                  {t("chat:sshAuth.title", {
                    host: authHostLabel ?? selected?.label ?? selected?.target ?? "",
                  })}
                </DialogTitle>
              </div>
              <DialogClose
                render={
                  <Button
                    variant="ghost-muted"
                    size="icon-xs"
                    aria-label={t("chat:sshDialog.close")}
                  />
                }
              >
                <X size={15} aria-hidden="true" />
              </DialogClose>
            </div>

            <p className="mt-2 break-words text-[13px] leading-snug text-heading">
              {authPrompt.message}
            </p>

            {authPrompt.secret ? (
              <form onSubmit={handleSubmitAuth} className="mt-3 flex items-center gap-2">
                <div className="min-w-0 flex-1">
                  <Input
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
                <Button type="submit" variant="default" size="default" disabled={authSubmitting}>
                  {authSubmitting ? t("chat:sshAuth.submitting") : t("chat:sshAuth.continue")}
                </Button>
              </form>
            ) : (
              <div className="mt-3.5 flex items-center justify-end gap-2">
                <Button
                  variant="outline"
                  size="default"
                  disabled={authSubmitting}
                  onClick={() => handleOpenChange(false)}
                >
                  {t("chat:sshAuth.cancel")}
                </Button>
                <Button
                  variant="default"
                  size="default"
                  disabled={authSubmitting}
                  onClick={() => onAnswerAuth?.("yes")}
                >
                  {authSubmitting ? t("chat:sshAuth.submitting") : t("chat:sshAuth.continue")}
                </Button>
              </div>
            )}

            <p className="mt-2.5 text-xs leading-relaxed text-subtle">{t("chat:sshAuth.hint")}</p>
          </>
        ) : (
          <>
            <div className="flex items-center justify-between gap-2">
              <DialogTitle className="text-[16px] font-semibold tracking-tight text-heading">
                {t("chat:sshDialog.title")}
              </DialogTitle>
              <DialogClose
                render={
                  <Button
                    variant="ghost-muted"
                    size="icon-xs"
                    aria-label={t("chat:sshDialog.close")}
                  />
                }
              >
                <X size={15} aria-hidden="true" />
              </DialogClose>
            </div>

            <p className="mt-1.5 text-[13px] leading-snug text-subtle">
              {t("chat:sshDialog.description")}
            </p>

            <form onSubmit={handleSubmitHost} className="mt-3.5 flex items-center gap-2">
              <div className="min-w-0 flex-1">
                <Input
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
              <Button type="submit" variant="default" size="default" disabled={!input.trim()}>
                {t("chat:sshDialog.connect")}
              </Button>
            </form>

            {(error || snapshot?.error) && (
              <p role="alert" className="mt-1.5 text-xs text-danger-text-600">
                {error ?? snapshot?.error}
              </p>
            )}

            <div className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-subtle">
              <span>{t("chat:sshDialog.sshConfigLabel")}</span>
              <span
                className="max-w-[200px] truncate font-medium text-heading"
                title={snapshot?.configPath ?? configPath}
              >
                {formatConfigDisplay(snapshot, configPath)}
              </span>
              <Button variant="link" size="toolbar" onClick={onChooseConfigFile}>
                {t("chat:sshDialog.chooseFile")}
              </Button>
              {isCustomConfig && (
                <Button variant="link" size="toolbar" onClick={onResetConfigFile}>
                  {t("chat:sshDialog.useDefault")}
                </Button>
              )}
            </div>

            <div className="mt-4">
              <p className="mb-1.5 text-xs font-medium text-subtle">
                {t("chat:sshPicker.sshConfig")}
              </p>
              {loading && !snapshot ? (
                <p className="py-2 text-xs text-muted">{t("chat:sshPicker.scanning")}</p>
              ) : snapshot && !snapshot.sshAvailable ? (
                <p className="py-2 text-xs text-muted">{t("chat:sshPicker.sshUnavailable")}</p>
              ) : hosts.length === 0 ? (
                <p className="py-2 text-xs text-muted">{t("chat:sshDialog.noHosts")}</p>
              ) : (
                <ScrollArea>
                  <ScrollAreaViewport className="h-auto max-h-[220px]" overscroll="auto">
                    <div className="flex flex-col gap-0.5">
                      {hosts.map((host) => {
                        const active = isSelectedHost(host);
                        return (
                          <Button
                            key={host.id}
                            variant="ghost"
                            size="row-sm"
                            selected={active}
                            title={formatHostTooltip(host)}
                            onClick={() => handlePickHost(host)}
                          >
                            <Terminal size={15} aria-hidden="true" />
                            <span className="min-w-0 flex-1 truncate font-medium text-heading">
                              {host.label}
                            </span>
                            {active && <Check size={15} aria-hidden="true" />}
                          </Button>
                        );
                      })}
                    </div>
                  </ScrollAreaViewport>
                </ScrollArea>
              )}
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
