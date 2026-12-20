import type { ComputeProviderId } from "@eta/compute/types";
import { providerLogoUrl } from "@/components/settings/authentication/provider-logo-assets";
import { cn } from "@/lib/utils";

export interface ComputePlatform {
  id: ComputeProviderId;
  name: string;
  logo?: string;
}

/** Display metadata for every platform the compute package has an adapter for. */
const platforms: Record<ComputeProviderId, ComputePlatform> = {
  colab: { id: "colab", name: "Google Colab", logo: providerLogoUrl("colab") },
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
      className="grid size-4 shrink-0 place-items-center rounded bg-surface-subtle text-[9px] font-semibold text-subtle"
    >
      {platform.name.slice(0, 1)}
    </span>
  );
}
