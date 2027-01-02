import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, ChevronRight, Copy, ExternalLink, Plus, Trash2 } from "lucide-react";
import type {
  ComputePluginManifest,
  ComputePluginRun,
  ComputeSession,
  RunComputePluginInput,
  SaveCustomPluginInput,
} from "@eta/compute/types";
import { t } from "@/i18n";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogContent, DialogFooter, DialogHeader } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  ScrollAreaContent,
  ScrollAreaRoot,
  ScrollAreaScrollbar,
  ScrollAreaViewport,
} from "@/components/ui/scroll-area";
import { Select } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { CodeEditor, pickRuntime, RuntimeSelect, StatusDot } from "./shared";

function CopyOutputButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | undefined>(undefined);

  useEffect(
    () => () => {
      if (timerRef.current !== undefined) window.clearTimeout(timerRef.current);
    },
    [],
  );

  return (
    <span
      className={cn(
        "absolute top-1.5 right-1.5 z-10 transition-opacity duration-(--eta-duration-fast) motion-reduce:transition-none",
        copied
          ? "opacity-100"
          : "opacity-0 group-hover/output:opacity-100 group-focus-within/output:opacity-100 [@media(hover:none)]:opacity-100",
      )}
    >
      <Button
        variant="ghost-muted"
        size="icon-tiny"
        aria-label={t(copied ? "chat:codeBlock.copied" : "chat:codeBlock.copy")}
        title={t(copied ? "chat:codeBlock.copied" : "chat:codeBlock.copy")}
        onClick={() => {
          void navigator.clipboard
            ?.writeText(text)
            .then(() => {
              if (timerRef.current !== undefined) window.clearTimeout(timerRef.current);
              setCopied(true);
              timerRef.current = window.setTimeout(() => {
                setCopied(false);
                timerRef.current = undefined;
              }, 1500);
            })
            .catch(() => setCopied(false));
        }}
      >
        {copied ? (
          <Check size={12} strokeWidth={2} className="text-success-text-600" aria-hidden="true" />
        ) : (
          <Copy size={12} strokeWidth={1.85} aria-hidden="true" />
        )}
      </Button>
    </span>
  );
}

interface Props {
  accountId: string;
  sessions: readonly ComputeSession[];
  plugins: readonly ComputePluginManifest[];
  pluginRuns: readonly ComputePluginRun[];
  busy: boolean;
  onRunPlugin: (input: RunComputePluginInput) => Promise<unknown>;
  onSaveCustomPlugin: (input: SaveCustomPluginInput) => Promise<boolean>;
  onRemoveCustomPlugin: (pluginId: string) => Promise<unknown>;
  onOpenUrl: (url: string) => void;
}

export function PluginsPanel({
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
  useTranslation();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [expandedRun, setExpandedRun] = useState<string | null>(null);
  const runs = pluginRuns.filter((run) => run.accountId === accountId).slice(0, 6);

  return (
    <div className="flex flex-col gap-5">
      <Card>
        {plugins.map((plugin) => {
          const selected = plugin.id === selectedId;
          return (
            <div key={plugin.id} className="py-1.5">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  aria-expanded={selected}
                  onClick={() => setSelectedId(selected ? null : plugin.id)}
                  className="-mx-2 flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-lg px-2 py-1 text-left outline-none transition-colors duration-(--eta-duration-fast) hover:bg-contrast/[0.04] focus-visible:ring-2 focus-visible:ring-focus-ring-400"
                >
                  <ChevronRight
                    size={13}
                    aria-hidden="true"
                    className={cn(
                      "shrink-0 text-subtle transition-transform duration-(--eta-duration-fast) motion-reduce:transition-none",
                      selected && "rotate-90",
                    )}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] font-medium text-heading">
                      {plugin.name}
                    </span>
                    <span className="mt-0.5 block truncate text-xs text-subtle">
                      {plugin.description}
                    </span>
                  </span>
                </button>
                {!plugin.builtin && (
                  <Button
                    variant="ghost-muted"
                    size="icon-xs"
                    aria-label={t("compute:plugins.delete")}
                    title={t("compute:plugins.delete")}
                    disabled={busy}
                    onClick={() => void onRemoveCustomPlugin(plugin.id)}
                  >
                    <Trash2 size={14} />
                  </Button>
                )}
              </div>
              {selected && (
                <PluginRunForm
                  key={plugin.id}
                  accountId={accountId}
                  plugin={plugin}
                  sessions={sessions}
                  busy={busy}
                  onRun={onRunPlugin}
                />
              )}
            </div>
          );
        })}
        <div className="py-1.5">
          <div className="-mx-2">
            <Button variant="ghost-muted" size="row-sm" onClick={() => setCreating(true)}>
              <Plus size={14} />
              {t("compute:plugins.new")}
            </Button>
          </div>
        </div>
      </Card>

      {runs.length > 0 && (
        <section>
          <h3 className="mb-1.5 px-1 text-[11px] font-medium text-muted">
            {t("compute:plugins.recentRuns")}
          </h3>
          <Card>
            {runs.map((run) => {
              const expanded = expandedRun === run.id;
              const expandable = Boolean(run.output || run.error);
              const outputText = [run.error, run.output].filter(Boolean).join("\n\n");
              return (
                <div key={run.id} className="py-1.5">
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      aria-expanded={expandable ? expanded : undefined}
                      disabled={!expandable}
                      onClick={() => setExpandedRun(expanded ? null : run.id)}
                      className="-mx-2 flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-lg px-2 py-1 text-left outline-none transition-colors duration-(--eta-duration-fast) hover:bg-contrast/[0.04] focus-visible:ring-2 focus-visible:ring-focus-ring-400 disabled:cursor-default disabled:hover:bg-transparent"
                    >
                      {expandable ? (
                        <ChevronRight
                          size={13}
                          aria-hidden="true"
                          className={cn(
                            "shrink-0 text-subtle transition-transform duration-(--eta-duration-fast) motion-reduce:transition-none",
                            expanded && "rotate-90",
                          )}
                        />
                      ) : (
                        <span aria-hidden="true" className="w-[13px] shrink-0" />
                      )}
                      <StatusDot
                        tone={
                          run.status === "succeeded"
                            ? "success"
                            : run.status === "failed"
                              ? "danger"
                              : "neutral"
                        }
                        label={run.status}
                      />
                      <span className="min-w-0 flex-1 truncate text-[13px] text-heading">
                        <span className="font-medium">{run.pluginName}</span>
                        <span className="text-subtle"> · {run.sessionName}</span>
                      </span>
                    </button>
                    {run.forwardedUrl && (
                      <Button
                        variant="ghost-muted"
                        size="icon-xs"
                        aria-label={run.forwardedUrl}
                        title={run.forwardedUrl}
                        onClick={() => onOpenUrl(run.forwardedUrl!)}
                      >
                        <ExternalLink size={14} aria-hidden="true" />
                      </Button>
                    )}
                  </div>
                  {run.error && !expanded && (
                    <p className="mt-0.5 truncate pl-[29px] text-xs text-danger-text-600">
                      {run.error}
                    </p>
                  )}
                  {expanded && (
                    <div className="group/output relative mt-1.5 mb-1 overflow-hidden rounded-xl bg-contrast/[0.035]">
                      <CopyOutputButton text={outputText} />
                      <ScrollAreaRoot>
                        <ScrollAreaViewport className="h-auto max-h-60">
                          <ScrollAreaContent gutter="overlay">
                            <pre className="whitespace-pre-wrap break-words py-2.5 pr-9 pl-3 font-mono text-[11px]/4.5 text-heading">
                              {outputText}
                            </pre>
                          </ScrollAreaContent>
                        </ScrollAreaViewport>
                        <ScrollAreaScrollbar />
                      </ScrollAreaRoot>
                    </div>
                  )}
                </div>
              );
            })}
          </Card>
        </section>
      )}

      <CustomPluginDialog
        open={creating}
        busy={busy}
        onOpenChange={setCreating}
        onSave={onSaveCustomPlugin}
      />
    </div>
  );
}

function PluginRunForm({
  accountId,
  plugin,
  sessions,
  busy,
  onRun,
}: {
  accountId: string;
  plugin: ComputePluginManifest;
  sessions: readonly ComputeSession[];
  busy: boolean;
  onRun: Props["onRunPlugin"];
}) {
  const [sessionName, setSessionName] = useState(() => pickRuntime(sessions, ""));
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      plugin.parameters.map((param) => [param.key, String(param.defaultValue ?? "")]),
    ),
  );
  const [autoForward, setAutoForward] = useState(Boolean(plugin.defaultRemotePort));
  const [localPort, setLocalPort] = useState(String(plugin.defaultRemotePort ?? ""));

  useEffect(() => {
    setSessionName((current) => pickRuntime(sessions, current));
  }, [sessions]);

  const setValue = (key: string, value: string) =>
    setValues((current) => ({ ...current, [key]: value }));

  const run = () => {
    if (!sessionName) return;
    const params: Record<string, string | number | boolean> = {};
    for (const param of plugin.parameters) {
      const raw = values[param.key] ?? "";
      params[param.key] =
        param.type === "number" ? Number(raw) : param.type === "boolean" ? raw === "true" : raw;
    }
    const port = Number(localPort);
    void onRun({
      accountId,
      sessionName,
      pluginId: plugin.id,
      params,
      autoForwardPort: autoForward && Boolean(plugin.defaultRemotePort),
      ...(localPort.trim() && Number.isInteger(port) ? { localPort: port } : {}),
    });
  };

  return (
    <form
      className="mt-2 mb-1.5 flex flex-col gap-2.5 rounded-xl bg-contrast/[0.03] p-3"
      onSubmit={(event) => {
        event.preventDefault();
        run();
      }}
    >
      {plugin.parameters.map((param) => (
        <label key={param.key} className="flex items-center gap-3" title={param.description}>
          <span className="w-28 shrink-0 truncate text-xs text-subtle">{param.label}</span>
          {param.type === "boolean" ? (
            <Switch
              checked={values[param.key] === "true"}
              onCheckedChange={(checked) => setValue(param.key, String(checked))}
            />
          ) : param.type === "select" && param.options?.length ? (
            <Select
              value={values[param.key] || param.options[0]!}
              options={param.options.map((option) => ({ value: option, label: option }))}
              size="compact"
              variant="menu"
              popupSizing="content"
              label={param.label}
              onValueChange={(value) => setValue(param.key, value)}
            />
          ) : (
            <Input
              variant="compact"
              type={param.type === "number" ? "number" : "text"}
              value={values[param.key] ?? ""}
              placeholder={param.placeholder}
              required={param.required}
              onChange={(event) => setValue(param.key, event.target.value)}
            />
          )}
        </label>
      ))}
      <div className="flex flex-wrap items-center gap-2 pt-0.5">
        <RuntimeSelect sessions={sessions} value={sessionName} onChange={setSessionName} />
        {plugin.defaultRemotePort !== undefined && (
          <label className="flex items-center gap-2 text-xs text-subtle">
            <Switch checked={autoForward} onCheckedChange={setAutoForward} />
            {t("compute:plugins.autoForward")}
            {autoForward && (
              <span className="w-20">
                <Input
                  variant="compact"
                  type="number"
                  min="1"
                  max="65535"
                  aria-label={t("compute:tunnels.localPort")}
                  value={localPort}
                  onChange={(event) => setLocalPort(event.target.value)}
                />
              </span>
            )}
          </label>
        )}
        <span className="flex-1" />
        <Button size="compact" type="submit" disabled={busy || !sessionName}>
          {busy && <Spinner size="xs" />}
          {t("compute:action.run")}
        </Button>
      </div>
    </form>
  );
}

function CustomPluginDialog({
  open,
  busy,
  onOpenChange,
  onSave,
}: {
  open: boolean;
  busy: boolean;
  onOpenChange: (open: boolean) => void;
  onSave: Props["onSaveCustomPlugin"];
}) {
  useTranslation();
  const nameInput = useRef<HTMLInputElement>(null);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [port, setPort] = useState("");
  const [script, setScript] = useState("print('Hello from Colab!')\n");

  const save = async () => {
    if (!name.trim() || !script.trim()) return;
    const portNumber = Number(port);
    const saved = await onSave({
      name: name.trim(),
      description: description.trim(),
      ...(port.trim() && Number.isInteger(portNumber) ? { defaultRemotePort: portNumber } : {}),
      scriptTemplate: script,
      parameters: [],
    });
    if (!saved) return;
    setName("");
    setDescription("");
    setPort("");
    onOpenChange(false);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!busy) onOpenChange(next);
      }}
    >
      <DialogContent variant="compact-form" initialFocus={nameInput}>
        <form
          className="flex min-h-0 flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <DialogHeader
            title={t("compute:plugins.new")}
            closeLabel={t("compute:action.cancel")}
            disabled={busy}
          />
          <div className="flex gap-2">
            <Input
              ref={nameInput}
              variant="compact"
              aria-label={t("compute:plugins.name")}
              placeholder={t("compute:plugins.name")}
              value={name}
              onChange={(event) => setName(event.target.value)}
              required
            />
            <span className="w-28 shrink-0">
              <Input
                variant="compact"
                type="number"
                min="1"
                max="65535"
                aria-label={t("compute:plugins.port")}
                placeholder={t("compute:plugins.port")}
                value={port}
                onChange={(event) => setPort(event.target.value)}
              />
            </span>
          </div>
          <Input
            variant="compact"
            aria-label={t("compute:plugins.description")}
            placeholder={t("compute:plugins.description")}
            value={description}
            onChange={(event) => setDescription(event.target.value)}
          />
          <CodeEditor
            rows={6}
            aria-label={t("compute:plugins.script")}
            placeholder={t("compute:plugins.script")}
            value={script}
            onChange={(event) => setScript(event.target.value)}
            required
          />
          <DialogFooter>
            <Button
              variant="ghost-muted"
              size="compact"
              disabled={busy}
              onClick={() => onOpenChange(false)}
            >
              {t("compute:action.cancel")}
            </Button>
            <Button size="compact" type="submit" disabled={busy || !name.trim() || !script.trim()}>
              {busy && <Spinner size="xs" />}
              {t("compute:action.save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
