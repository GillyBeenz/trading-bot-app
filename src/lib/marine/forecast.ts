import tzLookup from "tz-lookup";
import { fetchForecast, fetchMarine, UpstreamError } from "./openmeteo";
import { resolveTides, type TideBlock, type Unavailable } from "./tides/service";
import { computeSun, computeMoon } from "./astro";
import { conditionText } from "./weathercode";
import { snapToTile, bearingToCardinal } from "./geo";
import {
  UNIT_LABELS, convertTemp, convertSpeed, convertHeight, convertPressure,
  convertPrecip, convertSeries, type UnitSystem,
} from "./units";

export type Notice = { code: string; severity: "info" | "warning"; message: string };

const num = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) ? v : null;

const series = (raw: unknown): Array<number | null> =>
  Array.isArray(raw) ? raw.map((v) => num(v)) : [];

// Attribution travels inside every response, not just on a docs page. CC-BY obliges us to
// pass the attribution on to our own users, and a machine-readable block is the only way a
// downstream client can comply in turn.
const SOURCES = {
  om: {
    name: "Open-Meteo (DWD ICON / NOAA GFS)",
    license: "CC-BY-4.0",
    attribution: "Open-Meteo.com; Deutscher Wetterdienst (DWD); NOAA / NCEP",
    url: "https://open-meteo.com/",
  },
  "om-marine": {
    name: "Open-Meteo Marine (NOAA GFS-Wave)",
    license: "CC-BY-4.0",
    attribution: "Open-Meteo.com; NOAA / NCEP WAVEWATCH III",
    url: "https://open-meteo.com/en/docs/marine-weather-api",
  },
  coops: {
    name: "NOAA CO-OPS",
    license: "public-domain-usgov",
    attribution: "NOAA / NOS / CO-OPS",
    url: "https://tidesandcurrents.noaa.gov/",
  },
  harmonic: {
    name: "Harmonic reconstruction from NOAA CO-OPS constants",
    license: "public-domain-usgov",
    attribution: "NOAA / NOS / CO-OPS",
    url: "https://tidesandcurrents.noaa.gov/harcon.html",
  },
  calc: { name: "Computed (astronomical)", license: "n/a", attribution: "—", url: "" },
} as const;

export type ConditionsOptions = {
  lat: number;
  lon: number;
  hours: number;
  units: UnitSystem;
  include: Set<string>;
  now?: Date;
};

export async function buildConditions(opts: ConditionsOptions) {
  const { lat, lon, hours, units, include } = opts;
  const now = opts.now ?? new Date();
  const tile = snapToTile(lat, lon);
  const notices: Notice[] = [];
  const usedSources = new Set<string>();
  // The model cycle the served data actually belongs to. Recomputing it at
  // serialisation time instead would let a request that straddles a cycle boundary
  // report a run the payload did not come from.
  let modelRun: string | null = null;

  let timezone = "UTC";
  try {
    timezone = tzLookup(lat, lon);
  } catch {
    // tz-lookup throws on a handful of ocean coordinates with no polygon. UTC is the
    // correct fallback for open water, and the client still gets usable UTC timestamps.
  }

  const wantWeather = include.has("current") || include.has("hourly");
  const wantMarine = include.has("marine");
  const wantTides = include.has("tides");

  // Fanned out rather than awaited in sequence: these are three independent upstreams and
  // serialising them would triple the worst-case latency for no benefit.
  const [weatherRes, marineRes, tideRes] = await Promise.allSettled([
    wantWeather ? fetchForecast(lat, lon, hours) : Promise.resolve(null),
    wantMarine ? fetchMarine(lat, lon, hours) : Promise.resolve(null),
    wantTides ? resolveTides(lat, lon, tile, now, hours, units) : Promise.resolve(null),
  ]);

  // A failure in one block must never fail the whole response. A watch face showing wind
  // and sun with tides marked unavailable is far more useful than an error page.
  const body: Record<string, unknown> = {
    schema: "1.0",
    generated_at: now.toISOString(),
    location: {
      lat, lon, timezone,
      utc_offset_s: utcOffsetSeconds(timezone, now),
    },
    units: UNIT_LABELS[units],
  };

  if (weatherRes.status === "fulfilled" && weatherRes.value) {
    const { data, stale, cycle } = weatherRes.value;
    usedSources.add("om");
    modelRun = cycle;
    if (stale) {
      notices.push({
        code: "stale_model",
        severity: "warning",
        message: "Upstream weather data is unavailable; serving the last successful fetch.",
      });
    }

    if (include.has("current") && data.current) {
      const c = data.current;
      const speed = num(c.wind_speed_10m);
      const bearing = num(c.wind_direction_10m);
      body.current = {
        src: "om",
        time: typeof c.time === "string" ? `${c.time}Z`.replace("ZZ", "Z") : now.toISOString(),
        temp: applyOrNull(num(c.temperature_2m), convertTemp, units),
        feels_like: applyOrNull(num(c.apparent_temperature), convertTemp, units),
        humidity: num(c.relative_humidity_2m),
        pressure_msl: applyOrNull(num(c.pressure_msl), convertPressure, units),
        precip: applyOrNull(num(c.precipitation), convertPrecip, units),
        cloud_cover: num(c.cloud_cover),
        condition: num(c.weather_code),
        condition_text: conditionText(num(c.weather_code)),
        is_day: num(c.is_day) === 1,
        wind: {
          speed: applyOrNull(speed, convertSpeed, units),
          gust: applyOrNull(num(c.wind_gusts_10m), convertSpeed, units),
          bearing,
          cardinal: bearing === null ? null : bearingToCardinal(bearing),
        },
      };
    }

    if (include.has("hourly") && data.hourly) {
      const times = data.hourly.time as string[] | undefined;
      body.hourly = {
        src: "om",
        ...timeAxis(times, 3600),
        temp: convertSeries(series(data.hourly.temperature_2m), convertTemp, units),
        feels_like: convertSeries(series(data.hourly.apparent_temperature), convertTemp, units),
        humidity: series(data.hourly.relative_humidity_2m),
        pressure_msl: convertSeries(series(data.hourly.pressure_msl), convertPressure, units),
        precip: convertSeries(series(data.hourly.precipitation), convertPrecip, units),
        precip_prob: series(data.hourly.precipitation_probability),
        cloud_cover: series(data.hourly.cloud_cover),
        condition: series(data.hourly.weather_code),
        wind_speed: convertSeries(series(data.hourly.wind_speed_10m), convertSpeed, units),
        wind_gust: convertSeries(series(data.hourly.wind_gusts_10m), convertSpeed, units),
        wind_bearing: series(data.hourly.wind_direction_10m),
      };
    }
  } else if (wantWeather) {
    body.current = unavailableBlock(weatherRes);
    body.hourly = unavailableBlock(weatherRes);
  }

  if (marineRes.status === "fulfilled" && marineRes.value) {
    const { data, cycle } = marineRes.value;
    modelRun ??= cycle;
    const h = data.hourly ?? {};
    const waveHeights = series(h.wave_height);
    // Wave models mask land, so an inland or sheltered coordinate legitimately comes back
    // all-null. That is a coverage answer, not a failure, and it gets its own reason code.
    if (waveHeights.length === 0 || waveHeights.every((v) => v === null)) {
      body.marine = {
        available: false,
        reason: "inland",
        message: "No wave model coverage at this location.",
      };
    } else {
      usedSources.add("om-marine");
      body.marine = {
        src: "om-marine",
        ...timeAxis(h.time as string[] | undefined, 3600),
        wave_height: convertSeries(waveHeights, convertHeight, units),
        wave_period: series(h.wave_period),
        wave_bearing: series(h.wave_direction),
        swell: {
          height: convertSeries(series(h.swell_wave_height), convertHeight, units),
          period: series(h.swell_wave_period),
          bearing: series(h.swell_wave_direction),
        },
        wind_wave: {
          height: convertSeries(series(h.wind_wave_height), convertHeight, units),
          period: series(h.wind_wave_period),
          bearing: series(h.wind_wave_direction),
        },
        sea_surface_temp: convertSeries(series(h.sea_surface_temperature), convertTemp, units),
      };
    }
  } else if (wantMarine) {
    body.marine = unavailableBlock(marineRes);
  }

  if (tideRes.status === "fulfilled" && tideRes.value) {
    const t = tideRes.value as TideBlock | Unavailable;
    body.tides = t;
    if ("src" in t) {
      usedSources.add(t.src);
      if (t.confidence === "low") {
        notices.push({
          code: "low_tide_confidence",
          severity: "warning",
          message: `Nearest tide station is ${t.station.distance_m} away; timings may differ materially.`,
        });
      }
    }
  } else if (wantTides) {
    body.tides = unavailableBlock(tideRes);
  }

  if (include.has("sun") || include.has("moon")) {
    usedSources.add("calc");
    if (include.has("sun")) {
      const sun = computeSun(now, lat, lon);
      body.sun = sun;
      if (sun.polar_state !== "normal") {
        notices.push({
          code: sun.polar_state,
          severity: "info",
          message:
            sun.polar_state === "polar_day"
              ? "The sun does not set at this location today."
              : "The sun does not rise at this location today.",
        });
      }
    }
    if (include.has("moon")) body.moon = computeMoon(now, lat, lon);
  }

  body.sources = Object.fromEntries(
    [...usedSources].map((k) => [
      k,
      k.startsWith("om")
        ? { ...SOURCES[k as keyof typeof SOURCES], model_run: modelRun }
        : SOURCES[k as keyof typeof SOURCES],
    ])
  );
  body.notices = notices;
  body.disclaimer = "Not for navigation.";

  return body;
}

function applyOrNull(
  v: number | null,
  fn: (x: number, to: UnitSystem) => number,
  units: UnitSystem
): number | null {
  return v === null ? null : fn(v, units);
}

// Open-Meteo with timezone=UTC returns "2026-08-27T15:00" — no seconds, no zone marker.
// Two separate problems, both silent:
//
// Parsing it without the Z treats it as local time, which only misbehaves off UTC.
//
// And appending only the Z gives "2026-08-27T15:00Z", which is valid ISO-8601 but NOT
// parseable by Java's Instant.parse — ISO_INSTANT requires seconds. Every JVM client
// (our own Wear OS one included) would need a workaround for a defect of ours. So the
// timestamp is normalised to full seconds precision here, once, on the server.
export function toIsoUtc(t: string): string {
  if (t.endsWith("Z")) return t;
  const withSeconds = /T\d{2}:\d{2}$/.test(t) ? `${t}:00` : t;
  return `${withSeconds}Z`;
}

// Regular timesteps are emitted as t0 + step + n rather than a full time array, which
// removes about 1.2 KB of derivable ISO strings from a 48-hour response.
//
// But that is a LOSSY transform on data we do not control: if the upstream ever returns a
// coarser resolution for part of a range, or a gap, then t0 + step would silently describe
// the wrong instants — every value shifted onto a wrong timestamp, with nothing in the
// response to reveal it. So the assumption is verified rather than trusted, and when it
// does not hold we pay the bytes and emit the real array.
export function timeAxis(times: string[] | undefined, expectedStepS: number) {
  if (!times || times.length === 0) return { t0: null, step_s: expectedStepS, n: 0 };

  const iso = times.map(toIsoUtc);
  const t0 = iso[0];
  if (iso.length === 1) return { t0, step_s: expectedStepS, n: 1 };

  const stepMs = Date.parse(iso[1]) - Date.parse(iso[0]);
  let regular = Number.isFinite(stepMs) && stepMs > 0;
  if (regular) {
    for (let i = 2; i < iso.length; i++) {
      if (Date.parse(iso[i]) - Date.parse(iso[i - 1]) !== stepMs) {
        regular = false;
        break;
      }
    }
  }

  if (!regular) return { t0, step_s: null, n: iso.length, time: iso };
  return { t0, step_s: Math.round(stepMs / 1000), n: iso.length };
}

function unavailableBlock(res: PromiseSettledResult<unknown>): Unavailable {
  const err = res.status === "rejected" ? res.reason : null;
  const upstream = err instanceof UpstreamError ? err.upstream : "upstream";
  return {
    available: false,
    reason: "upstream_unavailable",
    detail: { upstream },
    message: "This data source is temporarily unavailable.",
  };
}

// Intl gives the offset without shipping a timezone database of our own, and it is correct
// across DST boundaries — which matters because a 48-hour window can straddle one.
function utcOffsetSeconds(timeZone: string, at: Date): number {
  try {
    const dtf = new Intl.DateTimeFormat("en-US", {
      timeZone, hour12: false,
      year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit",
    });
    const parts = Object.fromEntries(dtf.formatToParts(at).map((p) => [p.type, p.value]));
    const asUtc = Date.UTC(
      Number(parts.year), Number(parts.month) - 1, Number(parts.day),
      Number(parts.hour) % 24, Number(parts.minute), Number(parts.second)
    );
    return Math.round((asUtc - at.getTime()) / 1000);
  } catch {
    return 0;
  }
}
