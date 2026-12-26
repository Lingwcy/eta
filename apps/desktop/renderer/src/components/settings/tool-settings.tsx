import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { FileDown, FilePenLine, FilePlus2, FileSearch, Globe, Terminal } from "lucide-react";
import type { BuiltinToolName } from "@eta/core/tools";
import { builtinToolNames } from "@eta/core/tools";
import {
  isWebSearchKeyedProviderId,
  type WebSearchKeyedProviderId,
  type WebSearchProviderId,
  type WebSearchProviderStatus,
  type WebSearchSelection,
  type WebSearchSettings,
  type WebSearchStatusSnapshot,
  type WebSearchTestResult,
} from "@eta/core/shared/web-search";
import { t } from "@/i18n";
import { describeError, localizedMessage, type Message } from "@/i18n/messages";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { ToastNotice } from "@/components/ui/toast";
import { SettingsRow, SettingsSection } from "./settings-section";

const icons = {
  read: FileSearch,
  write: FilePlus2,
  edit: FilePenLine,
  bash: Terminal,
  web_search: Globe,
  web_fetch: FileDown,
};

function authStatusLabel(provider: WebSearchProviderStatus): string {
  if (provider.category === "native") {
    if (provider.authSource === "credential") {
      return t("settings:webSearchSettings.statusReusedAccount");
    }
    if (provider.authSource === "env") {
      return t("settings:webSearchSettings.statusEnv");
    }
    return t("settings:webSearchSettings.statusNotSignedIn");
  }
  switch (provider.authSource) {
    case "credential":
      return t("settings:webSearchSettings.statusKeySaved");
    case "env":
      return t("settings:webSearchSettings.statusEnv");
    case "keyless":
      return t("settings:webSearchSettings.statusKeyless");
    case "url":
      return t("settings:webSearchSettings.statusUrlConfigured");
    default:
      return t("settings:webSearchSettings.statusNotConfigured");
  }
}

export function ToolSettings({
  disabledTools,
  webSearch,
  active = true,
  busy,
  onChange,
  onWebSearchChange,
}: {
  disabledTools: readonly BuiltinToolName[];
  webSearch?: WebSearchSettings;
  active?: boolean;
  busy: boolean;
  onChange: (disabled: BuiltinToolName[]) => void;
  onWebSearchChange?: (next: WebSearchSettings) => void;
}) {
  useTranslation();
  const [status, setStatus] = useState<WebSearchStatusSnapshot>();
  const [editingKeyFor, setEditingKeyFor] = useState<WebSearchKeyedProviderId | null>(null);
  const [draftKey, setDraftKey] = useState("");
  const [searxngDraft, setSearxngDraft] = useState(webSearch?.searxngUrl ?? "");
  const [savingKey, setSavingKey] = useState(false);
  const [testingId, setTestingId] = useState<WebSearchProviderId | null>(null);
  const [testResults, setTestResults] = useState<
    Partial<Record<WebSearchProviderId, WebSearchTestResult>>
  >({});
  const [error, setError] = useState<Message>();

  useEffect(() => {
    setSearxngDraft(webSearch?.searxngUrl ?? "");
  }, [webSearch?.searxngUrl]);

  const refreshStatus = useCallback(async () => {
    if (!window.eta?.webSearchStatus) return;
    try {
      const next = await window.eta.webSearchStatus();
      setStatus(next);
    } catch {
      /* Keep previous snapshot when passive status refresh fails. */
    }
  }, []);

  useEffect(() => {
    if (!active || !window.eta?.webSearchStatus) return;
    let cancelled = false;
    void window.eta
      .webSearchStatus()
      .then((next) => {
        if (!cancelled) setStatus(next);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [active, webSearch?.provider, webSearch?.searxngUrl]);

  const selectedMode: WebSearchSelection = webSearch?.provider ?? status?.mode ?? "auto";
  const providers = status?.providers ?? [];

  const modeOptions: Array<{ value: WebSearchSelection; label: string }> = [
    { value: "auto", label: t("settings:webSearchSettings.modeAuto") },
    ...providers.map((provider) => ({
      value: provider.id,
      label:
        provider.category === "native"
          ? t("settings:webSearchSettings.nativeOption", { name: provider.name })
          : provider.name,
    })),
  ];

  const handleSaveKey = async (providerId: WebSearchKeyedProviderId) => {
    if (!window.eta?.setWebSearchKey || !draftKey) return;
    setSavingKey(true);
    setError(undefined);
    try {
      const next = await window.eta.setWebSearchKey(providerId, draftKey);
      setStatus(next);
      setEditingKeyFor(null);
      setDraftKey("");
    } catch (err) {
      setError(describeError(err, localizedMessage("settings:webSearchSettings.saveFailed")));
    } finally {
      setSavingKey(false);
    }
  };

  const handleRemoveKey = async (providerId: WebSearchKeyedProviderId) => {
    if (!window.eta?.removeWebSearchKey) return;
    setSavingKey(true);
    setError(undefined);
    try {
      const next = await window.eta.removeWebSearchKey(providerId);
      setStatus(next);
      if (editingKeyFor === providerId) {
        setEditingKeyFor(null);
        setDraftKey("");
      }
    } catch (err) {
      setError(describeError(err, localizedMessage("settings:webSearchSettings.saveFailed")));
    } finally {
      setSavingKey(false);
    }
  };

  const handleTest = async (providerId: WebSearchProviderId) => {
    if (!window.eta?.testWebSearch) return;
    setTestingId(providerId);
    setError(undefined);
    try {
      const result = await window.eta.testWebSearch(providerId);
      setTestResults((prev) => ({ ...prev, [providerId]: result }));
      await refreshStatus();
    } catch (err) {
      setError(describeError(err, localizedMessage("settings:webSearchSettings.testFailed")));
    } finally {
      setTestingId(null);
    }
  };

  return (
    <>
      <ToastNotice
        message={error}
        title={localizedMessage("settings:webSearchSettings.actionFailed")}
      />
      <SettingsSection title={t("settings:toolSettings.systemTools")}>
        {builtinToolNames.map((id) => {
          const tool = {
            id,
            name: t(`settings:tools.${id}.name`),
            description: t(`settings:tools.${id}.description`),
          };
          const Icon = icons[tool.id];
          const enabled = !disabledTools.includes(tool.id);
          return (
            <SettingsRow
              key={tool.id}
              title={`${tool.name} · ${tool.id}`}
              description={tool.description}
            >
              <Icon size={18} className="text-muted" aria-hidden="true" />
              <Button
                variant={enabled ? "secondary" : "outline"}
                size="sm"
                disabled={busy}
                aria-label={t("settings:toolSettings.toolLabel", { name: tool.name, id: tool.id })}
                aria-pressed={enabled}
                onClick={() =>
                  onChange(
                    enabled
                      ? [...disabledTools, tool.id]
                      : disabledTools.filter((item) => item !== tool.id),
                  )
                }
              >
                {enabled ? t("settings:toolSettings.enabled") : t("settings:toolSettings.disabled")}
              </Button>
            </SettingsRow>
          );
        })}
      </SettingsSection>

      {onWebSearchChange && (
        <SettingsSection title={t("settings:webSearchSettings.sectionTitle")}>
          <SettingsRow
            title={t("settings:webSearchSettings.routingTitle")}
            description={t("settings:webSearchSettings.routingDescription")}
          >
            <div className="min-w-44">
              <Select
                value={selectedMode}
                options={modeOptions}
                size="compact"
                variant="menu"
                popupSizing="content"
                disabled={busy || savingKey}
                label={t("settings:webSearchSettings.routingTitle")}
                onValueChange={(provider) =>
                  onWebSearchChange({
                    ...webSearch,
                    provider,
                  })
                }
              />
            </div>
          </SettingsRow>

          {providers.map((provider) => {
            const testResult = testResults[provider.id];
            const isTesting = testingId === provider.id;
            const isEditingKey = editingKeyFor === provider.id;
            const statusText = authStatusLabel(provider);
            const testSummary = testResult
              ? testResult.ok
                ? t("settings:webSearchSettings.testOk", {
                    count: testResult.resultCount ?? 0,
                    ms: testResult.durationMs,
                  })
                : t("settings:webSearchSettings.testError", {
                    error: testResult.error ?? t("settings:webSearchSettings.testFailed"),
                  })
              : undefined;

            if (provider.id === "searxng") {
              return (
                <SettingsRow
                  key={provider.id}
                  title={provider.name}
                  description={testSummary ? `${statusText} · ${testSummary}` : statusText}
                >
                  <div className="flex flex-wrap items-center justify-end gap-1.5">
                    <div className="w-52">
                      <Input
                        aria-label={t("settings:webSearchSettings.searxngUrlLabel")}
                        placeholder="http://localhost:8080"
                        value={searxngDraft}
                        onValueChange={setSearxngDraft}
                        disabled={busy || savingKey}
                      />
                    </div>
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={
                        busy || savingKey || searxngDraft.trim() === (webSearch?.searxngUrl ?? "")
                      }
                      onClick={() =>
                        onWebSearchChange({
                          ...webSearch,
                          searxngUrl: searxngDraft.trim() || null,
                        })
                      }
                    >
                      {t("settings:webSearchSettings.save")}
                    </Button>
                    {webSearch?.searxngUrl && (
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={busy || savingKey}
                        onClick={() => {
                          setSearxngDraft("");
                          onWebSearchChange({ ...webSearch, searxngUrl: null });
                        }}
                      >
                        {t("settings:webSearchSettings.clear")}
                      </Button>
                    )}
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={busy || isTesting || !provider.available}
                      onClick={() => void handleTest(provider.id)}
                    >
                      {isTesting
                        ? t("settings:webSearchSettings.testing")
                        : t("settings:webSearchSettings.test")}
                    </Button>
                  </div>
                </SettingsRow>
              );
            }

            if (isWebSearchKeyedProviderId(provider.id)) {
              const keyedId = provider.id;
              return (
                <SettingsRow
                  key={provider.id}
                  title={provider.name}
                  description={testSummary ? `${statusText} · ${testSummary}` : statusText}
                >
                  <div className="flex flex-wrap items-center justify-end gap-1.5">
                    {isEditingKey ? (
                      <>
                        <div className="w-48">
                          <Input
                            type="password"
                            autoComplete="off"
                            aria-label={t("settings:webSearchSettings.apiKeyInput", {
                              name: provider.name,
                            })}
                            placeholder={t("settings:webSearchSettings.apiKeyPlaceholder")}
                            value={draftKey}
                            onValueChange={setDraftKey}
                            disabled={savingKey}
                          />
                        </div>
                        <Button
                          variant="secondary"
                          size="sm"
                          disabled={savingKey || !draftKey}
                          onClick={() => void handleSaveKey(keyedId)}
                        >
                          {t("settings:webSearchSettings.save")}
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={savingKey}
                          onClick={() => {
                            setEditingKeyFor(null);
                            setDraftKey("");
                          }}
                        >
                          {t("settings:webSearchSettings.cancel")}
                        </Button>
                      </>
                    ) : (
                      <>
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={busy || savingKey}
                          onClick={() => {
                            setEditingKeyFor(keyedId);
                            setDraftKey("");
                          }}
                        >
                          {provider.authSource === "credential"
                            ? t("settings:webSearchSettings.updateKey")
                            : t("settings:webSearchSettings.setKey")}
                        </Button>
                        {provider.authSource === "credential" && (
                          <Button
                            variant="ghost"
                            size="sm"
                            disabled={busy || savingKey}
                            onClick={() => void handleRemoveKey(keyedId)}
                          >
                            {t("settings:webSearchSettings.removeKey")}
                          </Button>
                        )}
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={busy || isTesting || !provider.available}
                          onClick={() => void handleTest(provider.id)}
                        >
                          {isTesting
                            ? t("settings:webSearchSettings.testing")
                            : t("settings:webSearchSettings.test")}
                        </Button>
                      </>
                    )}
                  </div>
                </SettingsRow>
              );
            }

            return (
              <SettingsRow
                key={provider.id}
                title={t("settings:webSearchSettings.nativeRowTitle", { name: provider.name })}
                description={testSummary ? `${statusText} · ${testSummary}` : statusText}
              >
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy || isTesting || !provider.available}
                  onClick={() => void handleTest(provider.id)}
                >
                  {isTesting
                    ? t("settings:webSearchSettings.testing")
                    : t("settings:webSearchSettings.test")}
                </Button>
              </SettingsRow>
            );
          })}
        </SettingsSection>
      )}
    </>
  );
}
