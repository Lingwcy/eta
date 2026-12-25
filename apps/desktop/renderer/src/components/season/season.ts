import type { Season, SeasonalTheme } from "../../../../src/appearance.ts";

const southern =
  /^(Australia|Antarctica)\/|^Pacific\/(Auckland|Chatham|Fiji)|^America\/(Argentina|Sao_Paulo|Santiago|Montevideo|Asuncion)|^Africa\/(Johannesburg|Harare|Maputo|Windhoek)/;
const seasons = ["winter", "spring", "summer", "autumn"] as const;

/** Meteorological seasons, turned around for time zones south of the equator. */
export function seasonOf(date: Date, timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone) {
  const quarter = Math.floor(((date.getMonth() + 1) % 12) / 3);
  return seasons[(quarter + (southern.test(timeZone) ? 2 : 0)) % 4]!;
}

/** Nothing shows until the preference is known, so turning the scene off never flashes it. */
export function resolveSeason(
  preference: SeasonalTheme | undefined,
  loaded: boolean,
): Season | undefined {
  if (!loaded || preference === "off") return undefined;
  return !preference || preference === "auto" ? seasonOf(new Date()) : preference;
}
