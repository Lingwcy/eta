import { useEffect, useState } from "react";
import { Copy, ExternalLink, Network, Plus, Square } from "lucide-react";
import type { ComputeSession, ComputeTunnel, CreateComputeTunnelInput } from "@eta/compute/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { RuntimeSelect, StatusPill } from "./shared";

interface Props {
  zh: boolean;
  accountId: string;
  sessions: readonly ComputeSession[];
  tunnels: readonly ComputeTunnel[];
  defaultSessionName?: string;
  busy: boolean;
  onStartTunnel: (input: CreateComputeTunnelInput) => Promise<void>;
  onStopTunnel: (tunnelId: string) => Promise<void>;
  onOpenUrl: (url: string) => void;
}

export function TunnelsPanel({
  zh,
  accountId,
  sessions,
  tunnels,
  defaultSessionName,
  busy,
  onStartTunnel,
  onStopTunnel,
  onOpenUrl,
}: Props) {
  const [sessionName, setSessionName] = useState(defaultSessionName ?? sessions[0]?.name ?? "");
  const [remotePort, setRemotePort] = useState("8080");
  const [localPort, setLocalPort] = useState("8080");
  const [copiedId, setCopiedId] = useState<string | null>(null);

  useEffect(() => {
    if (defaultSessionName && sessions.some((s) => s.name === defaultSessionName)) {
      setSessionName(defaultSessionName);
    } else if (!sessions.some((s) => s.name === sessionName)) {
      setSessionName(sessions[0]?.name ?? "");
    }
  }, [defaultSessionName, sessions, sessionName]);

  const accountTunnels = tunnels.filter((tunnel) => tunnel.accountId === accountId);

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!sessionName) return;
    await onStartTunnel({
      accountId,
      sessionName,
      remotePort: Number(remotePort),
      localPort: Number(localPort),
    });
  };

  const handleCopy = (tunnel: ComputeTunnel) => {
    void navigator.clipboard?.writeText(tunnel.url);
    setCopiedId(tunnel.id);
    setTimeout(() => setCopiedId((curr) => (curr === tunnel.id ? null : curr)), 1500);
  };

  return (
    <div className="flex flex-col gap-5">
      <section className="flex flex-col gap-3 rounded-xl border border-border bg-surface p-4">
        <div className="flex flex-col gap-0.5">
          <h2 className="text-sm font-medium text-heading">
            {zh ? "创建本地端口转发（127.0.0.1）" : "Forward runtime port to 127.0.0.1"}
          </h2>
          <p className="text-xs text-subtle">
            {zh
              ? "通过 colab ssh --proxy-mode 建立本地 SSH 隧道，仅绑定 127.0.0.1。"
              : "Creates an OpenSSH tunnel over colab ssh --proxy-mode, bound safely to 127.0.0.1."}
          </p>
        </div>

        <form
          onSubmit={(event) => void handleSubmit(event)}
          className="flex flex-wrap items-end gap-3"
        >
          <label className="flex min-w-[160px] flex-1 flex-col gap-1 text-xs text-subtle">
            <span>{zh ? "目标实例" : "Target runtime"}</span>
            <RuntimeSelect
              zh={zh}
              sessions={sessions}
              value={sessionName}
              onChange={setSessionName}
            />
          </label>

          <label className="flex w-28 flex-col gap-1 text-xs text-subtle">
            <span>{zh ? "远端端口" : "Remote port"}</span>
            <Input
              type="number"
              min="1"
              max="65535"
              value={remotePort}
              onChange={(event) => setRemotePort(event.target.value)}
              required
            />
          </label>

          <label className="flex w-28 flex-col gap-1 text-xs text-subtle">
            <span>{zh ? "本地端口" : "Local port"}</span>
            <Input
              type="number"
              min="1"
              max="65535"
              value={localPort}
              onChange={(event) => setLocalPort(event.target.value)}
              required
            />
          </label>

          <Button variant="default" size="sm" type="submit" disabled={busy || !sessionName}>
            {busy ? <Spinner size="sm" /> : <Plus size={14} />}
            <span>{zh ? "建立转发" : "Start forward"}</span>
          </Button>
        </form>
      </section>

      <section className="flex flex-col gap-3">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-medium text-heading">
            {zh ? "端口转发列表" : "Active port forwards"}
          </h3>
          <span className="text-xs text-subtle">{accountTunnels.length}</span>
        </div>

        {accountTunnels.length === 0 ? (
          <div className="rounded-xl border border-border/80 bg-surface-subtle px-4 py-8 text-center text-xs text-subtle">
            {zh ? "当前没有活跃的端口转发" : "No port forwards active"}
          </div>
        ) : (
          <div className="flex flex-col divide-y divide-border rounded-xl border border-border bg-surface">
            {accountTunnels.map((tunnel) => (
              <div key={tunnel.id} className="flex flex-col gap-2 px-4 py-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <Network size={14} className="text-subtle" aria-hidden="true" />
                    <span className="font-mono text-sm font-medium text-heading">
                      {tunnel.localHost}:{tunnel.localPort} → {tunnel.sessionName}:
                      {tunnel.remotePort}
                    </span>
                    <StatusPill
                      status={tunnel.status}
                      tone={
                        tunnel.status === "active"
                          ? "success"
                          : tunnel.status === "error"
                            ? "danger"
                            : "neutral"
                      }
                    />
                  </div>

                  <div className="flex items-center gap-1.5">
                    <Button variant="ghost" size="compact" onClick={() => onOpenUrl(tunnel.url)}>
                      <ExternalLink size={13} />
                      <span>{zh ? "在浏览器打开" : "Open"}</span>
                    </Button>
                    <Button variant="ghost" size="compact" onClick={() => handleCopy(tunnel)}>
                      <Copy size={13} />
                      <span>{copiedId === tunnel.id ? (zh ? "已复制" : "Copied") : "URL"}</span>
                    </Button>
                    <Button
                      variant="outline"
                      size="compact"
                      onClick={() => void onStopTunnel(tunnel.id)}
                    >
                      <Square size={12} />
                      <span>{zh ? "断开" : "Stop"}</span>
                    </Button>
                  </div>
                </div>
                {tunnel.lastError && (
                  <p className="font-mono text-[11px] text-danger-text-600">{tunnel.lastError}</p>
                )}
                {tunnel.logs.length > 0 && (
                  <pre className="max-h-24 overflow-y-auto rounded-lg bg-surface-subtle px-3 py-2 font-mono text-[11px] text-subtle">
                    {tunnel.logs.slice(-6).join("\n")}
                  </pre>
                )}
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
