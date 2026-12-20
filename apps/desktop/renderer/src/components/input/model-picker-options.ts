import {
  EXTERNAL_HARNESS_IDS,
  EXTERNAL_HARNESS_LABELS,
  isExternalHarnessProvider,
} from "@eta/harness/types";
import type { InputModel, InputProvider } from "./types";

export const ETA_HARNESS_CATEGORY_ID = "eta";

/** Map a model's underlying provider ID to its top-level harness category in the picker rail. */
export function modelPickerCategoryForProvider(providerId: string): string {
  return isExternalHarnessProvider(providerId) ? providerId : ETA_HARNESS_CATEGORY_ID;
}

/** Human-readable provider label for individual model rows and search indexing. */
export function modelPickerProviderName(
  providerId: string,
  providers: readonly InputProvider[],
): string {
  if (isExternalHarnessProvider(providerId)) return EXTERNAL_HARNESS_LABELS[providerId];
  return (
    providers.find((provider) => provider.id === providerId)?.name ??
    (providerId === "magpie" ? "Magpie" : providerId)
  );
}

/**
 * Group models in the left filter rail by harness:
 * - All built-in / API-key / OAuth / Magpie providers consolidate under "Eta".
 * - Each detected local native harness (Antigravity, Codex, Pi) gets its own category.
 */
export function modelPickerProviders(
  models: readonly InputModel[],
  _providers: readonly InputProvider[] = [],
) {
  const categories: { id: string; name: string }[] = [];
  if (models.some((model) => !isExternalHarnessProvider(model.provider))) {
    categories.push({ id: ETA_HARNESS_CATEGORY_ID, name: "Eta" });
  }
  for (const harnessId of EXTERNAL_HARNESS_IDS) {
    if (models.some((model) => model.provider === harnessId)) {
      categories.push({ id: harnessId, name: EXTERNAL_HARNESS_LABELS[harnessId] });
    }
  }
  return categories;
}

/** Search spans all harnesses and providers; clearing it returns to the selected harness filter. */
export function visiblePickerModels(
  models: readonly InputModel[],
  providers: readonly InputProvider[],
  categoryId: string | null,
  query: string,
) {
  const search = query.trim().toLocaleLowerCase();
  return models.filter((model) => {
    if (search) {
      const category = modelPickerCategoryForProvider(model.provider);
      const providerName = modelPickerProviderName(model.provider, providers);
      return `${model.name} ${model.id} ${model.provider} ${providerName} ${category}`
        .toLocaleLowerCase()
        .includes(search);
    }
    if (categoryId === null) return true;
    if (categoryId === ETA_HARNESS_CATEGORY_ID) return !isExternalHarnessProvider(model.provider);
    return model.provider === categoryId;
  });
}
