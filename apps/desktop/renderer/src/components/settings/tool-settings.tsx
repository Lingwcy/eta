import { useCallback, useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Check, FileDown, FilePenLine, FilePlus2, FileSearch, Globe, Terminal } from "lucide-react";
import type { BuiltinToolName } from "@eta/core/tools";
import { builtinToolNames } from "@eta/core/tools";
import {
  DEFAULT_WEB_SEARCH_MODELS,
  isWebSearchKeyedProviderId,
  isWebSearchModelProviderId,
  type WebSearchKeyedProviderId,
  type WebSearchModelProviderId,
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
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { ToastNotice } from "@/components/ui/toast";
import type { InputModel } from "@/components/input/types";
import { WebSearchProviderIcon } from "@/components/task-list/web-search-provider-icon";
import { SettingsRow, SettingsSection } from "./settings-section";

const DEFAULT_MODEL_SENTINEL = "__default__";

const icons = {
  read: FileSearch,
  write: FilePlus2,
  edit: FilePenLine,
  bash: Terminal,
  web_search: Globe,
  web_fetch: FileDown,
};

function providerBadge(provider: WebSearchProviderStatus): {
  readonly label: string;
  readonly tone: "success" | "neutral";
} | null {
  if (!provider.available) return null;
  if (provider.authSource === "keyless") {
    return { label: t("settings:webSearchSettings.badgeKeyless"), tone: "neutral" };
  }
  if (provider.authSource === "env") {
    return { label: t("settings:webSearchSettings.badgeEnv"), tone: "success" };
  }
  if (provider.category === "native") {
    return { label: t("settings:webSearchSettings.badgeConnected"), tone: "success" };
  }
  return { label: t("settings:webSearchSettings.badgeConfigured"), tone: "success" };
}

function authStatusLabel(provider: WebSearchProviderStatus, searxngUrl?: string): string {
  if (provider.id === "deepseek" && provider.available) {
    return provider.authSource === "env"
      ? t("settings:webSearchSettings.statusDeepSeekEnv")
      : t("settings:webSearchSettings.statusDeepSeekDirect");
  }
  if (provider.category === "native") {
    if (provider.authSource === "credential") {
      return t("settings:webSearchSettings.statusReusedAccount");
    }
    if (provider.authSource === "env") {
      return t("settings:webSearchSettings.statusEnv");
    }
    return t("settings:webSearchSettings.statusNotSignedIn");
  }
  if (provider.id === "searxng") {
    if (provider.authSource === "url" || provider.authSource === "env") {
      return searxngUrl
        ? t("settings:webSearchSettings.statusUrlWithAddress", { url: searxngUrl })
        : t("settings:webSearchSettings.statusUrlConfigured");
    }
    return t("settings:webSearchSettings.statusSearxngHint");
  }
  switch (provider.authSource) {
    case "credential":
      return t("settings:webSearchSettings.statusKeySaved");
    case "env":
      return t("settings:webSearchSettings.statusEnv");
    case "keyless":
      return t("settings:webSearchSettings.statusKeyless");
    default:
      return t("settings:webSearchSettings.statusNotConfigured");
  }
}

function WebSearchProviderRow({
  provider,
  description,
  testResult,
  children,
}: {
  provider: WebSearchProviderStatus;
  description: string;
  testResult?: WebSearchTestResult;
  children: ReactNode;
}) {
  const badge = providerBadge(provider);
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

  return (
    <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2.5 py-2.5 min-[901px]:flex-nowrap">
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <div className="grid size-8 shrink-0 place-items-center rounded-lg bg-contrast/[0.045]">
          <WebSearchProviderIcon provider={provider.id} size={18} />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <h4 className="min-w-0 text-[13px] font-medium break-words text-heading">
              {provider.name}
            </h4>
            {badge && (
              <span
                className={
                  badge.tone === "success"
                    ? "inline-flex items-center gap-1 rounded-full bg-success-tint-50 px-1.5 py-px text-[10px] font-medium text-success-text-700"
                    : "inline-flex items-center gap-1 rounded-full bg-contrast/[0.06] px-1.5 py-px text-[10px] font-medium text-subtle"
                }
              >
                {badge.tone === "success" && <Check size={10} aria-hidden="true" />}
                {badge.label}
              </span>
            )}
          </div>
          <p className="mt-0.5 text-xs/4 break-words text-subtle">
            <span>{description}</span>
            {testSummary && (
              <>
                <span> · </span>
                <span className={testResult?.ok ? "text-success-text-700" : "text-danger-text-600"}>
                  {testSummary}
                </span>
              </>
            )}
          </p>
        </div>
      </div>
      <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">{children}</div>
    </div>
  );
}

export function ToolSettings({
  disabledTools,
  webSearch,
  models = [],
  active = true,
  busy,
  onChange,
  onWebSearchChange,
}: {
  disabledTools: readonly BuiltinToolName[];
  webSearch?: WebSearchSettings;
  models?: readonly InputModel[];
  active?: boolean;
  busy: boolean;
  onChange: (disabled: BuiltinToolName[]) => void;
  onWebSearchChange?: (next: WebSearchSettings) => void;
}) {
  useTranslation();
  const [status, setStatus] = useState<WebSearchStatusSnapshot>();
  const [editingKeyFor, setEditingKeyFor] = useState<WebSearchKeyedProviderId | null>(null);
  const [editingSearxng, setEditingSearxng] = useState(false);
  const [draftKey, setDraftKey] = useState("");
  const [searxngDraft, setSearxngDraft] = useState(webSearch?.searxngUrl ?? "");
  const [savingKey, setSavingKey] = useState(false);
  const [testingId, setTestingId] = useState<WebSearchProviderId | null>(null);
  const [testResults, setTestResults] = useState<
    Partial<Record<WebSearchProviderId, WebSearchTestResult>>
  >({});
  const [error, setError] = useState<Message>();

  const modelsKey = JSON.stringify(webSearch?.models ?? null);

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
  }, [active, webSearch?.provider, webSearch?.searxngUrl, modelsKey]);

  const selectedMode: WebSearchSelection = webSearch?.provider ?? status?.mode ?? "auto";
  const providers = status?.providers ?? [];
  const nativeProviders = providers.filter((provider) => provider.category === "native");
  const standaloneProviders = providers.filter((provider) => provider.category === "search");

  const modeOptions: Array<{ value: WebSearchSelection; label: string; icon?: ReactNode }> = [
    {
      value: "auto",
      label: t("settings:webSearchSettings.modeAuto"),
      icon: <Globe size={14} className="shrink-0 text-subtle" aria-hidden="true" />,
    },
    ...providers.map((provider) => ({
      value: provider.id,
      label:
        provider.category === "native"
          ? t("settings:webSearchSettings.nativeOption", { name: provider.name })
          : provider.name,
      icon: <WebSearchProviderIcon provider={provider.id} size={14} />,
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

  const handleSaveSearxng = () => {
    if (!onWebSearchChange) return;
    onWebSearchChange({
      ...webSearch,
      searxngUrl: searxngDraft.trim() || null,
    });
    setEditingSearxng(false);
  };

  const handleModelChange = (providerId: WebSearchModelProviderId, value: string) => {
    if (!onWebSearchChange) return;
    const nextModel = value === DEFAULT_MODEL_SENTINEL ? null : value;
    onWebSearchChange({
      ...webSearch,
      models: {
        ...webSearch?.models,
        [providerId]: nextModel,
      },
    });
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

  const renderNativeModelSelect = (provider: WebSearchProviderStatus) => {
    if (!isWebSearchModelProviderId(provider.id)) return null;
    const providerId = provider.id;
    const providerModels = models.filter((entry) => entry.provider === providerId);
    const configuredModel = webSearch?.models?.[providerId] ?? undefined;
    if (!provider.available && providerModels.length === 0 && !configuredModel) return null;

    const defaultModelId = provider.defaultModel ?? DEFAULT_WEB_SEARCH_MODELS[providerId];
    const defaultLabel =
      providerModels.find((entry) => entry.id === defaultModelId)?.name ?? defaultModelId;
    const options: Array<{ value: string; label: string }> = [
      {
        value: DEFAULT_MODEL_SENTINEL,
        label: t("settings:webSearchSettings.modelDefault", { model: defaultLabel }),
      },
      ...providerModels.map((entry) => ({
        value: entry.id,
        label: entry.name,
      })),
    ];
    if (configuredModel && !providerModels.some((entry) => entry.id === configuredModel)) {
      options.push({ value: configuredModel, label: configuredModel });
    }

    return (
      <div className="max-w-44">
        <Select
          value={configuredModel ?? DEFAULT_MODEL_SENTINEL}
          options={options}
          size="compact"
          variant="menu"
          popupSizing="content"
          panelTitle={t("settings:webSearchSettings.searchModelTitle", { name: provider.name })}
          label={t("settings:webSearchSettings.searchModelLabel", { name: provider.name })}
          disabled={busy || savingKey}
          onValueChange={(next) => handleModelChange(providerId, next)}
        />
      </div>
    );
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
              icon={<Icon size={15} aria-hidden="true" />}
              title={`${tool.name} · ${tool.id}`}
              description={tool.description}
            >
              <Switch
                checked={enabled}
                disabled={busy}
                aria-label={t("settings:toolSettings.toolLabel", { name: tool.name, id: tool.id })}
                onCheckedChange={(checked) =>
                  onChange(
                    checked
                      ? disabledTools.filter((item) => item !== tool.id)
                      : [...disabledTools, tool.id],
                  )
                }
              />
            </SettingsRow>
          );
        })}
      </SettingsSection>

      {onWebSearchChange && (
        <>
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
          </SettingsSection>

          {nativeProviders.length > 0 && (
            <SettingsSection title={t("settings:webSearchSettings.nativeSectionTitle")}>
              {nativeProviders.map((provider) => {
                const isTesting = testingId === provider.id;
                return (
                  <WebSearchProviderRow
                    key={provider.id}
                    provider={provider}
                    description={authStatusLabel(provider)}
                    testResult={testResults[provider.id]}
                  >
                    {renderNativeModelSelect(provider)}
                    <Button
                      variant="secondary"
                      size="compact"
                      disabled={busy || isTesting || !provider.available}
                      onClick={() => void handleTest(provider.id)}
                    >
                      {isTesting && <Spinner size="xs" />}
                      {isTesting
                        ? t("settings:webSearchSettings.testing")
                        : t("settings:webSearchSettings.test")}
                    </Button>
                  </WebSearchProviderRow>
                );
              })}
            </SettingsSection>
          )}

          {standaloneProviders.length > 0 && (
            <SettingsSection title={t("settings:webSearchSettings.standaloneSectionTitle")}>
              {standaloneProviders.map((provider) => {
                const isTesting = testingId === provider.id;
                const isEditingKey = editingKeyFor === provider.id;
                const activeSearxngUrl = webSearch?.searxngUrl ?? status?.searxngUrl;

                if (provider.id === "searxng") {
                  return (
                    <WebSearchProviderRow
                      key={provider.id}
                      provider={provider}
                      description={authStatusLabel(provider, activeSearxngUrl)}
                      testResult={testResults[provider.id]}
                    >
                      {editingSearxng ? (
                        <>
                          <div className="w-52">
                            <Input
                              variant="compact"
                              aria-label={t("settings:webSearchSettings.searxngUrlLabel")}
                              placeholder="http://localhost:8080"
                              value={searxngDraft}
                              onValueChange={setSearxngDraft}
                              disabled={busy || savingKey}
                              onKeyDown={(event) => {
                                if (event.key === "Enter") handleSaveSearxng();
                                if (event.key === "Escape") {
                                  setSearxngDraft(webSearch?.searxngUrl ?? "");
                                  setEditingSearxng(false);
                                }
                              }}
                            />
                          </div>
                          <Button
                            size="compact"
                            disabled={
                              busy ||
                              savingKey ||
                              searxngDraft.trim() === (webSearch?.searxngUrl ?? "")
                            }
                            onClick={handleSaveSearxng}
                          >
                            {t("settings:webSearchSettings.save")}
                          </Button>
                          <Button
                            variant="ghost-muted"
                            size="compact"
                            disabled={busy || savingKey}
                            onClick={() => {
                              setSearxngDraft(webSearch?.searxngUrl ?? "");
                              setEditingSearxng(false);
                            }}
                          >
                            {t("settings:webSearchSettings.cancel")}
                          </Button>
                        </>
                      ) : (
                        <>
                          <Button
                            variant="secondary"
                            size="compact"
                            disabled={busy || savingKey}
                            onClick={() => {
                              setSearxngDraft(webSearch?.searxngUrl ?? "");
                              setEditingSearxng(true);
                            }}
                          >
                            {webSearch?.searxngUrl
                              ? t("settings:webSearchSettings.updateUrl")
                              : t("settings:webSearchSettings.setUrl")}
                          </Button>
                          {webSearch?.searxngUrl && (
                            <Button
                              variant="ghost-muted"
                              size="compact"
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
                            variant="ghost-muted"
                            size="compact"
                            disabled={busy || isTesting || !provider.available}
                            onClick={() => void handleTest(provider.id)}
                          >
                            {isTesting && <Spinner size="xs" />}
                            {isTesting
                              ? t("settings:webSearchSettings.testing")
                              : t("settings:webSearchSettings.test")}
                          </Button>
                        </>
                      )}
                    </WebSearchProviderRow>
                  );
                }

                if (isWebSearchKeyedProviderId(provider.id)) {
                  const keyedId = provider.id;
                  return (
                    <WebSearchProviderRow
                      key={provider.id}
                      provider={provider}
                      description={authStatusLabel(provider)}
                      testResult={testResults[provider.id]}
                    >
                      {isEditingKey ? (
                        <>
                          <div className="w-48">
                            <Input
                              variant="compact"
                              type="password"
                              autoComplete="off"
                              aria-label={t("settings:webSearchSettings.apiKeyInput", {
                                name: provider.name,
                              })}
                              placeholder={t("settings:webSearchSettings.apiKeyPlaceholder")}
                              value={draftKey}
                              onValueChange={setDraftKey}
                              disabled={savingKey}
                              onKeyDown={(event) => {
                                if (event.key === "Enter" && draftKey) {
                                  void handleSaveKey(keyedId);
                                }
                                if (event.key === "Escape") {
                                  setEditingKeyFor(null);
                                  setDraftKey("");
                                }
                              }}
                            />
                          </div>
                          <Button
                            size="compact"
                            disabled={savingKey || !draftKey}
                            onClick={() => void handleSaveKey(keyedId)}
                          >
                            {savingKey && <Spinner size="xs" />}
                            {t("settings:webSearchSettings.save")}
                          </Button>
                          <Button
                            variant="ghost-muted"
                            size="compact"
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
                            variant="secondary"
                            size="compact"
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
                              variant="ghost-muted"
                              size="compact"
                              disabled={busy || savingKey}
                              onClick={() => void handleRemoveKey(keyedId)}
                            >
                              {t("settings:webSearchSettings.removeKey")}
                            </Button>
                          )}
                          <Button
                            variant="ghost-muted"
                            size="compact"
                            disabled={busy || isTesting || !provider.available}
                            onClick={() => void handleTest(provider.id)}
                          >
                            {isTesting && <Spinner size="xs" />}
                            {isTesting
                              ? t("settings:webSearchSettings.testing")
                              : t("settings:webSearchSettings.test")}
                          </Button>
                        </>
                      )}
                    </WebSearchProviderRow>
                  );
                }

                return null;
              })}
            </SettingsSection>
          )}
        </>
      )}
    </>
  );
}
