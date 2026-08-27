import { getCached, withSingleFlight } from "@/lib/cache";
import { snapToTileCoords, snapToTile } from "./geo";

// Adapter for Open-Meteo's forecast and marine endpoints.
//
// The base URLs are env-driven on purpose. Stage 1 points at Open-Meteo's hosted service,
// whose free tier permits non-commercial use — which is exactly what personal use is. The
// commercial cutover (Stage 3) is then a change to these two variables and nothing else:
// the self-hosted open-meteo container speaks the identical API. Keeping that swap to
// config is the whole reason this file exists as a boundary.

const FORECAST_BASE = process.env.OPEN_METEO_FORECAST_URL ?? "https://api.open-meteo.com/v1/forecast";
const MARINE_BASE = process.env.OPEN_METEO_MARINE_URL ?? "https://marine-api.open-meteo.com/v1/marine";

const UPSTREAM_TIMEOUT_MS = 8_000;

export class UpstreamError extends Error {
  constructor(readonly upstream: string, message: string) {
    super(message);
    this.name = "UpstreamError";
  }
}

async function getJson<T>(url: string, upstream: string): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { "user-agent": "marine-api (+https://github.com/GillyBeenz)" },
      // We do our own caching in Upstash keyed to the model cycle; Next's fetch cache
      // would layer a second, wall-clock-based policy on top and confuse staleness.
      cache: "no-store",
    });
    if (!res.ok) throw new UpstreamError(upstream, `HTTP ${res.status}`);
    return (await res.json()) as T;
  } catch (err) {
    if (err instanceof UpstreamError) throw err;
    const reason = err instanceof Error && err.name === "AbortError" ? "timeout" : String(err);
    throw new UpstreamError(upstream, reason);
  } finally {
    clearTimeout(timer);
  }
}

const HOURLY_VARS = [
  "temperature_2m", "relative_humidity_2m", "apparent_temperature", "precipitation",
  "precipitation_probability", "weather_code", "cloud_cover", "pressure_msl",
  "wind_speed_10m", "wind_direction_10m", "wind_gusts_10m",
].join(",");

const CURRENT_VARS = [
  "temperature_2m", "relative_humidity_2m", "apparent_temperature", "precipitation",
  "weather_code", "cloud_cover", "pressure_msl", "is_day",
  "wind_speed_10m", "wind_direction_10m", "wind_gusts_10m",
].join(",");

const MARINE_VARS = [
  "wave_height", "wave_direction", "wave_period",
  "wind_wave_height", "wind_wave_direction", "wind_wave_period",
  "swell_wave_height", "swell_wave_direction", "swell_wave_period",
  "sea_surface_temperature",
].join(",");

export type ForecastRaw = {
  elevation?: number;
  current?: Record<string, number | string | null>;
  hourly?: Record<string, Array<number | null> | string[]>;
};

export type MarineRaw = {
  hourly?: Record<string, Array<number | null> | string[]>;
};

// Weather models publish on fixed cycles (00/06/12/18Z) but land on a lag of several hours
// that varies with upstream load. Rather than guess a wall-clock TTL, we derive the cycle
// the data must belong to and key the cache on it, so a new cycle invalidates naturally.
//
// Open-Meteo's public response does not carry the originating model run, so this is the
// cycle boundary rather than a confirmed run stamp. Once Stage 3 self-hosts the models we
// can read the true run time from the sync job and report it exactly instead.
export function currentCycle(now = new Date()): string {
  const cycleHour = Math.floor(now.getUTCHours() / 6) * 6;
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), cycleHour));
  return d.toISOString();
}

function cycleTtls(): { softTtlMs: number; hardTtlMs: number } {
  return {
    // Refresh well inside the 6-hour cycle so a late-landing run is picked up promptly...
    softTtlMs: 30 * 60 * 1000,
    // ...but keep serving the old payload for up to 12 hours if upstream is down. For a
    // glanceable watch face a stale reading beats a blank complication by a wide margin.
    hardTtlMs: 12 * 60 * 60 * 1000,
  };
}

export async function fetchForecast(
  lat: number,
  lon: number,
  hours: number
): Promise<{ data: ForecastRaw; stale: boolean; cycle: string }> {
  const snapped = snapToTileCoords(lat, lon);
  const cycle = currentCycle();
  const key = `fc:v1:om:${snapToTile(lat, lon)}:${hours}:${cycle}`;

  const hit = await getCached<ForecastRaw>(key);
  if (hit && !hit.stale) return { data: hit.value, stale: false, cycle };

  const url =
    `${FORECAST_BASE}?latitude=${snapped.lat}&longitude=${snapped.lon}` +
    `&current=${CURRENT_VARS}&hourly=${HOURLY_VARS}` +
    `&wind_speed_unit=ms&timeformat=iso8601&timezone=UTC&forecast_hours=${hours}`;

  try {
    const data = await withSingleFlight(key, () => getJson<ForecastRaw>(url, "open-meteo"), cycleTtls());
    return { data, stale: false, cycle };
  } catch (err) {
    // Stale-while-revalidate: an upstream outage degrades to older data with a notice
    // rather than failing the request outright.
    if (hit) return { data: hit.value, stale: true, cycle };
    throw err;
  }
}

export async function fetchMarine(
  lat: number,
  lon: number,
  hours: number
): Promise<{ data: MarineRaw; stale: boolean; cycle: string }> {
  const snapped = snapToTileCoords(lat, lon);
  const cycle = currentCycle();
  const key = `mar:v1:om:${snapToTile(lat, lon)}:${hours}:${cycle}`;

  const hit = await getCached<MarineRaw>(key);
  if (hit && !hit.stale) return { data: hit.value, stale: false, cycle };

  const url =
    `${MARINE_BASE}?latitude=${snapped.lat}&longitude=${snapped.lon}` +
    `&hourly=${MARINE_VARS}&timeformat=iso8601&timezone=UTC&forecast_hours=${hours}`;

  try {
    const data = await withSingleFlight(key, () => getJson<MarineRaw>(url, "open-meteo-marine"), cycleTtls());
    return { data, stale: false, cycle };
  } catch (err) {
    if (hit) return { data: hit.value, stale: true, cycle };
    throw err;
  }
}
