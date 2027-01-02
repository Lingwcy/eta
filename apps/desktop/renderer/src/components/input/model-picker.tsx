import { useTranslation } from "react-i18next";
import { t } from "@/i18n";
import { useRef, useState } from "react";
import { Popover } from "@base-ui/react/popover";
import { Button as BaseButton } from "@base-ui/react/button";
import { Brain, ChevronDown, ChevronRight, Gauge, Grid2X2, Search, Check, X } from "lucide-react";
import type { ThinkingLevel } from "@eta/core/agent/protocol";
import type { QuotaConnection } from "@eta/core/shared/subscription-quota";
import { isExternalHarnessProvider } from "@eta/harness/types";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { cn } from "@/lib/utils";
import type { InputModel, InputProvider } from "./types";
import { resolveThinkingLevel, thinkingOptions } from "./model-thinking";
import {
  ETA_HARNESS_CATEGORY_ID,
  modelPickerCategoryForProvider,
  modelPickerProviderName,
  modelPickerProviders,
  visiblePickerModels,
} from "./model-picker-options";
import { HarnessUsagePanel } from "./harness-usage-panel";
import { ProviderMark } from "./provider-mark";
import { ThinkingLevelControl } from "./thinking-level-control";

export function ModelPicker({
  model,
  selection,
  models,
  recentModels = [],
  providers = [],
  quotaConnections = [],
  thinkingLevel = "off",
  showThinking = true,
  responsive = false,
  defaultOption,
  placeholder = t("chat:modelPicker.chooseAModel"),
  side = "top",
  disabled,
  onChange,
  onSettings,
}: {
  model?: InputModel;
  selection?: {
    models: readonly { provider: string; modelId: string }[];
    label?: string;
    onChange: (models: readonly { provider: string; modelId: string }[]) => void;
  };
  models: readonly InputModel[];
  recentModels?: readonly { provider: string; modelId: string }[];
  providers?: readonly InputProvider[];
  quotaConnections?: readonly QuotaConnection[];
  thinkingLevel?: ThinkingLevel;
  showThinking?: boolean;
  responsive?: boolean;
  defaultOption?: { label: string; selected: boolean; onSelect: () => void };
  placeholder?: string;
  side?: "top" | "bottom";
  disabled: boolean;
  onChange?: (model: InputModel, level: ThinkingLevel) => void;
  onSettings?: () => void;
}) {
  useTranslation();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [usageOpen, setUsageOpen] = useState(false);
  const [providerId, setProviderId] = useState<string | null>(
    model ? modelPickerCategoryForProvider(model.provider) : null,
  );
  const searchInput = useRef<HTMLInputElement>(null);
  const availableProviders = modelPickerProviders(models, providers);
  const activeProvider = availableProviders.some((provider) => provider.id === providerId)
    ? providerId
    : null;
  const activeQuotaConnection =
    activeProvider && isExternalHarnessProvider(activeProvider) && !query.trim()
      ? quotaConnections.find((entry) => entry.providerId === activeProvider)
      : undefined;
  const showingUsage = Boolean(usageOpen && activeQuotaConnection);
  const visible = visiblePickerModels(models, providers, activeProvider, query);
  const recent =
    !selection && !query.trim() && activeProvider === null
      ? recentModels.flatMap((item) => {
          const found = visible.find(
            (entry) => entry.provider === item.provider && entry.id === item.modelId,
          );
          return found ? [found] : [];
        })
      : [];
  const ordered = [...recent, ...visible.filter((entry) => !recent.includes(entry))];
  const level = resolveThinkingLevel(model, thinkingLevel);
  const thinkingLabel =
    !selection && showThinking && model?.thinkingLevels.some((value) => value !== "off")
      ? thinkingOptions().find((option) => option.value === level)?.label
      : undefined;
  return (
    <Popover.Root
      open={open}
      onOpenChange={(next, details) => {
        // Saving temporarily disables the focused model row; that should not dismiss the picker.
        if (!next && details.reason === "focus-out") {
          details.cancel();
          return;
        }
        setOpen(next);
        setQuery("");
        setUsageOpen(false);
        if (next)
          setProviderId(
            recentModels.length
              ? null
              : model
                ? modelPickerCategoryForProvider(model.provider)
                : null,
          );
      }}
    >
      <Popover.Trigger
        disabled={disabled}
        aria-label={
          selection
            ? t("chat:modelPicker.chooseEnabledModels")
            : showThinking
              ? t("chat:modelPicker.chooseAModelAndThinkingLevel")
              : t("chat:modelPicker.chooseAModel")
        }
        title={model ? `${model.provider}/${model.id}` : placeholder}
        className={cn(
          "inline-flex h-8 min-w-0 cursor-pointer items-center justify-center rounded-full bg-transparent text-[13px] font-normal text-strong outline-none transition-colors duration-(--eta-duration-fast) hover:bg-contrast/[0.06] focus-visible:ring-2 focus-visible:ring-focus-ring-400 focus-visible:ring-offset-2 disabled:cursor-default [&_svg]:shrink-0",
          open && "bg-contrast/[0.07] text-heading",
          responsive
            ? "w-8 gap-0 px-0 @min-[520px]/composer:w-auto @min-[520px]/composer:gap-1.5 @min-[520px]/composer:px-2.5"
            : "gap-1.5 px-2.5",
        )}
      >
        {(model || responsive) && (
          <span aria-hidden="true" className="size-[18px] shrink-0">
            {model ? <ProviderMark id={model.provider} modelId={model.id} /> : <Brain size={18} />}
          </span>
        )}
        <span
          className={cn(
            "min-w-0 truncate",
            responsive
              ? "hidden max-w-[100px] @min-[520px]/composer:inline @min-[680px]/composer:max-w-[220px]"
              : "max-w-[72px] min-[701px]:max-w-[150px] min-[901px]:max-w-[220px]",
          )}
        >
          {selection?.label ??
            model?.name ??
            (defaultOption?.selected ? defaultOption.label : placeholder)}
        </span>
        {thinkingLabel && (
          <span
            className={cn(
              "shrink-0 text-subtle",
              responsive && "hidden max-w-12 truncate @min-[520px]/composer:inline",
            )}
          >
            {thinkingLabel}
          </span>
        )}
        <span
          className={cn("inline-flex", responsive && "hidden @min-[520px]/composer:inline-flex")}
        >
          <ChevronDown
            size={13.5}
            aria-hidden="true"
            className={cn(
              "transition-transform duration-(--eta-duration-normal) ease-(--eta-ease-out) motion-reduce:transition-none",
              open && "rotate-180",
            )}
          />
        </span>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner side={side} align="end" sideOffset={8} className="z-50">
          <Popover.Popup
            aria-label={t("chat:modelPicker.availableModels")}
            initialFocus={searchInput}
            className="flex max-h-[min(300px,var(--available-height),calc(100dvh-32px))] w-[360px] max-w-[calc(100vw-32px)] origin-(--transform-origin) overflow-hidden rounded-[14px] bg-raised/94 p-1 ring-1 ring-contrast/[0.08] shadow-popup backdrop-blur-xl outline-none transition-[opacity,scale,translate] duration-(--eta-duration-normal) ease-(--eta-ease-out) motion-safe:data-starting-style:translate-y-1 motion-safe:data-starting-style:scale-[0.97] data-starting-style:opacity-0 data-ending-style:duration-(--eta-duration-exit) data-ending-style:ease-(--eta-ease-in) motion-safe:data-ending-style:scale-[0.97] data-ending-style:opacity-0 motion-reduce:duration-(--eta-duration-fast)"
          >
            <nav
              aria-label={t("chat:modelPicker.modelProviders")}
              className="w-10 shrink-0 overflow-y-auto rounded-[10px] bg-contrast/[0.035] p-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
            >
              <BaseButton
                aria-label={t("chat:modelPicker.allModels")}
                aria-pressed={activeProvider === null || Boolean(query.trim())}
                title={t("chat:modelPicker.allModels")}
                onClick={() => {
                  setProviderId(null);
                  setQuery("");
                  setUsageOpen(false);
                }}
                className={cn(
                  "mb-0.5 flex size-8 cursor-pointer items-center justify-center rounded-[7px] text-subtle outline-none transition-[background-color,color,box-shadow] duration-(--eta-duration-fast) hover:bg-contrast/[0.05] hover:text-heading focus-visible:ring-2 focus-visible:ring-focus-ring-400",
                  (activeProvider === null || query.trim()) &&
                    "bg-surface text-heading shadow-xs ring-1 ring-contrast/[0.06] hover:bg-surface dark:bg-contrast/14 dark:ring-contrast/[0.09] dark:hover:bg-contrast/14",
                )}
              >
                <Grid2X2 size={15.5} aria-hidden="true" />
              </BaseButton>
              {availableProviders.map((provider) => (
                <BaseButton
                  key={provider.id}
                  aria-label={provider.name}
                  aria-pressed={activeProvider === provider.id && !query.trim()}
                  title={provider.name}
                  onClick={() => {
                    setProviderId(provider.id);
                    setQuery("");
                    setUsageOpen(false);
                  }}
                  className={cn(
                    "mb-0.5 flex size-8 cursor-pointer items-center justify-center rounded-[7px] text-subtle outline-none transition-[background-color,color,box-shadow] duration-(--eta-duration-fast) hover:bg-contrast/[0.05] focus-visible:ring-2 focus-visible:ring-focus-ring-400",
                    activeProvider === provider.id &&
                      !query.trim() &&
                      "bg-surface text-heading shadow-xs ring-1 ring-contrast/[0.06] hover:bg-surface dark:bg-contrast/14 dark:ring-contrast/[0.09] dark:hover:bg-contrast/14",
                  )}
                >
                  <span aria-hidden="true" className="size-[18px]">
                    <ProviderMark id={provider.id} />
                  </span>
                </BaseButton>
              ))}
            </nav>
            {showingUsage && activeQuotaConnection ? (
              <HarnessUsagePanel
                providerId={activeQuotaConnection.providerId}
                connectionId={activeQuotaConnection.connectionId}
                onBack={() => setUsageOpen(false)}
              />
            ) : (
              <div className="flex min-w-0 flex-1 flex-col pl-1.5">
                <div className="mb-1 flex h-7 shrink-0 items-center gap-1.5 rounded-[7px] bg-contrast/[0.045] pr-1 pl-2 transition-[background-color,box-shadow] duration-(--eta-duration-fast) hover:bg-contrast/[0.065] focus-within:bg-surface focus-within:ring-1 focus-within:ring-contrast/[0.12]">
                  <Search size={13} aria-hidden="true" className="shrink-0 text-muted" />
                  <input
                    ref={searchInput}
                    type="search"
                    aria-label={t("chat:modelPicker.searchModelsOrProviders")}
                    placeholder={t("chat:modelPicker.quickSearch")}
                    value={query}
                    onChange={(event) => {
                      setQuery(event.target.value);
                      setUsageOpen(false);
                    }}
                    className="h-full w-full min-w-0 bg-transparent text-xs text-heading outline-none placeholder:text-subtle [&::-webkit-search-cancel-button]:hidden"
                  />
                  {query && (
                    <button
                      type="button"
                      aria-label={t("common:searchInput.clear")}
                      onClick={() => {
                        setQuery("");
                        searchInput.current?.focus();
                      }}
                      className="flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-[5px] text-muted outline-none transition-[color,background-color] duration-(--eta-duration-fast) hover:bg-contrast/[0.08] hover:text-heading focus-visible:ring-2 focus-visible:ring-focus-ring-400"
                    >
                      <X size={11.5} aria-hidden="true" />
                    </button>
                  )}
                </div>
                <ScrollArea gutter="overlay" className="min-h-0 flex-1">
                  <div className="space-y-0.5 pb-1">
                    {defaultOption && (
                      <BaseButton
                        aria-pressed={defaultOption.selected}
                        disabled={disabled}
                        onClick={() => {
                          defaultOption.onSelect();
                          setOpen(false);
                        }}
                        className={cn(
                          "flex min-h-[28px] w-full cursor-pointer items-center gap-2 rounded-[7px] py-1 pr-2 pl-1.5 text-left text-xs text-foreground outline-none transition-colors duration-(--eta-duration-fast) focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring-400 disabled:cursor-default",
                          defaultOption.selected
                            ? "bg-contrast/[0.07] font-medium text-heading"
                            : "hover:bg-contrast/[0.045]",
                        )}
                      >
                        <Grid2X2 size={15.5} aria-hidden="true" className="shrink-0 opacity-50" />
                        <span className="min-w-0 flex-1 truncate">{defaultOption.label}</span>
                        {defaultOption.selected && (
                          <Check size={13.5} aria-hidden="true" className="shrink-0 text-heading" />
                        )}
                      </BaseButton>
                    )}
                    {ordered.map((entry, index) => {
                      const selected = selection
                        ? selection.models.some(
                            (model) =>
                              model.provider === entry.provider && model.modelId === entry.id,
                          )
                        : entry.provider === model?.provider && entry.id === model.id;
                      const showThinkingControl =
                        !selection &&
                        showThinking &&
                        selected &&
                        entry.thinkingLevels.some((value) => value !== "off");
                      const providerName = modelPickerProviderName(entry.provider, providers);
                      return (
                        <div key={JSON.stringify([entry.provider, entry.id])}>
                          {recent.length > 0 && (index === 0 || index === recent.length) && (
                            <p className="px-1.5 pt-1.5 pb-0.5 text-[11px] font-medium text-muted">
                              {index === 0
                                ? t("chat:modelPicker.recentModels")
                                : t("chat:modelPicker.models")}
                            </p>
                          )}
                          <div
                            className={cn(
                              "flex min-h-[28px] items-center gap-1 rounded-[7px] transition-colors duration-(--eta-duration-fast)",
                              selected ? "bg-contrast/[0.07]" : "hover:bg-contrast/[0.045]",
                            )}
                          >
                            <BaseButton
                              aria-pressed={selected}
                              disabled={disabled || (!onChange && !selection)}
                              title={`${entry.provider}/${entry.id}`}
                              onClick={() => {
                                if (selection)
                                  selection.onChange(
                                    selected
                                      ? selection.models.filter(
                                          (model) =>
                                            model.provider !== entry.provider ||
                                            model.modelId !== entry.id,
                                        )
                                      : [
                                          ...selection.models,
                                          { provider: entry.provider, modelId: entry.id },
                                        ],
                                  );
                                else {
                                  onChange?.(entry, resolveThinkingLevel(entry, thinkingLevel));
                                  if (!showThinking) setOpen(false);
                                }
                              }}
                              className={cn(
                                "flex min-h-[28px] min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-[7px] py-1 pl-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring-400 disabled:cursor-default",
                                showThinkingControl ? "pr-1" : "pr-2",
                              )}
                            >
                              <span aria-hidden="true" className="size-4 shrink-0">
                                <ProviderMark id={entry.provider} modelId={entry.id} />
                              </span>
                              <span
                                className={cn(
                                  "min-w-0 flex-1 truncate text-xs",
                                  selected ? "font-medium text-heading" : "text-foreground",
                                )}
                              >
                                {entry.name}
                                {(query.trim() ||
                                  activeProvider === null ||
                                  activeProvider === ETA_HARNESS_CATEGORY_ID) && (
                                  <span className="ml-1.5 font-normal text-subtle">
                                    {providerName}
                                  </span>
                                )}
                              </span>
                              {selection ? (
                                <span
                                  aria-hidden="true"
                                  className={cn(
                                    "flex size-3.5 shrink-0 items-center justify-center rounded-[4px] ring-1 ring-contrast/20 transition-colors duration-(--eta-duration-fast)",
                                    selected && "bg-solid ring-transparent",
                                  )}
                                >
                                  {selected && <Check size={10} className="text-on-solid" />}
                                </span>
                              ) : (
                                selected &&
                                !showThinkingControl && (
                                  <Check
                                    size={13.5}
                                    aria-hidden="true"
                                    className="shrink-0 text-heading"
                                  />
                                )
                              )}
                            </BaseButton>
                            {showThinkingControl && (
                              <div className="flex shrink-0 items-center gap-1.5 pr-2">
                                <ThinkingLevelControl
                                  key={`${entry.provider}/${entry.id}`}
                                  level={level}
                                  levels={entry.thinkingLevels}
                                  disabled={disabled || (!onChange && !selection)}
                                  onChange={(next) => onChange?.(entry, next)}
                                />
                                <Check
                                  size={13.5}
                                  aria-hidden="true"
                                  className="shrink-0 text-heading"
                                />
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })}
                    {!visible.length && (
                      <p className="px-3 py-10 text-center text-xs text-subtle">
                        {models.length
                          ? t("chat:modelPicker.noMatchingModels")
                          : t("chat:modelPicker.connectAModelProviderFirst")}
                      </p>
                    )}
                  </div>
                </ScrollArea>
                {activeQuotaConnection && (
                  <div className="mt-1 shrink-0">
                    <BaseButton
                      onClick={() => setUsageOpen(true)}
                      className="flex h-7 w-full cursor-pointer items-center gap-2 rounded-[7px] bg-contrast/[0.035] px-2 text-left text-xs text-foreground outline-none transition-colors duration-(--eta-duration-fast) hover:bg-contrast/[0.07] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring-400"
                    >
                      <Gauge size={13.5} aria-hidden="true" className="shrink-0 text-subtle" />
                      <span className="min-w-0 flex-1 truncate">
                        {t("chat:modelPicker.viewUsage")}
                      </span>
                      <ChevronRight size={13} aria-hidden="true" className="shrink-0 text-subtle" />
                    </BaseButton>
                  </div>
                )}
                {!models.length && (
                  <div className="flex justify-center p-2">
                    <Button
                      variant="secondary"
                      size="compact"
                      disabled={!onSettings}
                      onClick={() => {
                        setOpen(false);
                        onSettings?.();
                      }}
                    >
                      {t("chat:modelPicker.connectAModelProvider")}
                    </Button>
                  </div>
                )}
              </div>
            )}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
