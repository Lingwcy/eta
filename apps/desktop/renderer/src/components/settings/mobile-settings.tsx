import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { QrCode, RefreshCw, Smartphone } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import { currentFormatLocale, t } from "@/i18n";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogContent, DialogHeader } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import type { MobileCommand, MobileStatus } from "../../../../src/shared/mobile.ts";
import { SettingsRow, SettingsSection } from "./settings-section";

export function MobileSettings({ active }: { active: boolean }) {
  return active ? <MobilePanel /> : null;
}

function cancel(id: string) {
  void window.eta.mobile({ action: "cancel-pair", id }).catch(() => {});
}

function MobilePanel() {
  useTranslation();
  const [status, setStatus] = useState<MobileStatus>();
  const [invitation, setInvitation] = useState<MobileStatus["invitation"]>();
  const [open, setOpen] = useState(false);
  // Retire the ticket immediately, but keep the QR in the layout until the dialog exits.
  const ticket = open ? invitation : undefined;
  const [pendingAction, setPendingAction] = useState<
    | { readonly kind: "pair" }
    | { readonly kind: "toggle" }
    | { readonly kind: "revoke"; readonly id: string }
    | null
  >(null);
  const busy = pendingAction !== null;
  const [failed, setFailed] = useState(false);
  const [offline, setOffline] = useState(false);
  const [expired, setExpired] = useState(false);
  const revision = useRef(0);
  const act = async (command: MobileCommand) => {
    const request = ++revision.current;
    setPendingAction(
      command.action === "pair"
        ? { kind: "pair" }
        : command.action === "revoke"
          ? { kind: "revoke", id: command.id }
          : command.action === "enable" || command.action === "disable"
            ? { kind: "toggle" }
            : null,
    );
    setFailed(false);
    try {
      const next = await window.eta.mobile(command);
      if (revision.current !== request) {
        if (next.invitation) cancel(next.invitation.id);
        return;
      }
      setStatus(next);
      if (next.invitation) {
        setExpired(false);
        setInvitation(next.invitation);
        setOpen(true);
      }
    } catch {
      if (revision.current === request) setFailed(true);
    } finally {
      if (revision.current === request) setPendingAction(null);
    }
  };
  useEffect(
    () => () => {
      ++revision.current;
    },
    [],
  );
  useEffect(() => {
    if (ticket) return () => cancel(ticket.id);
  }, [ticket]);
  useEffect(() => {
    if (busy) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      const request = revision.current;
      try {
        const next = await window.eta.mobile({ action: "status" });
        if (!active || revision.current !== request) return;
        setStatus(next);
        setOffline(false);
        if (ticket && next.invitationId !== ticket.id) {
          if (ticket.expiresAt <= Date.now() && !next.invitationId) setExpired(true);
          else setOpen(false);
        }
      } catch {
        if (active && revision.current === request) setOffline(true);
      } finally {
        if (active) timer = setTimeout(refresh, ticket ? 1000 : 4000);
      }
    };
    void refresh();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [busy, ticket]);
  const missing =
    status?.configured.filter(
      (address) => !status.interfaces.some((item) => item.address === address),
    ) ?? [];
  const networks = [
    ...(status?.interfaces ?? []),
    ...missing.map((address) => ({ address, name: "", tailscale: address.startsWith("100.") })),
  ];
  const pair = () => void act({ action: "pair" });
  const error = (failed || offline) && <Alert size="compact">{t("settings:mobile.error")}</Alert>;
  return (
    <>
      <SettingsSection title={t("settings:mobile.connection")}>
        {networks.map(({ address, name, tailscale }) => {
          const label = tailscale ? "Tailscale" : t("settings:mobile.lan");
          const enabled = status!.configured.includes(address);
          const unavailable = enabled && (!name || !status!.listening.includes(address));
          return (
            <SettingsRow
              key={address}
              title={label}
              description={
                <span className="inline-flex flex-wrap items-center gap-x-1">
                  <span className="font-mono tabular-nums">
                    {address}:{status!.port}
                  </span>
                  {name && <span>· {name}</span>}
                  {unavailable && (
                    <span className="text-warning-text-600">
                      · {t("settings:mobile.unavailable")}
                    </span>
                  )}
                </span>
              }
            >
              <Switch
                aria-label={`${label} ${address}`}
                checked={enabled}
                disabled={busy}
                onCheckedChange={(checked) =>
                  void act({ action: checked ? "enable" : "disable", address })
                }
              />
            </SettingsRow>
          );
        })}
        {!status && !offline && (
          <div className="flex items-center gap-2 py-3 text-xs text-muted">
            <Spinner size="xs" />
          </div>
        )}
        {status && !networks.length && (
          <SettingsRow title={t("settings:mobile.noNetwork")}>{null}</SettingsRow>
        )}
      </SettingsSection>
      <p className="mt-2 px-1 text-xs/5 text-subtle">{t("settings:mobile.networks")}</p>
      {!ticket && error && <div className="mt-2.5">{error}</div>}
      <section className="mt-6">
        <div className="mb-1.5 flex items-center justify-between gap-3 px-1">
          <h3 className="text-[11px] font-medium text-muted">{t("settings:mobile.devices")}</h3>
          <Button
            size="compact"
            variant="secondary"
            disabled={busy || !status?.listening.length}
            onClick={pair}
          >
            {pendingAction?.kind === "pair" ? (
              <Spinner size="xs" />
            ) : (
              <QrCode size={13.5} aria-hidden="true" />
            )}
            {t("settings:mobile.pair")}
          </Button>
        </div>
        <Card>
          {status && !status.devices.length && (
            <p className="py-4 text-center text-xs text-subtle">
              {status.listening.length ? t("settings:mobile.empty") : t("settings:mobile.off")}
            </p>
          )}
          {status?.devices.map((device) => (
            <div key={device.id} className="flex items-center gap-3 py-2.5">
              <div className="grid size-8 shrink-0 place-items-center rounded-lg bg-contrast/[0.045] text-muted">
                <Smartphone size={15} aria-hidden="true" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="truncate text-[13px] font-medium text-heading">{device.name}</p>
                <div className="mt-0.5 flex items-center gap-1.5 text-xs tabular-nums text-subtle">
                  <span
                    className={`size-1.5 rounded-full ${device.online ? "bg-success-text-500" : "bg-contrast/25"}`}
                  />
                  {device.online ? t("settings:mobile.online") : t("settings:mobile.offline")} ·{" "}
                  {new Date(device.pairedAt).toLocaleString(currentFormatLocale(), {
                    dateStyle: "medium",
                    timeStyle: "short",
                  })}
                </div>
              </div>
              <Button
                variant="ghost-muted"
                size="compact"
                disabled={busy}
                onClick={() => void act({ action: "revoke", id: device.id })}
              >
                {pendingAction?.kind === "revoke" && pendingAction.id === device.id && (
                  <Spinner size="xs" />
                )}
                {t("settings:mobile.remove")}
              </Button>
            </div>
          ))}
        </Card>
        <p className="mt-2 px-1 text-xs/5 text-subtle">{t("settings:mobile.access")}</p>
      </section>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!next && !busy) setOpen(false);
        }}
        onOpenChangeComplete={(visible) => {
          if (!visible && !open) setInvitation(undefined);
        }}
      >
        <DialogContent variant="compact-form">
          <DialogHeader
            title={t("settings:mobile.pair")}
            closeLabel={t("settings:mobile.close")}
            disabled={busy}
            onClose={() => setOpen(false)}
          />
          <div className="flex flex-col items-center gap-3 pt-2.5 pb-3 text-center">
            <p className="text-xs/5 text-subtle">{t("settings:mobile.scan")}</p>
            {expired ? (
              <div
                role="status"
                className="flex size-[216px] flex-col items-center justify-center gap-2 rounded-2xl bg-contrast/[0.035] px-4 text-xs text-subtle"
              >
                <QrCode size={22} className="text-muted" aria-hidden="true" />
                <span>{t("settings:mobile.expired")}</span>
              </div>
            ) : (
              invitation && (
                <div className="rounded-2xl bg-white p-2.5 shadow-xs dark:shadow-none">
                  <QRCodeSVG value={invitation.code} size={196} marginSize={3} level="M" />
                </div>
              )
            )}
            {!expired && <p className="text-[11px]/4 text-muted">{t("settings:mobile.expiry")}</p>}
            {error && <div className="w-full text-left">{error}</div>}
          </div>
          <div className="flex justify-center pt-1">
            <Button variant="ghost-muted" size="compact" disabled={busy} onClick={pair}>
              <RefreshCw
                size={13}
                aria-hidden="true"
                className={cn(pendingAction?.kind === "pair" && "motion-safe:animate-spin")}
              />
              {t("settings:mobile.regenerate")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
