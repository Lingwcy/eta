import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowRight, Check, Copy, ExternalLink, X } from "lucide-react";
import type { ComputeSession, ComputeTunnel, CreateComputeTunnelInput } from "@eta/compute/types";
import { t } from "@/i18n";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { pickRuntime, RuntimeSelect, StatusDot } from "./shared";

interface Props {
  accountId: string;
  sessions: readonly ComputeSession[];
  tunnels: readonly ComputeTunnel[];
  preferredSession?: string;
  busy: boolean;
  onStartTunnel: (input: CreateComputeTunnelInput) => Promise<unknown>;
  onStopTunnel: (tunnelId: string) => Promise<unknown>;
  onOpenUrl: (url: string) => void;
}

export function TunnelsPanel({
  accountId,
  sessions,
  tunnels,
  preferredSession,
  busy,
  onStartTunnel,
  onStopTunnel,
  onOpenUrl,
}: Props) {
  useTranslation();
  const [sessionName, setSessionName] = useState(() => pickRuntime(sessions, "", preferredSession));
  const [remotePort, setRemotePort] = useState("8080");
  const [localPort, setLocalPort] = useState("8080");
  const [copiedId, setCopiedId] = useState<string | null>(null);

  useEffect(() => {
    setSessionName((current) => pickRuntime(sessions, current, preferredSession));
  }, [sessions, preferredSession]);

  const accountTunnels = tunnels.filter((tunnel) => tunnel.accountId === accountId);

  const copy = (tunnel: ComputeTunnel) => {
    void navigator.clipboard?.writeText(tunnel.url);
    setCopiedId(tunnel.id);
    setTimeout(() => setCopiedId((current) => (current === tunnel.id ? null : current)), 1500);
  };

  return (
    <div className="flex flex-col gap-4">
      <form
        className="flex items-center gap-1.5 rounded-xl bg-contrast/[0.035] p-1.5 transition-[background-color,box-shadow] duration-(--eta-duration-fast) focus-within:bg-surface focus-within:ring-2 focus-within:ring-focus-ring-400/50"
        onSubmit={(event) => {
          event.preventDefault();
          if (!sessionName) return;
          void onStartTunnel({
            accountId,
            sessionName,
            remotePort: Number(remotePort),
            localPort: Number(localPort),
          });
        }}
      >
        <div className="shrink-0">
          <RuntimeSelect sessions={sessions} value={sessionName} onChange={setSessionName} />
        </div>
        <span className="flex-1" />
        <span className="w-20">
          <Input
            variant="tonal-compact"
            type="number"
            min="1"
            max="65535"
            aria-label={t("compute:tunnels.remotePort")}
            title={t("compute:tunnels.remotePort")}
            value={remotePort}
            onChange={(event) => setRemotePort(event.target.value)}
            required
          />
        </span>
        <ArrowRight size={14} className="shrink-0 text-subtle" aria-hidden="true" />
        <span className="w-20">
          <Input
            variant="tonal-compact"
            type="number"
            min="1"
            max="65535"
            aria-label={t("compute:tunnels.localPort")}
            title={t("compute:tunnels.localPort")}
            value={localPort}
            onChange={(event) => setLocalPort(event.target.value)}
            required
          />
        </span>
        <Button size="compact" type="submit" disabled={busy || !sessionName}>
          {t("compute:tunnels.start")}
        </Button>
      </form>

      {accountTunnels.length === 0 ? (
        <p className="py-6 text-center text-xs text-subtle">{t("compute:tunnels.empty")}</p>
      ) : (
        <Card>
          {accountTunnels.map((tunnel) => (
            <div key={tunnel.id} className="flex items-center gap-3 py-2.5">
              <StatusDot
                tone={
                  tunnel.status === "active"
                    ? "success"
                    : tunnel.status === "error"
                      ? "danger"
                      : "neutral"
                }
                label={tunnel.status}
              />
              <div className="min-w-0 flex-1">
                <p className="truncate font-mono text-[13px] tabular-nums text-heading">
                  {tunnel.localHost}:{tunnel.localPort}
                  <span className="text-subtle">
                    {" "}
                    → {tunnel.sessionName}:{tunnel.remotePort}
                  </span>
                </p>
                {tunnel.lastError && (
                  <p
                    className="mt-0.5 truncate text-xs text-danger-text-600"
                    title={[tunnel.lastError, ...tunnel.logs.slice(-6)].join("\n")}
                  >
                    {tunnel.lastError}
                  </p>
                )}
              </div>
              <Button
                variant="ghost-muted"
                size="icon-xs"
                aria-label={t("compute:tunnels.open")}
                title={t("compute:tunnels.open")}
                onClick={() => onOpenUrl(tunnel.url)}
              >
                <ExternalLink size={14} />
              </Button>
              <Button
                variant="ghost-muted"
                size="icon-xs"
                aria-label={t("compute:tunnels.copy")}
                title={
                  copiedId === tunnel.id ? t("compute:tunnels.copied") : t("compute:tunnels.copy")
                }
                onClick={() => copy(tunnel)}
              >
                {copiedId === tunnel.id ? (
                  <Check size={14} className="text-success-text-600" />
                ) : (
                  <Copy size={14} />
                )}
              </Button>
              <Button
                variant="ghost-muted"
                size="icon-xs"
                aria-label={t("compute:tunnels.stop")}
                title={t("compute:tunnels.stop")}
                onClick={() => void onStopTunnel(tunnel.id)}
              >
                <X size={14} />
              </Button>
            </div>
          ))}
        </Card>
      )}
    </div>
  );
}
