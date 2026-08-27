// WMO 4677 weather codes, as emitted by Open-Meteo, mapped to a stable text enum.
//
// The numeric code is what a watch face should switch on: it is compact and it will not
// change. The text is for humans, logs and API docs. We deliberately do NOT collapse the
// codes into our own scheme — passing WMO through means a customer can always recover the
// original meaning.
const CODES: Record<number, string> = {
  0: "clear",
  1: "mainly_clear", 2: "partly_cloudy", 3: "overcast",
  45: "fog", 48: "depositing_rime_fog",
  51: "drizzle_light", 53: "drizzle_moderate", 55: "drizzle_dense",
  56: "freezing_drizzle_light", 57: "freezing_drizzle_dense",
  61: "rain_slight", 63: "rain_moderate", 65: "rain_heavy",
  66: "freezing_rain_light", 67: "freezing_rain_heavy",
  71: "snow_slight", 73: "snow_moderate", 75: "snow_heavy", 77: "snow_grains",
  80: "rain_showers_slight", 81: "rain_showers_moderate", 82: "rain_showers_violent",
  85: "snow_showers_slight", 86: "snow_showers_heavy",
  95: "thunderstorm", 96: "thunderstorm_hail_slight", 99: "thunderstorm_hail_heavy",
};

export function conditionText(code: number | null | undefined): string | null {
  if (code === null || code === undefined) return null;
  return CODES[code] ?? "unknown";
}
