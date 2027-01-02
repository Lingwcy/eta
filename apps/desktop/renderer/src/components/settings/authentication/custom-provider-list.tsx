import { useTranslation } from "react-i18next";
import { t } from "@/i18n";
import { Check, RefreshCw, SlidersHorizontal, Trash2 } from "lucide-react";
import type {
  CustomProviderSummary,
  CustomProviderWireApi,
} from "@eta/core/shared/custom-providers";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Tooltip } from "@/components/ui/tooltip";
import { ProviderLogo } from "./provider-logo";

export function wireApiLabel(wireApi: CustomProviderWireApi): string {
  return t(`settings:customProvider.wireApi.${wireApi}`);
}

export function wireApiShortLabel(wireApi: CustomProviderWireApi): string {
  return t(`settings:customProvider.wireApiShort.${wireApi}`);
}

function hostFromBaseUrl(baseUrl: string): string {
  try {
    return new URL(baseUrl).host || baseUrl;
  } catch {
    return baseUrl;
  }
}

export function matchesCustomProviderQuery(
  provider: CustomProviderSummary,
  search: string,
): boolean {
  if (!search) return true;
  return `${provider.name} ${provider.id} ${provider.baseUrl} ${provider.wireApi} ${wireApiLabel(provider.wireApi)} custom 自定义`
    .toLocaleLowerCase()
    .includes(search);
}

export function matchesCustomEmptyQuery(search: string): boolean {
  if (!search) return true;
  return "custom provider third-party relay api openai anthropic gemini responses completions 自定义 中转 第三方"
    .toLocaleLowerCase()
    .includes(search);
}

export function CustomProviderList({
  providers,
  totalCount,
  search,
  busy,
  refreshingId,
  onAdd,
  onEdit,
  onRefresh,
  onDelete,
}: {
  providers: readonly CustomProviderSummary[];
  totalCount: number;
  search: string;
  busy: boolean;
  refreshingId: string | null;
  onAdd: () => void;
  onEdit: (provider: CustomProviderSummary) => void;
  onRefresh: (id: string) => void;
  onDelete: (provider: CustomProviderSummary) => void;
}) {
  useTranslation();

  if (totalCount === 0) {
    if (!matchesCustomEmptyQuery(search)) return null;
    return (
      <div className="mb-4">
        <Card>
          <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2.5 py-2.5 min-[901px]:flex-nowrap">
            <div className="flex min-w-0 flex-1 items-center gap-3">
              <div className="grid size-9 shrink-0 place-items-center rounded-[10px] bg-contrast/[0.045] text-subtle">
                <SlidersHorizontal size={16} aria-hidden="true" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <h3 className="min-w-0 text-[13px] font-medium break-words text-heading">
                    {t("settings:customProvider.title")}
                  </h3>
                </div>
                <p className="mt-0.5 text-xs/4 break-words text-subtle">
                  {t("settings:customProvider.emptyDescription")}
                </p>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <Button variant="secondary" size="compact" disabled={busy} onClick={onAdd}>
                {t("settings:customProvider.configure")}
              </Button>
            </div>
          </div>
        </Card>
      </div>
    );
  }

  if (!providers.length) return null;

  return (
    <section className="mb-6">
      <h3 className="mb-1.5 px-1 text-[11px] font-medium text-muted">
        {t("settings:customProvider.sectionTitle")}
      </h3>
      <Card>
        {providers.map((provider) => {
          const isRefreshing = refreshingId === provider.id;
          const rowBusy = busy || isRefreshing;
          const host = hostFromBaseUrl(provider.baseUrl);
          const connected = provider.availableModelCount > 0;
          const needsAttention = !connected && Boolean(provider.lastDiscoveryError);
          return (
            <div
              key={provider.id}
              className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2.5 py-2.5 min-[901px]:flex-nowrap"
            >
              <div className="flex min-w-0 flex-1 items-center gap-3">
                <ProviderLogo id={provider.id} name={provider.name} />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <h4 className="min-w-0 text-[13px] font-medium break-words text-heading">
                      {provider.name}
                    </h4>
                    {connected ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-success-tint-50 px-1.5 py-px text-[10px] font-medium text-success-text-700">
                        <Check size={10} aria-hidden="true" />
                        {t("settings:providerList.connected")}
                      </span>
                    ) : needsAttention ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-warning-tint-50 px-1.5 py-px text-[10px] font-medium text-warning-text-900">
                        {t("settings:customProvider.attention")}
                      </span>
                    ) : null}
                  </div>
                  <p className="mt-0.5 text-xs/4 break-words text-subtle">
                    <span>
                      {wireApiShortLabel(provider.wireApi)} · {host} ·{" "}
                      {t("settings:providerList.availableModels", {
                        count: provider.availableModelCount,
                      })}
                    </span>
                    {provider.lastDiscoveryError && (
                      <>
                        <span> · </span>
                        <span className="text-danger-text-600">{provider.lastDiscoveryError}</span>
                      </>
                    )}
                  </p>
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <Tooltip content={t("settings:customProvider.refreshModels")}>
                  <Button
                    variant="ghost-muted"
                    size="icon-xs"
                    aria-label={t("settings:customProvider.refreshProviderModels", {
                      name: provider.name,
                    })}
                    disabled={rowBusy}
                    onClick={() => onRefresh(provider.id)}
                  >
                    <RefreshCw
                      size={13.5}
                      aria-hidden="true"
                      className={isRefreshing ? "motion-safe:animate-spin" : undefined}
                    />
                  </Button>
                </Tooltip>
                <Tooltip content={t("settings:customProvider.delete")}>
                  <Button
                    variant="ghost-muted"
                    size="icon-xs"
                    aria-label={t("settings:customProvider.deleteProvider", {
                      name: provider.name,
                    })}
                    disabled={rowBusy}
                    onClick={() => onDelete(provider)}
                  >
                    <Trash2 size={13.5} aria-hidden="true" />
                  </Button>
                </Tooltip>
                <Button
                  variant="secondary"
                  size="compact"
                  disabled={rowBusy}
                  onClick={() => onEdit(provider)}
                >
                  {t("settings:providerList.updateConfiguration")}
                </Button>
              </div>
            </div>
          );
        })}
      </Card>
    </section>
  );
}
