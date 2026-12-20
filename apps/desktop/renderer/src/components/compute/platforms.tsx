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
  logo?: string;
  /** Round corners when the official asset is a full-bleed square tile (e.g. RunPod, Vast.ai). */
  roundedLogo?: boolean;
  capabilities: ComputeProviderCapabilities;
  hardwareOptions: readonly ComputeGpuOption[];
}

/** Display metadata and launch catalogs for every platform with a registered adapter. */
const platforms: Record<ComputeProviderId, ComputePlatform> = {
  colab: {
    id: "colab",
    name: "Google Colab",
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
    logo: providerLogoUrl("autodl"),
    capabilities: COMPUTE_PROVIDER_CAPABILITIES.autodl,
    hardwareOptions: AUTODL_GPU_SPECS,
  },
  runpod: {
    id: "runpod",
    name: "RunPod",
    logo: providerLogoUrl("runpod"),
    roundedLogo: true,
    capabilities: COMPUTE_PROVIDER_CAPABILITIES.runpod,
    hardwareOptions: RUNPOD_GPU_OPTIONS,
  },
  vast: {
    id: "vast",
    name: "Vast.ai",
    logo: providerLogoUrl("vast"),
    roundedLogo: true,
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
      className={cn(
        "size-4 shrink-0 object-contain",
        platform.roundedLogo && "rounded-[4px]",
        dimmed && "opacity-40 grayscale",
      )}
    />
  ) : (
    <span
      role="img"
      aria-label={platform.name}
      title={platform.name}
      className="grid size-4 shrink-0 place-items-center rounded-[4px] bg-surface-subtle text-[9px] font-semibold text-subtle"
    >
      {platform.name.slice(0, 1)}
    </span>
  );
}
