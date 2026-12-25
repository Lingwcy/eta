import { describeError, localizedMessage, type Message } from "@/i18n/messages";
import { useTranslation } from "react-i18next";
import { t } from "@/i18n";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type { DesktopLibrary } from "../../../../src/bridge.ts";
import type { DesktopSettings } from "../../../../src/shared/settings.ts";
import type {
  SshBinding,
  SshDiscoverySnapshot,
  SshProbeResult,
  SshSourceKind,
  SshTarget,
} from "@eta/core/shared/ssh";
import { bindingFromSshTarget, parseSshTargetInput } from "@eta/ssh/parse";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SearchInput } from "@/components/ui/search-input";
import {
  ScrollAreaContent,
  ScrollAreaRoot,
  ScrollAreaScrollbar,
  ScrollAreaViewport,
} from "@/components/ui/scroll-area";
import { ToastNotice } from "@/components/ui/toast";
import { SettingsRow, SettingsSection } from "./settings-section";

const BATCH_PROBE_CONCURRENCY = 4;

type ProbeEntry =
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

function formatHostEndpoint(item: { host?: string; target: string; user?: string; port?: number }) {
  const host = item.host ?? item.target;
  const userHost = item.user && !host.includes("@") ? `${item.user}@${host}` : host;
  return item.port && item.port !== 22 ? `${userHost}:${item.port}` : userHost;
}

function savedHostKey(binding: SshBinding) {
  return `${binding.target}:${binding.port ?? 22}`;
}

export function SshSettings({
  library,
  active,
  busy,
  onChange,
}: {
  library: DesktopLibrary;
  active: boolean;
  busy: boolean;
  onChange: (patch: Partial<DesktopSettings>) => Promise<void>;
}) {
  useTranslation();
  const settings = library.settings;
  const multiplex = settings.sshMultiplex !== false;
  const includeKnownHosts = settings.sshIncludeKnownHosts !== false;
  const extraConfigPaths = settings.sshExtraConfigPaths ?? [];
  const savedHosts = settings.sshSavedHosts ?? [];

  const [snapshot, setSnapshot] = useState<SshDiscoverySnapshot | null>(null);
  const [scanning, setScanning] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<Message>();
  const [notice, setNotice] = useState<Message>();

  const [hostInput, setHostInput] = useState("");
  const [cwdInput, setCwdInput] = useState("");
  const [hostError, setHostError] = useState<string>();
  const hostInputRef = useRef<HTMLInputElement>(null);

  const [configPathInput, setConfigPathInput] = useState("");
  const [configPathError, setConfigPathError] = useState<string>();
  const configPathInputRef = useRef<HTMLInputElement>(null);

  const [probes, setProbes] = useState<Record<string, ProbeEntry>>({});
  const [discoveredQuery, setDiscoveredQuery] = useState("");
  const [batchProgress, setBatchProgress] = useState<{
    running: boolean;
    done: number;
    total: number;
    ok: number;
    failed: number;
  } | null>(null);
  const discoveredViewportRef = useRef<HTMLDivElement>(null);
  const scanGenRef = useRef(0);
  const probeGenRef = useRef<Record<string, number>>({});
  const batchRunRef = useRef(0);

  const hostErrorId = useId();
  const configErrorId = useId();

  const scan = useCallback(async (refresh: boolean) => {
    if (typeof window.eta?.sshSnapshot !== "function") return;
    const gen = ++scanGenRef.current;
    setScanning(true);
    setError(undefined);
    try {
      const next = await window.eta.sshSnapshot(refresh);
      if (scanGenRef.current === gen) setSnapshot(next);
    } catch (cause) {
      if (scanGenRef.current === gen) {
        setError(describeError(cause, localizedMessage("settings:sshSettings.scanFailed")));
      }
    } finally {
      if (scanGenRef.current === gen) setScanning(false);
    }
  }, []);

  useEffect(() => {
    if (!active) return;
    void scan(false);
  }, [active, scan, includeKnownHosts, extraConfigPaths, savedHosts]);

  const applyPatch = async (patch: Partial<DesktopSettings>, successMessage?: Message) => {
    setSaving(true);
    setError(undefined);
    setNotice(undefined);
    try {
      await onChange(patch);
      if (successMessage) setNotice(successMessage);
    } catch (cause) {
      setError(describeError(cause, localizedMessage("settings:sshSettings.saveFailed")));
    } finally {
      setSaving(false);
    }
  };

  const runProbe = async (key: string, binding: SshBinding): Promise<boolean> => {
    if (typeof window.eta?.sshProbe !== "function") return false;
    const gen = (probeGenRef.current[key] ?? 0) + 1;
    probeGenRef.current[key] = gen;
    setProbes((current) => ({ ...current, [key]: { status: "testing" } }));
    try {
      const result = await window.eta.sshProbe(binding);
      if (probeGenRef.current[key] !== gen) return false;
      setProbes((current) => ({
        ...current,
        [key]: result.ok
          ? { status: "ok", result }
          : { status: "error", message: result.error ?? result.target },
      }));
      return result.ok;
    } catch (cause) {
      if (probeGenRef.current[key] !== gen) return false;
      setProbes((current) => ({
        ...current,
        [key]: { status: "error", message: cause instanceof Error ? cause.message : String(cause) },
      }));
      return false;
    }
  };

  useEffect(() => {
    if (!active) {
      batchRunRef.current += 1;
      setBatchProgress((current) => (current?.running ? { ...current, running: false } : current));
    }
  }, [active]);

  useEffect(() => {
    return () => {
      batchRunRef.current += 1;
    };
  }, []);

  useEffect(() => {
    if (discoveredViewportRef.current) discoveredViewportRef.current.scrollTop = 0;
  }, [discoveredQuery]);

  const handleAddHost = (event: React.FormEvent) => {
    event.preventDefault();
    const parsed = parseSshTargetInput(hostInput);
    if (!parsed) {
      setHostError(t("chat:sshPicker.invalidHost"));
      hostInputRef.current?.focus();
      return;
    }
    const trimmedCwd = cwdInput.trim();
    if (/[\0\r\n]/.test(trimmedCwd)) {
      setHostError(t("settings:sshSettings.invalidRemoteFolder"));
      hostInputRef.current?.focus();
      return;
    }
    const binding: SshBinding = trimmedCwd ? { ...parsed, remoteCwd: trimmedCwd } : parsed;
    const key = savedHostKey(binding);
    const nextHosts = [...savedHosts.filter((item) => savedHostKey(item) !== key), binding];
    setHostError(undefined);
    setHostInput("");
    setCwdInput("");
    void applyPatch(
      { sshSavedHosts: nextHosts },
      localizedMessage("settings:sshSettings.hostSaved"),
    );
  };

  const handleAddConfigPath = (event: React.FormEvent) => {
    event.preventDefault();
    const trimmed = configPathInput.trim();
    if (!trimmed || /[\0\r\n]/.test(trimmed)) {
      setConfigPathError(t("settings:sshSettings.enterConfigPath"));
      configPathInputRef.current?.focus();
      return;
    }
    if (extraConfigPaths.includes(trimmed)) {
      setConfigPathInput("");
      setConfigPathError(undefined);
      return;
    }
    setConfigPathError(undefined);
    setConfigPathInput("");
    void applyPatch(
      { sshExtraConfigPaths: [...extraConfigPaths, trimmed] },
      localizedMessage("settings:sshSettings.configPathAdded"),
    );
  };

  const discoveredTargets = useMemo<readonly SshTarget[]>(
    () => (snapshot?.targets ?? []).filter((target) => !target.id.startsWith("saved:")),
    [snapshot],
  );

  const filteredDiscoveredTargets = useMemo(() => {
    const q = discoveredQuery.trim().toLocaleLowerCase();
    if (!q) return discoveredTargets;
    return discoveredTargets.filter((target) => {
      const sourcesText = target.sources.map((source) => t(SOURCE_KEY_MAP[source])).join(" ");
      return `${target.label} ${target.target} ${target.host} ${target.user ?? ""} ${target.port ?? ""} ${sourcesText} ${target.remotePaths.join(" ")}`
        .toLocaleLowerCase()
        .includes(q);
    });
  }, [discoveredTargets, discoveredQuery]);

  const stopBatchProbe = () => {
    batchRunRef.current += 1;
    setBatchProgress((current) => (current ? { ...current, running: false } : null));
    setProbes((current) => {
      let changed = false;
      const next: Record<string, ProbeEntry> = {};
      for (const [key, entry] of Object.entries(current)) {
        if (entry.status === "testing") {
          changed = true;
          continue;
        }
        next[key] = entry;
      }
      return changed ? next : current;
    });
  };

  const runBatchProbe = async () => {
    const queue = [...filteredDiscoveredTargets];
    if (!queue.length) return;
    const runId = ++batchRunRef.current;
    let done = 0;
    let okCount = 0;
    let failedCount = 0;
    const total = queue.length;
    setBatchProgress({ running: true, done: 0, total, ok: 0, failed: 0 });

    let cursor = 0;
    const worker = async () => {
      while (cursor < queue.length && batchRunRef.current === runId) {
        const target = queue[cursor++]!;
        const ok = await runProbe(target.id, bindingFromSshTarget(target));
        if (batchRunRef.current !== runId) return;
        done += 1;
        if (ok) okCount += 1;
        else failedCount += 1;
        setBatchProgress({
          running: done < total,
          done,
          total,
          ok: okCount,
          failed: failedCount,
        });
      }
    };

    const workers = Array.from({ length: Math.min(BATCH_PROBE_CONCURRENCY, queue.length) }, () =>
      worker(),
    );
    await Promise.all(workers);
    if (batchRunRef.current === runId) {
      setBatchProgress({ running: false, done, total, ok: okCount, failed: failedCount });
    }
  };

  const statusDescription = snapshot
    ? !snapshot.sshAvailable
      ? t("settings:sshSettings.openSshNotFound")
      : t("settings:sshSettings.environmentSummary", {
          agent: snapshot.agentAvailable
            ? t("settings:sshSettings.agentActive", { count: snapshot.agentKeys.length })
            : t("settings:sshSettings.agentUnavailable"),
          keys: snapshot.keys.length,
          hosts: discoveredTargets.length,
        })
    : scanning
      ? t("chat:sshPicker.scanningHosts")
      : t("settings:sshSettings.scanLocalHint");

  const renderProbeStatus = (entry: ProbeEntry | undefined) => {
    if (!entry) return null;
    if (entry.status === "testing") {
      return (
        <span role="status" aria-live="polite" className="block text-subtle">
          {t("chat:sshPicker.testingConnection")}
        </span>
      );
    }
    if (entry.status === "ok") {
      return (
        <span
          role="status"
          aria-live="polite"
          className="block text-emerald-600 dark:text-emerald-400"
        >
          {t("chat:sshPicker.connectedIn", { ms: entry.result.latencyMs })}
          {entry.result.hostname ? ` · ${entry.result.hostname}` : ""}
          {entry.result.platform ? ` (${entry.result.platform})` : ""}
        </span>
      );
    }
    return (
      <span role="status" aria-live="polite" className="block text-danger">
        {entry.message}
      </span>
    );
  };

  return (
    <>
      <ToastNotice message={error} />
      <ToastNotice message={notice} type="success" />

      <SettingsSection title={t("settings:sshSettings.environmentSection")}>
        <SettingsRow
          title={t("settings:sshSettings.openSshClient")}
          description={statusDescription}
        >
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={scanning}
            onClick={() => void scan(true)}
          >
            {scanning ? t("settings:sshSettings.scanning") : t("settings:sshSettings.rescan")}
          </Button>
        </SettingsRow>
        <SettingsRow
          title={t("settings:sshSettings.connectionMultiplexing")}
          description={t("settings:sshSettings.connectionMultiplexingDescription")}
        >
          <Button
            type="button"
            size="sm"
            variant={multiplex ? "secondary" : "outline"}
            disabled={busy || saving}
            aria-pressed={multiplex}
            onClick={() => void applyPatch({ sshMultiplex: !multiplex })}
          >
            {multiplex ? t("settings:skillSettings.enabled") : t("settings:skillSettings.disabled")}
          </Button>
        </SettingsRow>
        <SettingsRow
          title={t("settings:sshSettings.includeKnownHosts")}
          description={t("settings:sshSettings.includeKnownHostsDescription")}
        >
          <Button
            type="button"
            size="sm"
            variant={includeKnownHosts ? "secondary" : "outline"}
            disabled={busy || saving}
            aria-pressed={includeKnownHosts}
            onClick={() => void applyPatch({ sshIncludeKnownHosts: !includeKnownHosts })}
          >
            {includeKnownHosts
              ? t("settings:skillSettings.enabled")
              : t("settings:skillSettings.disabled")}
          </Button>
        </SettingsRow>
      </SettingsSection>

      <SettingsSection title={t("settings:sshSettings.savedHostsSection")}>
        <form onSubmit={handleAddHost} aria-label={t("settings:sshSettings.savedHostsSection")}>
          <SettingsRow
            title={t("settings:sshSettings.hostAddress")}
            description={
              hostError ? (
                <span id={hostErrorId} role="status" aria-live="polite" className="text-danger">
                  {hostError}
                </span>
              ) : (
                t("settings:sshSettings.hostAddressDescription")
              )
            }
          >
            <div className="w-64">
              <Input
                ref={hostInputRef}
                name="sshHost"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                aria-label={t("settings:sshSettings.hostAddress")}
                aria-invalid={hostError ? true : undefined}
                aria-describedby={hostError ? hostErrorId : undefined}
                placeholder={t("chat:sshPicker.customHostPlaceholder")}
                value={hostInput}
                onValueChange={(value) => {
                  setHostInput(value);
                  if (hostError) setHostError(undefined);
                }}
                disabled={busy || saving}
              />
            </div>
          </SettingsRow>
          <SettingsRow
            title={t("settings:sshSettings.defaultRemoteFolder")}
            description={t("settings:sshSettings.defaultRemoteFolderDescription")}
          >
            <div className="w-64">
              <Input
                name="sshRemoteCwd"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                aria-label={t("settings:sshSettings.defaultRemoteFolder")}
                placeholder={t("chat:sshPicker.remoteFolderPlaceholder")}
                value={cwdInput}
                onValueChange={setCwdInput}
                disabled={busy || saving}
              />
            </div>
          </SettingsRow>
          <SettingsRow
            title={t("settings:sshSettings.addSavedHost")}
            description={t("settings:sshSettings.addSavedHostDescription")}
          >
            <Button size="sm" type="submit" disabled={busy || saving}>
              {saving ? t("settings:botSettings.processing") : t("settings:sshSettings.addHost")}
            </Button>
          </SettingsRow>
        </form>
        {savedHosts.map((host) => {
          const key = `saved:${savedHostKey(host)}`;
          const probe = probes[key];
          return (
            <SettingsRow
              key={key}
              title={host.label ?? host.target}
              description={
                <>
                  {formatHostEndpoint(host)}
                  {host.remoteCwd ? ` · ${host.remoteCwd}` : ""}
                  {renderProbeStatus(probe)}
                </>
              }
            >
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={probe?.status === "testing"}
                  onClick={() => void runProbe(key, host)}
                >
                  {probe?.status === "testing"
                    ? t("chat:sshPicker.testingConnection")
                    : t("settings:sshSettings.test")}
                </Button>
                <Button
                  type="button"
                  variant="ghost-destructive"
                  size="sm"
                  disabled={busy || saving}
                  onClick={() =>
                    void applyPatch({
                      sshSavedHosts: savedHosts.filter(
                        (item) => savedHostKey(item) !== savedHostKey(host),
                      ),
                    })
                  }
                >
                  {t("settings:botSettings.remove")}
                </Button>
              </div>
            </SettingsRow>
          );
        })}
      </SettingsSection>

      <SettingsSection title={t("settings:sshSettings.extraConfigSection")}>
        {extraConfigPaths.map((configPath) => (
          <SettingsRow
            key={configPath}
            title={configPath}
            description={t("settings:sshSettings.extraConfigFile")}
          >
            <Button
              type="button"
              variant="ghost-destructive"
              size="sm"
              disabled={busy || saving}
              onClick={() =>
                void applyPatch({
                  sshExtraConfigPaths: extraConfigPaths.filter((item) => item !== configPath),
                })
              }
            >
              {t("settings:botSettings.remove")}
            </Button>
          </SettingsRow>
        ))}
        <form
          onSubmit={handleAddConfigPath}
          aria-label={t("settings:sshSettings.extraConfigSection")}
        >
          <SettingsRow
            title={t("settings:sshSettings.addExtraConfigFile")}
            description={
              configPathError ? (
                <span id={configErrorId} role="status" aria-live="polite" className="text-danger">
                  {configPathError}
                </span>
              ) : (
                t("settings:sshSettings.addExtraConfigFileDescription")
              )
            }
          >
            <div className="flex items-center gap-2">
              <div className="w-60">
                <Input
                  ref={configPathInputRef}
                  name="sshConfigPath"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  aria-label={t("settings:sshSettings.addExtraConfigFile")}
                  aria-invalid={configPathError ? true : undefined}
                  aria-describedby={configPathError ? configErrorId : undefined}
                  placeholder="~/.ssh/work_config"
                  value={configPathInput}
                  onValueChange={(value) => {
                    setConfigPathInput(value);
                    if (configPathError) setConfigPathError(undefined);
                  }}
                  disabled={busy || saving}
                />
              </div>
              <Button type="submit" variant="outline" size="sm" disabled={busy || saving}>
                {t("settings:sshSettings.addFile")}
              </Button>
            </div>
          </SettingsRow>
        </form>
      </SettingsSection>

      <SettingsSection title={t("settings:sshSettings.discoveredHostsSection")}>
        {discoveredTargets.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 py-2.5">
            <div role="search" className="min-w-44 flex-1">
              <SearchInput
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                aria-label={t("settings:sshSettings.searchDiscoveredHosts")}
                placeholder={t("settings:sshSettings.searchDiscoveredHosts")}
                value={discoveredQuery}
                onValueChange={setDiscoveredQuery}
              />
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {batchProgress ? (
                <span role="status" aria-live="polite" className="text-xs tabular-nums text-subtle">
                  {batchProgress.running
                    ? t("settings:sshSettings.batchTestingProgress", {
                        done: batchProgress.done,
                        total: batchProgress.total,
                      })
                    : t("settings:sshSettings.batchTestSummary", {
                        ok: batchProgress.ok,
                        failed: batchProgress.failed,
                      })}
                </span>
              ) : (
                <span className="text-xs tabular-nums text-subtle">
                  {t("settings:sshSettings.discoveredCount", {
                    shown: filteredDiscoveredTargets.length,
                    total: discoveredTargets.length,
                  })}
                </span>
              )}
              {batchProgress?.running ? (
                <Button type="button" variant="ghost" size="sm" onClick={stopBatchProbe}>
                  {t("settings:sshSettings.stopTesting")}
                </Button>
              ) : (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={scanning || filteredDiscoveredTargets.length === 0}
                  onClick={() => void runBatchProbe()}
                >
                  {t("settings:sshSettings.testAll")}
                </Button>
              )}
            </div>
          </div>
        )}
        {discoveredTargets.length > 0 ? (
          <div className="-mx-4">
            <ScrollAreaRoot>
              <ScrollAreaViewport
                ref={discoveredViewportRef}
                overscroll="auto"
                className="h-auto max-h-[min(380px,48vh)]"
              >
                <ScrollAreaContent className="px-4 [&>*+*]:border-t [&>*+*]:border-border-soft">
                  {filteredDiscoveredTargets.map((target) => {
                    const probe = probes[target.id];
                    const sourceNames = target.sources
                      .map((source) => t(SOURCE_KEY_MAP[source]))
                      .join(" · ");
                    return (
                      <SettingsRow
                        key={target.id}
                        title={target.label}
                        description={
                          <>
                            {formatHostEndpoint(target)}
                            {sourceNames ? ` · ${sourceNames}` : ""}
                            {target.remotePaths[0] ? (
                              <>
                                <br />
                                {target.remotePaths[0]}
                              </>
                            ) : null}
                            {renderProbeStatus(probe)}
                          </>
                        }
                      >
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={probe?.status === "testing"}
                          onClick={() => void runProbe(target.id, bindingFromSshTarget(target))}
                        >
                          {probe?.status === "testing"
                            ? t("chat:sshPicker.testingConnection")
                            : t("settings:sshSettings.test")}
                        </Button>
                      </SettingsRow>
                    );
                  })}
                  {!filteredDiscoveredTargets.length && (
                    <p className="py-8 text-center text-xs text-subtle">
                      {t("settings:sshSettings.noMatchingDiscoveredHosts")}
                    </p>
                  )}
                </ScrollAreaContent>
              </ScrollAreaViewport>
              <ScrollAreaScrollbar />
            </ScrollAreaRoot>
          </div>
        ) : (
          <SettingsRow
            title={scanning ? t("chat:sshPicker.scanningHosts") : t("chat:sshPicker.noHostsFound")}
            description={t("settings:sshSettings.discoveredHostsEmptyDescription")}
          >
            {null}
          </SettingsRow>
        )}
      </SettingsSection>

      <SettingsSection title={t("settings:sshSettings.localKeysSection")}>
        {(snapshot?.keys.length ?? 0) + (snapshot?.agentKeys.length ?? 0) > 0 ? (
          <div className="-mx-4">
            <ScrollAreaRoot>
              <ScrollAreaViewport overscroll="auto" className="h-auto max-h-[min(280px,36vh)]">
                <ScrollAreaContent className="px-4 [&>*+*]:border-t [&>*+*]:border-border-soft">
                  {snapshot?.keys.map((keyFile) => (
                    <SettingsRow
                      key={keyFile.path}
                      title={keyFile.name}
                      description={
                        <>
                          {keyFile.type ? `${keyFile.type.toUpperCase()} · ` : ""}
                          {keyFile.encrypted
                            ? t("settings:sshSettings.keyPassphraseProtected")
                            : t("settings:sshSettings.keyUnencrypted")}
                          <br />
                          {keyFile.path}
                        </>
                      }
                    >
                      {null}
                    </SettingsRow>
                  ))}
                  {snapshot?.agentKeys.map((agentKey, index) => (
                    <SettingsRow
                      key={`${agentKey.fingerprint}-${index}`}
                      title={agentKey.comment ?? agentKey.type}
                      description={`ssh-agent · ${agentKey.type} · ${agentKey.fingerprint}`}
                    >
                      {null}
                    </SettingsRow>
                  ))}
                </ScrollAreaContent>
              </ScrollAreaViewport>
              <ScrollAreaScrollbar />
            </ScrollAreaRoot>
          </div>
        ) : (
          <SettingsRow
            title={t("settings:sshSettings.noKeysFound")}
            description={t("settings:sshSettings.noKeysFoundDescription")}
          >
            {null}
          </SettingsRow>
        )}
      </SettingsSection>
    </>
  );
}
