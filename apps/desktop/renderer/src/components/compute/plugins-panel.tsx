import { useEffect, useState } from "react";
import { ExternalLink, Play, Plus, Puzzle, Trash2 } from "lucide-react";
import type {
  ComputePluginManifest,
  ComputePluginRun,
  ComputeSession,
  RunComputePluginInput,
  SaveCustomPluginInput,
} from "@eta/compute/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { RuntimeSelect, StatusPill } from "./shared";

interface Props {
  zh: boolean;
  accountId: string;
  sessions: readonly ComputeSession[];
  plugins: readonly ComputePluginManifest[];
  pluginRuns: readonly ComputePluginRun[];
  busy: boolean;
  onRunPlugin: (input: RunComputePluginInput) => Promise<void>;
  onSaveCustomPlugin: (input: SaveCustomPluginInput) => Promise<void>;
  onRemoveCustomPlugin: (pluginId: string) => Promise<void>;
  onOpenUrl: (url: string) => void;
}

export function PluginsPanel({
  zh,
  accountId,
  sessions,
  plugins,
  pluginRuns,
  busy,
  onRunPlugin,
  onSaveCustomPlugin,
  onRemoveCustomPlugin,
  onOpenUrl,
}: Props) {
  const [selectedPluginId, setSelectedPluginId] = useState<string>(plugins[0]?.id ?? "deploy-gguf");
  const [sessionName, setSessionName] = useState<string>(sessions[0]?.name ?? "");
  const [paramValues, setParamValues] = useState<Record<string, string>>({});
  const [autoForward, setAutoForward] = useState(true);
  const [localPort, setLocalPort] = useState("");
  const [showCreateCustom, setShowCreateCustom] = useState(false);

  const [customName, setCustomName] = useState("");
  const [customDesc, setCustomDesc] = useState("");
  const [customPort, setCustomPort] = useState("");
  const [customScript, setCustomScript] = useState("import os\nprint('Hello from Colab!')\n");

  const selectedPlugin =
    plugins.find((plugin) => plugin.id === selectedPluginId) ?? plugins[0] ?? null;

  useEffect(() => {
    if (!sessions.some((s) => s.name === sessionName)) {
      setSessionName(sessions[0]?.name ?? "");
    }
  }, [sessions, sessionName]);

  useEffect(() => {
    if (!selectedPlugin) return;
    const defaults: Record<string, string> = {};
    for (const param of selectedPlugin.parameters) {
      defaults[param.key] = param.defaultValue !== undefined ? String(param.defaultValue) : "";
    }
    setParamValues(defaults);
    setLocalPort(selectedPlugin.defaultRemotePort ? String(selectedPlugin.defaultRemotePort) : "");
    setAutoForward(Boolean(selectedPlugin.defaultRemotePort));
  }, [selectedPlugin?.id]);

  const accountRuns = pluginRuns.filter((run) => run.accountId === accountId);

  const handleRun = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!selectedPlugin || !sessionName) return;
    const params: Record<string, string | number | boolean> = {};
    for (const param of selectedPlugin.parameters) {
      const raw = paramValues[param.key] ?? "";
      if (param.type === "number") {
        params[param.key] = Number(raw);
      } else if (param.type === "boolean") {
        params[param.key] = raw === "true";
      } else {
        params[param.key] = raw;
      }
    }
    await onRunPlugin({
      accountId,
      sessionName,
      pluginId: selectedPlugin.id,
      params,
      autoForwardPort: autoForward && Boolean(selectedPlugin.defaultRemotePort),
      ...(localPort.trim() && Number.isInteger(Number(localPort))
        ? { localPort: Number(localPort) }
        : {}),
    });
  };

  const handleCreateCustom = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!customName.trim() || !customScript.trim()) return;
    await onSaveCustomPlugin({
      name: customName.trim(),
      description: customDesc.trim(),
      ...(customPort.trim() && Number.isInteger(Number(customPort))
        ? { defaultRemotePort: Number(customPort) }
        : {}),
      scriptTemplate: customScript,
      parameters: [],
    });
    setCustomName("");
    setCustomDesc("");
    setCustomPort("");
    setShowCreateCustom(false);
  };

  return (
    <div className="flex flex-col gap-5">
      <div className="flex items-center justify-between">
        <div className="flex flex-col">
          <h2 className="text-sm font-medium text-heading">
            {zh ? "算力插件（在远端 Colab 实例执行）" : "Runtime plugins"}
          </h2>
          <p className="text-xs text-subtle">
            {zh
              ? "内置 GGUF 模型部署（llama.cpp + OpenAI API / Web Chat）、JupyterLab 及自定义脚本插件。"
              : "Includes bundled GGUF model deployment (llama.cpp + OpenAI API & Web Chat), JupyterLab, and custom manifests."}
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={() => setShowCreateCustom((value) => !value)}>
          <Plus size={14} />
          <span>
            {showCreateCustom
              ? zh
                ? "取消"
                : "Cancel"
              : zh
                ? "新建自定义插件"
                : "New custom plugin"}
          </span>
        </Button>
      </div>

      {showCreateCustom && (
        <form
          onSubmit={(event) => void handleCreateCustom(event)}
          className="flex flex-col gap-3 rounded-xl border border-border bg-surface p-4"
        >
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <label className="flex flex-col gap-1 text-xs font-medium text-heading">
              <span>{zh ? "插件名称" : "Plugin name"}</span>
              <Input
                value={customName}
                onChange={(event) => setCustomName(event.target.value)}
                placeholder={zh ? "例如：vLLM Server" : "e.g. vLLM Server"}
                required
              />
            </label>
            <label className="flex flex-col gap-1 text-xs font-medium text-heading">
              <span>{zh ? "简介" : "Description"}</span>
              <Input
                value={customDesc}
                onChange={(event) => setCustomDesc(event.target.value)}
                placeholder={zh ? "描述该插件在远端做的事" : "What this runtime script does"}
              />
            </label>
            <label className="flex flex-col gap-1 text-xs font-medium text-heading">
              <span>{zh ? "默认远端端口（可选）" : "Default remote port (optional)"}</span>
              <Input
                type="number"
                min="1"
                max="65535"
                value={customPort}
                onChange={(event) => setCustomPort(event.target.value)}
                placeholder="8000"
              />
            </label>
          </div>
          <label className="flex flex-col gap-1 text-xs font-medium text-heading">
            <span>{zh ? "Python 脚本模板" : "Python script template"}</span>
            <textarea
              value={customScript}
              onChange={(event) => setCustomScript(event.target.value)}
              rows={5}
              className="rounded-lg border border-border bg-surface-subtle p-3 font-mono text-xs text-heading outline-none focus-visible:ring-2 focus-visible:ring-focus-ring-400"
              required
            />
          </label>
          <div className="flex justify-end">
            <Button variant="default" size="sm" type="submit" disabled={busy}>
              <span>{zh ? "保存插件" : "Save plugin"}</span>
            </Button>
          </div>
        </form>
      )}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        {plugins.map((plugin) => {
          const active = selectedPlugin?.id === plugin.id;
          return (
            <div
              key={plugin.id}
              className={
                active
                  ? "flex cursor-pointer flex-col justify-between gap-2 rounded-xl border border-brand bg-surface p-3.5"
                  : "flex cursor-pointer flex-col justify-between gap-2 rounded-xl border border-border bg-surface p-3.5 hover:bg-surface-soft"
              }
              onClick={() => setSelectedPluginId(plugin.id)}
            >
              <div className="flex flex-col gap-1">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <Puzzle size={14} className="text-subtle" aria-hidden="true" />
                    <span className="text-xs font-semibold text-heading">{plugin.name}</span>
                  </div>
                  {!plugin.builtin && (
                    <Button
                      variant="ghost-destructive"
                      size="icon-tiny"
                      title={zh ? "删除自定义插件" : "Delete plugin"}
                      onClick={(event) => {
                        event.stopPropagation();
                        void onRemoveCustomPlugin(plugin.id);
                      }}
                    >
                      <Trash2 size={12} />
                    </Button>
                  )}
                </div>
                <p className="text-[11px] leading-relaxed text-subtle">{plugin.description}</p>
              </div>
              <div className="flex items-center gap-1.5 text-[10px] text-subtle">
                <span className="rounded bg-surface-subtle px-1.5 py-0.5">{plugin.category}</span>
                {plugin.defaultRemotePort && (
                  <span className="rounded bg-surface-subtle px-1.5 py-0.5 font-mono">
                    :{plugin.defaultRemotePort}
                  </span>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {selectedPlugin && (
        <form
          onSubmit={(event) => void handleRun(event)}
          className="flex flex-col gap-3.5 rounded-xl border border-border bg-surface p-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-medium text-heading">{selectedPlugin.name}</h3>
            <label className="flex items-center gap-2 text-xs text-subtle">
              <span>{zh ? "目标实例" : "Runtime"}</span>
              <RuntimeSelect
                zh={zh}
                sessions={sessions}
                value={sessionName}
                onChange={setSessionName}
                compact
              />
            </label>
          </div>

          {selectedPlugin.parameters.length > 0 && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {selectedPlugin.parameters.map((param) => (
                <label
                  key={param.key}
                  className="flex flex-col gap-1 text-xs font-medium text-heading"
                >
                  <span>{param.label}</span>
                  <Input
                    type={param.type === "number" ? "number" : "text"}
                    value={paramValues[param.key] ?? ""}
                    onChange={(event) =>
                      setParamValues((prev) => ({ ...prev, [param.key]: event.target.value }))
                    }
                    placeholder={param.placeholder}
                    required={param.required}
                  />
                  {param.description && (
                    <span className="text-[11px] font-normal text-subtle">{param.description}</span>
                  )}
                </label>
              ))}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            {selectedPlugin.defaultRemotePort ? (
              <div className="flex items-center gap-3 text-xs text-subtle">
                <label className="flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={autoForward}
                    onChange={(event) => setAutoForward(event.target.checked)}
                  />
                  <span>{zh ? "部署后自动转发到本地端口" : "Auto-forward to local port"}</span>
                </label>
                {autoForward && (
                  <div className="w-24">
                    <Input
                      type="number"
                      min="1"
                      max="65535"
                      value={localPort}
                      onChange={(event) => setLocalPort(event.target.value)}
                    />
                  </div>
                )}
              </div>
            ) : (
              <span />
            )}

            <Button variant="default" size="sm" type="submit" disabled={busy || !sessionName}>
              {busy ? <Spinner size="sm" /> : <Play size={13} />}
              <span>{zh ? "在实例中运行" : "Run on runtime"}</span>
            </Button>
          </div>
        </form>
      )}

      {accountRuns.length > 0 && (
        <section className="flex flex-col gap-2.5">
          <h3 className="text-sm font-medium text-heading">
            {zh ? "插件运行记录" : "Recent plugin runs"}
          </h3>
          <div className="flex flex-col gap-2.5">
            {accountRuns.slice(0, 6).map((run) => (
              <div
                key={run.id}
                className="flex flex-col gap-2 rounded-xl border border-border bg-surface p-3.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2">
                    <span className="font-medium text-heading">{run.pluginName}</span>
                    <span className="text-subtle">· {run.sessionName}</span>
                    <StatusPill
                      status={run.status}
                      tone={
                        run.status === "succeeded"
                          ? "success"
                          : run.status === "failed"
                            ? "danger"
                            : "neutral"
                      }
                    />
                  </div>
                  {run.forwardedUrl && (
                    <Button
                      variant="outline"
                      size="compact"
                      onClick={() => onOpenUrl(run.forwardedUrl!)}
                    >
                      <ExternalLink size={12} />
                      <span>{run.forwardedUrl}</span>
                    </Button>
                  )}
                </div>
                {run.error && (
                  <p className="font-mono text-[11px] text-danger-text-600">{run.error}</p>
                )}
                {run.output && (
                  <pre className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words rounded-lg bg-surface-subtle p-2.5 font-mono text-[11px] text-heading">
                    {run.output}
                  </pre>
                )}
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
