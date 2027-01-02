import { renderMessage } from "@/i18n/messages";
import { useTranslation } from "react-i18next";
import { t } from "@/i18n";
import { useEffect, useRef, useState } from "react";
import { Check, Copy, ExternalLink, KeyRound } from "lucide-react";
import type { LoginPrompt } from "../../../../../src/authentication.ts";
import type { useAuthentication } from "@/agent/use-authentication";
import { Dialog, DialogContent, DialogFooter, DialogHeader } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Alert } from "@/components/ui/alert";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Spinner } from "@/components/ui/spinner";
import { ProviderLogo } from "./provider-logo";

function LoginPromptForm({
  prompt,
  busy,
  onAnswer,
}: {
  prompt: LoginPrompt;
  busy: boolean;
  onAnswer: (id: string, value: string) => Promise<void>;
}) {
  useTranslation();
  const [value, setValue] = useState("");
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        void onAnswer(prompt.id, value);
        setValue("");
      }}
    >
      <label htmlFor={prompt.id} className="text-xs/5 font-medium text-heading">
        {prompt.message}
      </label>
      {prompt.type === "select" ? (
        <Select
          variant="menu"
          size="compact"
          label={prompt.message}
          value={value}
          onValueChange={setValue}
          options={(prompt.options ?? []).map((option) => ({
            value: option.id,
            label: option.label,
          }))}
          disabled={busy}
        />
      ) : (
        <Input
          variant="compact"
          id={prompt.id}
          type={prompt.type === "secret" ? "password" : "text"}
          autoComplete="off"
          autoFocus
          value={value}
          onValueChange={setValue}
          placeholder={prompt.placeholder}
          disabled={busy}
        />
      )}
      <DialogFooter>
        <Button
          size="compact"
          type="submit"
          disabled={busy || (prompt.type === "select" && !value)}
        >
          {busy && <Spinner size="xs" />}
          {busy ? t("settings:loginDialog.submitting") : t("settings:loginDialog.continue")}
        </Button>
      </DialogFooter>
    </form>
  );
}

export function LoginDialog({
  auth,
  name,
}: {
  auth: ReturnType<typeof useAuthentication>;
  name: string;
}) {
  useTranslation();
  const login = auth.login;
  const [copied, setCopied] = useState<string | null>(null);
  const copyTimer = useRef<number | undefined>(undefined);
  useEffect(
    () => () => {
      if (copyTimer.current !== undefined) window.clearTimeout(copyTimer.current);
    },
    [],
  );
  const copyText = (key: string, value: string) => {
    void navigator.clipboard
      .writeText(value)
      .then(() => {
        if (copyTimer.current !== undefined) window.clearTimeout(copyTimer.current);
        setCopied(key);
        copyTimer.current = window.setTimeout(() => {
          copyTimer.current = undefined;
          setCopied((current) => (current === key ? null : current));
        }, 1500);
      })
      .catch(() => {});
  };
  return (
    <Dialog
      open={!!login}
      onOpenChange={(open) => {
        if (!open) void auth.close();
      }}
    >
      <DialogContent variant="compact-form">
        <DialogHeader
          icon={login ? <ProviderLogo id={login.provider} name={name} /> : undefined}
          title={`${t("settings:loginDialog.connect")}${name}`}
          closeLabel={t("settings:loginDialog.closeAndCancelSignIn")}
          disabled={auth.busy}
          onClose={() => void auth.close()}
        />
        <p className="mt-1 mb-3 shrink-0 text-xs/4 text-subtle">
          {login?.method === "oauth"
            ? t("settings:loginDialog.continueWithYourAccount")
            : t("settings:loginDialog.configureYourApiKeyAndProviderParameters")}
        </p>
        <ScrollArea gutter="overlay" className="min-h-0 flex-1">
          {auth.error && (
            <div className="mb-3">
              <Alert size="compact">{renderMessage(auth.error)}</Alert>
            </div>
          )}
          {login?.status === "completed" ? (
            <div className="flex flex-col items-center gap-2.5 py-6 text-center">
              <span className="flex size-10 items-center justify-center rounded-full bg-success-tint-50 text-success-text-600">
                <Check size={20} />
              </span>
              <p className="text-sm font-semibold text-heading">
                {t("settings:loginDialog.connectedSuccessfully")}
              </p>
              <p className="text-xs text-subtle">
                {t("settings:loginDialog.modelsHaveBeenAddedToTheAvailable")}
              </p>
              <Button size="compact" onClick={() => void auth.close()}>
                {t("settings:loginDialog.done")}
              </Button>
            </div>
          ) : login?.status === "failed" || login?.status === "cancelled" ? (
            <div className="flex flex-col gap-3">
              <Alert size="compact">
                {login.messageKey
                  ? t(login.messageKey, { defaultValue: login.message })
                  : login.message}
              </Alert>
              <DialogFooter>
                <Button size="compact" onClick={() => void auth.close()}>
                  {t("settings:loginDialog.backToSettings")}
                </Button>
              </DialogFooter>
            </div>
          ) : (
            <div className="flex flex-col gap-3.5">
              {login && (
                <p
                  role="status"
                  className="flex items-start gap-2 text-xs/5 break-words text-subtle"
                >
                  {login.prompt ? (
                    <KeyRound size={14} className="mt-0.5 shrink-0" />
                  ) : (
                    <Spinner size="xs" className="mt-1" />
                  )}
                  <span className="min-w-0 break-words">
                    {login.messageKey
                      ? t(login.messageKey, { defaultValue: login.message })
                      : login.message}
                  </span>
                </p>
              )}
              {login?.deviceCode && (
                <div className="flex items-center justify-between rounded-xl bg-contrast/[0.04] px-3 py-2">
                  <code className="select-all font-mono text-base font-semibold tracking-[0.16em] tabular-nums">
                    {login.deviceCode}
                  </code>
                  <Button
                    variant="ghost-muted"
                    size="icon-xs"
                    aria-label={t("settings:loginDialog.copyDeviceCode")}
                    onClick={() => copyText(login.id, login.deviceCode ?? "")}
                  >
                    {copied === login.id ? (
                      <Check size={14} className="text-success-text-600" />
                    ) : (
                      <Copy size={14} />
                    )}
                  </Button>
                </div>
              )}
              {login?.links.map((link) => (
                <div key={link.url} className="flex items-center gap-1.5">
                  <Button
                    variant="secondary"
                    size="compact"
                    onClick={() => void auth.openLink(link.url)}
                  >
                    <ExternalLink size={13} />
                    {link.labelKey
                      ? t(link.labelKey, { defaultValue: link.label ?? "" })
                      : (link.label ?? t("settings:loginDialog.openAuthorizationLink"))}
                  </Button>
                  <Button
                    variant="ghost-muted"
                    size="icon-xs"
                    aria-label={t("settings:loginDialog.copyAuthorizationLink")}
                    onClick={() => copyText(link.url, link.url)}
                  >
                    {copied === link.url ? (
                      <Check size={14} className="text-success-text-600" />
                    ) : (
                      <Copy size={14} />
                    )}
                  </Button>
                </div>
              ))}
              {login?.prompt && (
                <LoginPromptForm
                  key={login.prompt.id}
                  prompt={login.prompt}
                  busy={auth.busy}
                  onAnswer={auth.answer}
                />
              )}
              <p className="text-[11px]/4 text-muted">
                {t("settings:loginDialog.credentialsAreSavedOnlyOnThisComputer")}
              </p>
            </div>
          )}
        </ScrollArea>
      </DialogContent>
    </Dialog>
  );
}
