import {
  AUTODL_GPU_SPECS,
  COLAB_GPU_VARIANTS,
  COLAB_TPU_VARIANTS,
  COMPUTE_PROVIDER_CAPABILITIES,
  RUNPOD_GPU_OPTIONS,
  VAST_GPU_OPTIONS,
  type ComputeGpuOption,
  type ComputeProviderCapabilities,
  type ComputeProviderId,
} from "@eta/compute/types";
import { providerLogoUrl } from "@/components/settings/authentication/provider-logo-assets";
import { cn } from "@/lib/utils";

export interface ComputePlatform {
  id: ComputeProviderId;
  name: string;
  badge: string;
  badgeClass: string;
  logo?: string;
  capabilities: ComputeProviderCapabilities;
  hardwareOptions: readonly ComputeGpuOption[];
}

/** Display metadata and launch catalogs for every platform with a registered adapter. */
const platforms: Record<ComputeProviderId, ComputePlatform> = {
  colab: {
    id: "colab",
    name: "Google Colab",
    badge: "C",
    badgeClass: "bg-[#E8710A] text-white",
    logo: providerLogoUrl("colab"),
    capabilities: COMPUTE_PROVIDER_CAPABILITIES.colab,
    hardwareOptions: [
      { value: "cpu", label: "CPU" },
      ...COLAB_GPU_VARIANTS.map((gpu) => ({ value: gpu, label: gpu })),
      ...COLAB_TPU_VARIANTS.map((tpu) => ({ value: tpu, label: `TPU ${tpu}` })),
    ],
  },
  autodl: {
    id: "autodl",
    name: "AutoDL",
    badge: "AD",
    badgeClass: "bg-[#2563EB] text-white",
    capabilities: COMPUTE_PROVIDER_CAPABILITIES.autodl,
    hardwareOptions: AUTODL_GPU_SPECS,
  },
  runpod: {
    id: "runpod",
    name: "RunPod",
    badge: "RP",
    badgeClass: "bg-[#6D28D9] text-white",
    capabilities: COMPUTE_PROVIDER_CAPABILITIES.runpod,
    hardwareOptions: RUNPOD_GPU_OPTIONS,
  },
  vast: {
    id: "vast",
    name: "Vast.ai",
    badge: "V",
    badgeClass: "bg-[#0D9488] text-white",
    capabilities: COMPUTE_PROVIDER_CAPABILITIES.vast,
    hardwareOptions: VAST_GPU_OPTIONS,
  },
};

export const computePlatforms: readonly ComputePlatform[] = Object.values(platforms);

export function computePlatform(id: ComputeProviderId): ComputePlatform {
  return platforms[id];
}

/** Small brand mark that identifies which platform an account belongs to. */
export function PlatformIcon({
  provider,
  dimmed = false,
}: {
  provider: ComputeProviderId;
  dimmed?: boolean;
}) {
  const platform = computePlatform(provider);
  return platform.logo ? (
    <img
      src={platform.logo}
      alt={platform.name}
      title={platform.name}
      draggable={false}
      className={cn("size-4 shrink-0 object-contain", dimmed && "opacity-40 grayscale")}
    />
  ) : (
    <span
      role="img"
      aria-label={platform.name}
      title={platform.name}
      className={cn(
        "grid size-4 shrink-0 place-items-center rounded-[4px] text-[8px] leading-none font-bold tracking-tight",
        platform.badgeClass,
        dimmed && "opacity-40 grayscale",
      )}
    >
      {platform.badge}
    </span>
  );
}
