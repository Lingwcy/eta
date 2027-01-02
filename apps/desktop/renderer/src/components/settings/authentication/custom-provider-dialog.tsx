import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, ChevronRight, Eye, EyeOff, Plus, X } from "lucide-react";
import {
  customProviderAnthropicAuthHeaders,
  customProviderWireApis,
  deriveDefaultModelCatalogUrl,
  hasExplicitAuthHeader,
  isOwnNetworkUrl,
  isSecretHeaderName,
  isValidCustomProviderApiKey,
  isValidCustomProviderHeaderName,
  isValidCustomProviderHeaderValue,
  normalizeCustomProviderBaseUrl,
  normalizeCustomProviderCatalogUrl,
  type CustomProviderAnthropicAuthHeader,
  type CustomProviderDiscoveredModel,
  type CustomProviderHeaderInput,
  type CustomProviderManualModel,
  type CustomProviderSaveInput,
  type CustomProviderSummary,
  type CustomProviderTestInput,
  type CustomProviderTestMode,
  type CustomProviderTestResult,
  type CustomProviderWireApi,
} from "@eta/core/shared/custom-providers";
import { t } from "@/i18n";
import { describeError, localizedMessage, renderMessage, type Message } from "@/i18n/messages";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Dialog, DialogContent, DialogFooter, DialogHeader } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  ScrollArea,
  ScrollAreaContent,
  ScrollAreaRoot,
  ScrollAreaScrollbar,
  ScrollAreaViewport,
} from "@/components/ui/scroll-area";
import { SearchInput } from "@/components/ui/search-input";
import { Select } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { wireApiLabel } from "./custom-provider-list";

interface HeaderDraft {
  readonly rowId: number;
  readonly name: string;
  readonly value: string;
  readonly preserveExisting: boolean;
  readonly originalName?: string;
  readonly maskedValue?: string;
}

function defaultBaseUrlPlaceholder(wireApi: CustomProviderWireApi): string {
  switch (wireApi) {
    case "anthropic-messages":
      return "https://api.example.com";
    case "google-generative-ai":
      return "https://generativelanguage.googleapis.com/v1beta";
    default:
      return "https://api.example.com/v1";
  }
}

function parseManualIds(raw: string): string[] {
  return raw
    .split(/[,\n]+/)
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function mergeManualModels(
  existing: readonly CustomProviderManualModel[],
  draft: string,
): CustomProviderManualModel[] {
  const additions = parseManualIds(draft);
  if (!additions.length) return [...existing];
  const seen = new Set(existing.map((entry) => entry.id));
  const next = [...existing];
  for (const id of additions) {
    if (seen.has(id)) continue;
    seen.add(id);
    next.push({ id });
  }
  return next;
}

function buildHeaderInputs(
  rows: readonly HeaderDraft[],
): { ok: true; headers: CustomProviderHeaderInput[] } | { ok: false; error: Message } {
  const headers: CustomProviderHeaderInput[] = [];
  const seenNames = new Set<string>();
  for (const row of rows) {
    const trimmedName = row.name.trim();
    if (!trimmedName && !row.value && !row.preserveExisting) continue;
    if (!trimmedName || !isValidCustomProviderHeaderName(trimmedName)) {
      return {
        ok: false,
        error: localizedMessage("settings:customProvider.headerNameInvalid", {
          name: trimmedName || row.name || "(empty)",
        }),
      };
    }
    const lower = trimmedName.toLowerCase();
    if (seenNames.has(lower)) {
      return {
        ok: false,
        error: localizedMessage("settings:customProvider.headerDuplicate", {
          name: trimmedName,
        }),
      };
    }
    seenNames.add(lower);

    if (row.preserveExisting && row.originalName === trimmedName && row.value.length === 0) {
      headers.push({ name: trimmedName, preserveExisting: true });
      continue;
    }

    const secret = isSecretHeaderName(trimmedName);
    if (!isValidCustomProviderHeaderValue(row.value, secret)) {
      return {
        ok: false,
        error: localizedMessage("settings:customProvider.headerValueInvalid", {
          name: trimmedName,
        }),
      };
    }
    headers.push({ name: trimmedName, value: row.value });
  }
  return { ok: true, headers };
}

export function CustomProviderDialog({
  open,
  provider,
  busy = false,
  onOpenChange,
  onSaved,
}: {
  open: boolean;
  provider?: CustomProviderSummary;
  busy?: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: () => Promise<void>;
}) {
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (!open) setSaving(false);
  }, [open]);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!saving) onOpenChange(next);
      }}
    >
      {open && (
        <CustomProviderForm
          key={provider ? `edit:${provider.id}` : "create"}
          provider={provider}
          busy={busy}
          saving={saving}
          onSavingChange={setSaving}
          onClose={() => onOpenChange(false)}
          onSaved={onSaved}
        />
      )}
    </Dialog>
  );
}

function CustomProviderForm({
  provider,
  busy,
  saving,
  onSavingChange,
  onClose,
  onSaved,
}: {
  provider?: CustomProviderSummary;
  busy: boolean;
  saving: boolean;
  onSavingChange: (saving: boolean) => void;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  useTranslation();
  const isEdit = Boolean(provider);
  const nameInput = useRef<HTMLInputElement>(null);
  const nextRowId = useRef(1);
  const mounted = useRef(true);
  const testEpoch = useRef(0);
  const saveEpoch = useRef(0);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      ++testEpoch.current;
      ++saveEpoch.current;
    };
  }, []);

  const [name, setName] = useState(provider?.name ?? "");
  const [wireApi, setWireApi] = useState<CustomProviderWireApi>(
    provider?.wireApi ?? "openai-responses",
  );
  const [baseUrl, setBaseUrl] = useState(provider?.baseUrl ?? "");
  const [apiKey, setApiKey] = useState("");
  const [showApiKey, setShowApiKey] = useState(false);
  const [clearApiKey, setClearApiKey] = useState(false);
  const [modelDiscovery, setModelDiscovery] = useState(provider?.modelDiscovery ?? true);
  const [manualModels, setManualModels] = useState<CustomProviderManualModel[]>(() =>
    provider ? [...provider.manualModels] : [],
  );
  const [manualDraft, setManualDraft] = useState("");
  const [discoveredModels, setDiscoveredModels] = useState<CustomProviderDiscoveredModel[]>(() =>
    provider ? [...provider.discoveredModels] : [],
  );
  const [enabledModelIds, setEnabledModelIds] = useState<string[] | null>(() =>
    provider?.enabledModelIds ? [...provider.enabledModelIds] : null,
  );
  const [modelFilter, setModelFilter] = useState("");
  const [testModelId, setTestModelId] = useState("");
  const [modelCatalogUrl, setModelCatalogUrl] = useState(provider?.modelCatalogUrl ?? "");
  const [authHeader, setAuthHeader] = useState<CustomProviderAnthropicAuthHeader>(
    provider?.authHeader ?? "x-api-key",
  );
  const [headers, setHeaders] = useState<HeaderDraft[]>(() =>
    (provider?.headers ?? []).map((header) => ({
      rowId: nextRowId.current++,
      name: header.name,
      value: header.secret ? "" : (header.value ?? ""),
      preserveExisting: header.secret,
      originalName: header.secret ? header.name : undefined,
      maskedValue: header.maskedValue,
    })),
  );
  const [advancedOpen, setAdvancedOpen] = useState(() =>
    Boolean(
      provider &&
      (provider.modelCatalogUrl ||
        provider.headers.length > 0 ||
        (provider.wireApi === "anthropic-messages" &&
          provider.authHeader &&
          provider.authHeader !== "x-api-key")),
    ),
  );
  const [testingMode, setTestingMode] = useState<CustomProviderTestMode | null>(null);
  const [testResult, setTestResult] = useState<{
    mode: CustomProviderTestMode;
    result: CustomProviderTestResult;
  } | null>(null);
  const [error, setError] = useState<Message | null>(null);

  const normalizedBaseUrl = useMemo(
    () => normalizeCustomProviderBaseUrl(baseUrl, wireApi),
    [baseUrl, wireApi],
  );
  const baseUrlInvalid = baseUrl.trim().length > 0 && !normalizedBaseUrl;
  const normalizedCatalogUrl = useMemo(
    () => normalizeCustomProviderCatalogUrl(modelCatalogUrl),
    [modelCatalogUrl],
  );
  const catalogUrlInvalid = modelCatalogUrl.trim().length > 0 && !normalizedCatalogUrl;
  const derivedCatalogUrl = useMemo(
    () => (normalizedBaseUrl ? deriveDefaultModelCatalogUrl(normalizedBaseUrl, wireApi) : ""),
    [normalizedBaseUrl, wireApi],
  );

  // Validate API key verbatim without trimming.
  const apiKeyValidationError: Message | null = useMemo(() => {
    if (apiKey.length === 0) return null;
    if (apiKey !== apiKey.trim()) {
      return localizedMessage("settings:customProvider.apiKeyWhitespaceError");
    }
    if (!isValidCustomProviderApiKey(apiKey)) {
      return localizedMessage("settings:customProvider.apiKeyInvalidError");
    }
    return null;
  }, [apiKey]);

  const headerValidation = useMemo(() => buildHeaderInputs(headers), [headers]);
  const validHeaders = headerValidation.ok ? headerValidation.headers : [];
  const keyOptional = useMemo(
    () =>
      Boolean(
        (normalizedBaseUrl && isOwnNetworkUrl(normalizedBaseUrl)) ||
        hasExplicitAuthHeader(validHeaders),
      ),
    [normalizedBaseUrl, validHeaders],
  );
  const hasEffectiveApiKey =
    apiKey.length > 0 || (isEdit && Boolean(provider?.hasApiKey) && !clearApiKey);
  const missingRequiredApiKey = !keyOptional && !hasEffectiveApiKey;

  const effectiveManualModels = useMemo(
    () => mergeManualModels(manualModels, manualDraft),
    [manualModels, manualDraft],
  );

  const filteredDiscovered = useMemo(() => {
    const query = modelFilter.trim().toLocaleLowerCase();
    if (!query) return discoveredModels;
    return discoveredModels.filter((model) =>
      `${model.name} ${model.id}`.toLocaleLowerCase().includes(query),
    );
  }, [discoveredModels, modelFilter]);

  const enabledDiscoveredCount = useMemo(() => {
    if (enabledModelIds === null) return discoveredModels.length;
    const allowed = new Set(enabledModelIds);
    return discoveredModels.filter((model) => allowed.has(model.id)).length;
  }, [discoveredModels, enabledModelIds]);

  const defaultProbeModel = useMemo(() => {
    if (effectiveManualModels.length > 0) return effectiveManualModels[0]!.id;
    if (enabledModelIds !== null) {
      const allowed = new Set(enabledModelIds);
      const firstSelected = discoveredModels.find((model) => allowed.has(model.id));
      if (firstSelected) return firstSelected.id;
    }
    return discoveredModels[0]?.id;
  }, [effectiveManualModels, discoveredModels, enabledModelIds]);

  const locked = busy || saving;
  const testing = testingMode !== null;

  const canTest =
    Boolean(normalizedBaseUrl) &&
    !catalogUrlInvalid &&
    !apiKeyValidationError &&
    headerValidation.ok &&
    !missingRequiredApiKey;
  const canSubmit = Boolean(name.trim()) && canTest;

  const invalidateTest = () => {
    ++testEpoch.current;
    setTestingMode(null);
    setTestResult(null);
  };

  const handleClose = () => {
    if (saving) return;
    ++testEpoch.current;
    ++saveEpoch.current;
    onClose();
  };

  const addManualFromDraft = () => {
    const merged = mergeManualModels(manualModels, manualDraft);
    if (merged.length !== manualModels.length) setManualModels(merged);
    setManualDraft("");
  };

  const removeManualModel = (id: string) => {
    setManualModels((current) => current.filter((model) => model.id !== id));
  };

  const toggleDiscoveredModel = (id: string) => {
    setEnabledModelIds((current) => {
      const allIds = discoveredModels.map((model) => model.id);
      if (current === null) {
        return allIds.filter((candidate) => candidate !== id);
      }
      const next = current.includes(id)
        ? current.filter((candidate) => candidate !== id)
        : [...current, id];
      const nextSet = new Set(next);
      if (allIds.length > 0 && allIds.every((candidate) => nextSet.has(candidate))) {
        return null;
      }
      return next;
    });
  };

  const addHeaderRow = () => {
    setHeaders((current) => [
      ...current,
      { rowId: nextRowId.current++, name: "", value: "", preserveExisting: false },
    ]);
  };

  const updateHeaderRow = (rowId: number, patch: Partial<HeaderDraft>) => {
    setHeaders((current) =>
      current.map((row) => {
        if (row.rowId !== rowId) return row;
        const next = { ...row, ...patch };
        if (patch.value !== undefined) {
          next.preserveExisting = false;
        }
        if (patch.name !== undefined && row.originalName !== undefined) {
          if (patch.name.trim() !== row.originalName) {
            next.preserveExisting = false;
          }
        }
        return next;
      }),
    );
  };

  const removeHeaderRow = (rowId: number) => {
    setHeaders((current) => current.filter((row) => row.rowId !== rowId));
  };

  const buildCommonFields = (resolvedHeaders: readonly CustomProviderHeaderInput[]) => {
    const catalogTrimmed = modelCatalogUrl.trim();
    return {
      wireApi,
      baseUrl: baseUrl.trim(),
      ...(catalogTrimmed
        ? { modelCatalogUrl: catalogTrimmed }
        : isEdit && provider?.modelCatalogUrl
          ? { modelCatalogUrl: null }
          : {}),
      ...(apiKey.length > 0 ? { apiKey } : isEdit && clearApiKey ? { clearApiKey: true } : {}),
      ...(wireApi === "anthropic-messages" ? { authHeader } : {}),
      headers: resolvedHeaders,
      modelDiscovery,
      manualModels: effectiveManualModels,
      ...(enabledModelIds !== null
        ? { enabledModelIds }
        : isEdit && provider?.enabledModelIds
          ? { enabledModelIds: null }
          : {}),
    };
  };

  const runTest = async (mode: CustomProviderTestMode) => {
    if (saving) return;
    if (!normalizedBaseUrl) {
      setError(localizedMessage("settings:customProvider.baseUrlInvalid"));
      return;
    }
    if (catalogUrlInvalid) {
      setError(localizedMessage("settings:customProvider.modelCatalogUrlInvalid"));
      return;
    }
    if (apiKeyValidationError) {
      setError(apiKeyValidationError);
      return;
    }
    if (!headerValidation.ok) {
      setError(headerValidation.error);
      return;
    }
    if (missingRequiredApiKey) {
      setError(localizedMessage("settings:customProvider.apiKeyRequired"));
      return;
    }

    const epoch = ++testEpoch.current;
    setTestingMode(mode);
    setTestResult(null);
    setError(null);

    const trimmedTestModel = testModelId.trim() || defaultProbeModel;
    const input: CustomProviderTestInput = {
      ...(provider ? { existingProviderId: provider.id } : {}),
      ...(name.trim() ? { name: name.trim() } : {}),
      ...buildCommonFields(headerValidation.headers),
      mode,
      ...(mode === "probe" && trimmedTestModel ? { testModelId: trimmedTestModel } : {}),
    };

    try {
      const result = await window.eta.testCustomProvider(input);
      if (!mounted.current || testEpoch.current !== epoch) return;
      setTestResult({ mode, result });
      if (result.discoveryOk === true || result.discoveredModels.length > 0) {
        setDiscoveredModels([...result.discoveredModels]);
        if (result.discoveredModels.length === 0) setModelFilter("");
      }
    } catch (cause) {
      if (!mounted.current || testEpoch.current !== epoch) return;
      setError(describeError(cause, localizedMessage("settings:customProvider.testFailed")));
    } finally {
      if (mounted.current && testEpoch.current === epoch) {
        setTestingMode(null);
      }
    }
  };

  const handleSubmit = async () => {
    if (locked || !name.trim()) return;
    if (!normalizedBaseUrl) {
      setError(localizedMessage("settings:customProvider.baseUrlInvalid"));
      return;
    }
    if (catalogUrlInvalid) {
      setError(localizedMessage("settings:customProvider.modelCatalogUrlInvalid"));
      return;
    }
    if (apiKeyValidationError) {
      setError(apiKeyValidationError);
      return;
    }
    if (!headerValidation.ok) {
      setError(headerValidation.error);
      return;
    }
    if (missingRequiredApiKey) {
      setError(localizedMessage("settings:customProvider.apiKeyRequired"));
      return;
    }

    const epoch = ++saveEpoch.current;
    ++testEpoch.current;
    setTestingMode(null);
    onSavingChange(true);
    setError(null);

    const input: CustomProviderSaveInput = {
      ...(provider ? { id: provider.id } : {}),
      name: name.trim(),
      ...buildCommonFields(headerValidation.headers),
    };

    try {
      await window.eta.saveCustomProvider(input);
      if (!mounted.current || saveEpoch.current !== epoch) return;
      await onSaved();
      if (!mounted.current || saveEpoch.current !== epoch) return;
      onSavingChange(false);
      onClose();
    } catch (cause) {
      if (!mounted.current || saveEpoch.current !== epoch) return;
      setError(describeError(cause, localizedMessage("settings:customProvider.saveFailed")));
    } finally {
      if (mounted.current && saveEpoch.current === epoch) {
        onSavingChange(false);
      }
    }
  };

  const testErrorText =
    testResult && !testResult.result.ok
      ? (testResult.result.probeError ??
        testResult.result.discoveryError ??
        t("settings:customProvider.testFailed"))
      : undefined;

  return (
    <DialogContent variant="dense-form" initialFocus={nameInput}>
      <form
        className="flex min-h-0 flex-1 flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          void handleSubmit();
        }}
      >
        <DialogHeader
          title={
            provider
              ? t("settings:customProvider.editTitle", { name: provider.name })
              : t("settings:customProvider.createTitle")
          }
          closeLabel={t("settings:customProvider.closeDialog")}
          disabled={saving}
          onClose={handleClose}
        />
        <p className="-mt-1.5 shrink-0 text-xs/4 text-subtle">
          {t("settings:customProvider.subtitle")}
        </p>

        <ScrollArea gutter="overlay" className="min-h-0 flex-1">
          <div className="flex flex-col gap-3 pr-1">
            <div className="grid grid-cols-1 gap-2.5 min-[420px]:grid-cols-2">
              <label className="flex min-w-0 flex-col gap-1">
                <span className="text-[11px] font-medium text-muted">
                  {t("settings:customProvider.nameLabel")}
                </span>
                <Input
                  ref={nameInput}
                  variant="compact"
                  aria-label={t("settings:customProvider.nameLabel")}
                  placeholder={t("settings:customProvider.namePlaceholder")}
                  value={name}
                  onValueChange={setName}
                  disabled={locked}
                  required
                />
              </label>
              <div className="flex min-w-0 flex-col gap-1">
                <span className="text-[11px] font-medium text-muted">
                  {t("settings:customProvider.wireApiLabel")}
                </span>
                <Select
                  variant="menu"
                  size="compact"
                  label={t("settings:customProvider.wireApiLabel")}
                  value={wireApi}
                  options={customProviderWireApis.map((api) => ({
                    value: api,
                    label: wireApiLabel(api),
                  }))}
                  disabled={locked}
                  onValueChange={(next) => {
                    setWireApi(next);
                    invalidateTest();
                  }}
                />
              </div>
            </div>

            <label className="flex min-w-0 flex-col gap-1">
              <span className="text-[11px] font-medium text-muted">
                {t("settings:customProvider.baseUrlLabel")}
              </span>
              <Input
                variant="compact"
                aria-label={t("settings:customProvider.baseUrlLabel")}
                placeholder={defaultBaseUrlPlaceholder(wireApi)}
                value={baseUrl}
                onValueChange={(next) => {
                  setBaseUrl(next);
                  invalidateTest();
                }}
                disabled={locked}
                required
              />
              {baseUrlInvalid && (
                <span className="text-[11px]/4 text-danger-text-600">
                  {t("settings:customProvider.baseUrlInvalid")}
                </span>
              )}
            </label>

            <div className="flex min-w-0 flex-col gap-1">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="custom-provider-api-key"
                  className="text-[11px] font-medium text-muted"
                >
                  {t("settings:customProvider.apiKeyLabel")}
                </label>
                {isEdit && provider?.hasApiKey && !apiKey && (
                  <div className="flex items-center gap-2">
                    {!clearApiKey && provider.apiKeyPreview && (
                      <span className="font-mono text-[11px] text-muted">
                        {t("settings:customProvider.apiKeySavedHint", {
                          preview: provider.apiKeyPreview,
                        })}
                      </span>
                    )}
                    <Button
                      variant="link"
                      size="toolbar"
                      disabled={locked}
                      onClick={() => {
                        setClearApiKey((current) => !current);
                        invalidateTest();
                      }}
                    >
                      {clearApiKey
                        ? t("settings:customProvider.apiKeyUndoClear")
                        : t("settings:customProvider.apiKeyClear")}
                    </Button>
                  </div>
                )}
              </div>
              <div className="flex items-center gap-1.5">
                <div className="min-w-0 flex-1">
                  <Input
                    id="custom-provider-api-key"
                    variant="compact"
                    type={showApiKey ? "text" : "password"}
                    autoComplete="off"
                    aria-label={t("settings:customProvider.apiKeyLabel")}
                    placeholder={
                      isEdit && provider?.hasApiKey && !clearApiKey
                        ? t("settings:customProvider.apiKeyKeepExisting")
                        : keyOptional
                          ? t("settings:customProvider.apiKeyOptionalPlaceholder")
                          : t("settings:customProvider.apiKeyPlaceholder")
                    }
                    value={apiKey}
                    onValueChange={(next) => {
                      setApiKey(next);
                      if (next.length > 0 && clearApiKey) setClearApiKey(false);
                      invalidateTest();
                    }}
                    disabled={locked}
                  />
                </div>
                <Button
                  variant="ghost-muted"
                  size="icon-xs"
                  aria-label={
                    showApiKey
                      ? t("settings:customProvider.apiKeyHide")
                      : t("settings:customProvider.apiKeyShow")
                  }
                  disabled={locked}
                  onClick={() => setShowApiKey((current) => !current)}
                >
                  {showApiKey ? (
                    <EyeOff size={14} aria-hidden="true" />
                  ) : (
                    <Eye size={14} aria-hidden="true" />
                  )}
                </Button>
              </div>
              {clearApiKey && !apiKey && (
                <span className="text-[11px]/4 text-warning-text-900">
                  {missingRequiredApiKey
                    ? t("settings:customProvider.apiKeyRequired")
                    : t("settings:customProvider.apiKeyWillClear")}
                </span>
              )}
              {apiKeyValidationError && (
                <span className="text-[11px]/4 text-danger-text-600">
                  {renderMessage(apiKeyValidationError)}
                </span>
              )}
            </div>

            <section className="flex flex-col gap-2.5 rounded-xl bg-contrast/[0.035] p-3">
              <div className="flex items-center justify-between gap-3">
                <span className="text-xs font-medium text-heading">
                  {t("settings:customProvider.autoDiscover")}
                </span>
                <Switch
                  aria-label={t("settings:customProvider.autoDiscover")}
                  checked={modelDiscovery}
                  disabled={locked}
                  onCheckedChange={(checked) => {
                    setModelDiscovery(checked);
                    invalidateTest();
                  }}
                />
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <div className="min-w-0 flex-1">
                  <Input
                    variant="compact"
                    aria-label={t("settings:customProvider.testModelLabel")}
                    placeholder={
                      defaultProbeModel ?? t("settings:customProvider.testModelPlaceholder")
                    }
                    value={testModelId}
                    onValueChange={setTestModelId}
                    disabled={locked || testing}
                  />
                </div>
                <Button
                  variant="secondary"
                  size="compact"
                  disabled={locked || testing || !canTest}
                  onClick={() => void runTest("discover")}
                >
                  {testingMode === "discover" && <Spinner size="xs" />}
                  {testingMode === "discover"
                    ? t("settings:customProvider.fetchingModels")
                    : t("settings:customProvider.fetchModels")}
                </Button>
                <Button
                  variant="secondary"
                  size="compact"
                  disabled={locked || testing || !canTest}
                  onClick={() => void runTest("probe")}
                >
                  {testingMode === "probe" && <Spinner size="xs" />}
                  {testingMode === "probe"
                    ? t("settings:customProvider.testingConnection")
                    : t("settings:customProvider.testConnection")}
                </Button>
              </div>

              {testResult?.result.ok && (
                <Alert tone="success" size="compact">
                  <span className="tabular-nums">
                    {testResult.mode === "probe" && testResult.result.testedModelId
                      ? testResult.result.latencyMs !== undefined
                        ? t("settings:customProvider.probeSuccessWithMs", {
                            model: testResult.result.testedModelId,
                            ms: testResult.result.latencyMs,
                          })
                        : t("settings:customProvider.probeSuccess", {
                            model: testResult.result.testedModelId,
                          })
                      : testResult.result.latencyMs !== undefined
                        ? t("settings:customProvider.fetchSuccessWithMs", {
                            count: testResult.result.discoveredModels.length,
                            ms: testResult.result.latencyMs,
                          })
                        : t("settings:customProvider.fetchSuccess", {
                            count: testResult.result.discoveredModels.length,
                          })}
                    {testResult.mode === "probe" &&
                      testResult.result.discoveredModels.length > 0 &&
                      ` · ${t("settings:customProvider.discoveredCount", {
                        count: testResult.result.discoveredModels.length,
                      })}`}
                  </span>
                </Alert>
              )}

              {testResult?.result.ok && testResult.result.discoveryError && (
                <Alert tone="warning" size="compact">
                  {testResult.result.discoveryError}
                </Alert>
              )}

              {testErrorText && (
                <Alert tone="error" size="compact">
                  {testErrorText}
                </Alert>
              )}

              <div className="flex flex-col gap-1">
                <span className="text-[11px] font-medium text-muted">
                  {t("settings:customProvider.manualModelsLabel")}
                </span>
                <div className="flex items-center gap-1.5">
                  <div className="min-w-0 flex-1">
                    <Input
                      variant="compact"
                      aria-label={t("settings:customProvider.manualModelsLabel")}
                      placeholder={t("settings:customProvider.manualModelsPlaceholder")}
                      value={manualDraft}
                      onValueChange={setManualDraft}
                      disabled={locked}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") {
                          event.preventDefault();
                          addManualFromDraft();
                        }
                      }}
                    />
                  </div>
                  <Button
                    variant="secondary"
                    size="compact"
                    disabled={locked || !manualDraft.trim()}
                    onClick={addManualFromDraft}
                  >
                    {t("settings:customProvider.addModel")}
                  </Button>
                </div>
                {manualModels.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {manualModels.map((model) => (
                      <span
                        key={model.id}
                        className="inline-flex h-6 items-center gap-1 rounded-md bg-contrast/[0.06] pr-1 pl-2 font-mono text-[11px] text-heading"
                      >
                        <span className="max-w-52 truncate">{model.id}</span>
                        <button
                          type="button"
                          aria-label={t("settings:customProvider.removeModel", { id: model.id })}
                          disabled={locked}
                          onClick={() => removeManualModel(model.id)}
                          className="inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded text-subtle outline-none transition-colors duration-(--eta-duration-fast) hover:bg-contrast/10 hover:text-heading focus-visible:ring-2 focus-visible:ring-focus-ring-400/70 disabled:cursor-not-allowed disabled:opacity-40"
                        >
                          <X size={11} aria-hidden="true" />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </div>

              {discoveredModels.length > 0 && (
                <div className="flex flex-col gap-1.5">
                  <div className="flex items-center justify-between gap-2 text-[11px] tabular-nums">
                    <span className="text-muted">
                      {t("settings:customProvider.discoveredCount", {
                        count: discoveredModels.length,
                      })}
                      {enabledModelIds !== null && (
                        <span>
                          {" "}
                          ·{" "}
                          {t("settings:customProvider.selectedCount", {
                            selected: enabledDiscoveredCount,
                            total: discoveredModels.length,
                          })}
                        </span>
                      )}
                    </span>
                    <div className="flex items-center gap-2">
                      {enabledModelIds !== null && (
                        <Button
                          variant="link"
                          size="toolbar"
                          disabled={locked}
                          onClick={() => setEnabledModelIds(null)}
                        >
                          {t("settings:customProvider.selectAllModels")}
                        </Button>
                      )}
                      {enabledDiscoveredCount > 0 && (
                        <Button
                          variant="link"
                          size="toolbar"
                          disabled={locked}
                          onClick={() => setEnabledModelIds([])}
                        >
                          {t("settings:customProvider.clearSelectedModels")}
                        </Button>
                      )}
                    </div>
                  </div>
                  {discoveredModels.length > 8 && (
                    <SearchInput
                      aria-label={t("settings:customProvider.filterModelsPlaceholder")}
                      placeholder={t("settings:customProvider.filterModelsPlaceholder")}
                      value={modelFilter}
                      onValueChange={setModelFilter}
                      disabled={locked}
                    />
                  )}
                  <ScrollAreaRoot className="rounded-lg bg-surface/85">
                    <ScrollAreaViewport className="h-auto max-h-36">
                      <ScrollAreaContent gutter="overlay">
                        <div className="p-1">
                          {filteredDiscovered.length > 0 ? (
                            filteredDiscovered.map((model) => {
                              const checked =
                                enabledModelIds === null || enabledModelIds.includes(model.id);
                              return (
                                <label
                                  key={model.id}
                                  className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-xs text-heading transition-colors duration-(--eta-duration-fast) hover:bg-contrast/[0.04]"
                                >
                                  <input
                                    type="checkbox"
                                    className="peer sr-only"
                                    aria-label={model.id}
                                    checked={checked}
                                    disabled={locked}
                                    onChange={() => toggleDiscoveredModel(model.id)}
                                  />
                                  <span
                                    aria-hidden="true"
                                    className={cn(
                                      "grid size-3.5 shrink-0 place-items-center rounded-[4px] transition-[background-color,box-shadow] duration-(--eta-duration-fast) peer-focus-visible:ring-2 peer-focus-visible:ring-focus-ring-400 peer-focus-visible:ring-offset-1",
                                      checked
                                        ? "bg-solid text-on-solid"
                                        : "bg-surface/75 ring-1 ring-inset ring-contrast/18",
                                    )}
                                  >
                                    {checked && <Check size={10} strokeWidth={3} />}
                                  </span>
                                  <span className="min-w-0 flex-1 truncate font-mono text-[11px]">
                                    {model.id}
                                  </span>
                                  {model.name && model.name !== model.id && (
                                    <span className="max-w-36 truncate text-[11px] text-subtle">
                                      {model.name}
                                    </span>
                                  )}
                                </label>
                              );
                            })
                          ) : (
                            <p className="py-3 text-center text-xs text-subtle">
                              {t("settings:customProvider.noMatchingModels")}
                            </p>
                          )}
                        </div>
                      </ScrollAreaContent>
                    </ScrollAreaViewport>
                    <ScrollAreaScrollbar />
                  </ScrollAreaRoot>
                </div>
              )}
            </section>

            <Collapsible open={advancedOpen} onOpenChange={setAdvancedOpen}>
              <CollapsibleTrigger variant="ghost-muted" size="compact">
                <ChevronRight
                  size={13}
                  aria-hidden="true"
                  className={cn(
                    "transition-transform duration-(--eta-duration-fast) motion-reduce:transition-none",
                    advancedOpen && "rotate-90",
                  )}
                />
                {t("settings:customProvider.advanced")}
              </CollapsibleTrigger>
              <CollapsibleContent>
                <div className="pt-2">
                  <section className="flex flex-col gap-3 rounded-xl bg-contrast/[0.035] p-3">
                    {wireApi === "anthropic-messages" && (
                      <div className="flex flex-col gap-1">
                        <span className="text-[11px] font-medium text-muted">
                          {t("settings:customProvider.anthropicAuthHeaderLabel")}
                        </span>
                        <Select
                          variant="menu"
                          size="compact"
                          label={t("settings:customProvider.anthropicAuthHeaderLabel")}
                          value={authHeader}
                          options={customProviderAnthropicAuthHeaders.map((value) => ({
                            value,
                            label: t(`settings:customProvider.anthropicAuthHeader.${value}`),
                          }))}
                          disabled={locked}
                          onValueChange={(next) => {
                            setAuthHeader(next);
                            invalidateTest();
                          }}
                        />
                      </div>
                    )}

                    <label className="flex min-w-0 flex-col gap-1">
                      <span className="text-[11px] font-medium text-muted">
                        {t("settings:customProvider.modelCatalogUrlLabel")}
                      </span>
                      <Input
                        variant="compact"
                        aria-label={t("settings:customProvider.modelCatalogUrlLabel")}
                        placeholder={derivedCatalogUrl || "https://api.example.com/v1/models"}
                        value={modelCatalogUrl}
                        onValueChange={(next) => {
                          setModelCatalogUrl(next);
                          invalidateTest();
                        }}
                        disabled={locked}
                      />
                      {catalogUrlInvalid && (
                        <span className="text-[11px]/4 text-danger-text-600">
                          {t("settings:customProvider.modelCatalogUrlInvalid")}
                        </span>
                      )}
                    </label>

                    <div className="flex flex-col gap-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-medium text-muted">
                          {t("settings:customProvider.headersLabel")}
                        </span>
                        <Button
                          variant="ghost-muted"
                          size="compact"
                          disabled={locked}
                          onClick={addHeaderRow}
                        >
                          <Plus size={13} aria-hidden="true" />
                          {t("settings:customProvider.addHeader")}
                        </Button>
                      </div>
                      {headers.map((row) => {
                        const valuePlaceholder = row.preserveExisting
                          ? row.maskedValue
                            ? t("settings:customProvider.headerSecretPreserved", {
                                preview: row.maskedValue,
                              })
                            : t("settings:customProvider.headerSecretPreservedPlain")
                          : t("settings:customProvider.headerValuePlaceholder");
                        return (
                          <div key={row.rowId} className="flex items-center gap-1.5">
                            <div className="w-40 shrink-0">
                              <Input
                                variant="compact"
                                aria-label={t("settings:customProvider.headerNameLabel")}
                                placeholder={t("settings:customProvider.headerNamePlaceholder")}
                                value={row.name}
                                onValueChange={(next) => {
                                  updateHeaderRow(row.rowId, { name: next });
                                  invalidateTest();
                                }}
                                disabled={locked}
                              />
                            </div>
                            <div className="min-w-0 flex-1">
                              <Input
                                variant="compact"
                                type="text"
                                autoComplete="off"
                                aria-label={t("settings:customProvider.headerValueLabel")}
                                placeholder={valuePlaceholder}
                                value={row.value}
                                onValueChange={(next) => {
                                  updateHeaderRow(row.rowId, { value: next });
                                  invalidateTest();
                                }}
                                disabled={locked}
                              />
                            </div>
                            <Button
                              variant="ghost-muted"
                              size="icon-xs"
                              aria-label={t("settings:customProvider.removeHeader")}
                              disabled={locked}
                              onClick={() => {
                                removeHeaderRow(row.rowId);
                                invalidateTest();
                              }}
                            >
                              <X size={13} aria-hidden="true" />
                            </Button>
                          </div>
                        );
                      })}
                      {!headerValidation.ok && (
                        <span className="text-[11px]/4 text-danger-text-600">
                          {renderMessage(headerValidation.error)}
                        </span>
                      )}
                    </div>
                  </section>
                </div>
              </CollapsibleContent>
            </Collapsible>
          </div>
        </ScrollArea>

        {error && <Alert size="compact">{renderMessage(error)}</Alert>}

        <p className="shrink-0 text-[11px]/4 text-muted">
          {t("settings:loginDialog.credentialsAreSavedOnlyOnThisComputer")}
        </p>

        <DialogFooter>
          <Button variant="ghost-muted" size="compact" disabled={saving} onClick={handleClose}>
            {t("settings:customProvider.cancel")}
          </Button>
          <Button size="compact" type="submit" disabled={locked || !canSubmit}>
            {saving && <Spinner size="xs" />}
            {saving ? t("settings:customProvider.saving") : t("settings:customProvider.save")}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  );
}
