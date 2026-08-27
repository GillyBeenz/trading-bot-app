import { findNearestStation, loadConstituents, confidenceFor, MAX_STATION_DISTANCE_M } from "./stations";
import { reconstruct, findEvents, heightAt, tideState } from "./harmonic";
import { fetchHiLo } from "../coops";
import type { UnitSystem } from "../units";
import { convertHeight, convertDistance } from "../units";

export type Unavailable = {
  available: false;
  reason: string;
  detail?: Record<string, unknown>;
  message: string;
};

export type TideBlock = {
  src: "coops" | "harmonic";
  station: {
    id: string;
    name: string;
    distance_m: number;
    type: "harmonic" | "subordinate";
    datum: "MLLW";
  };
  confidence: "high" | "medium" | "low";
  now: { height: number | null; state: "rising" | "falling" | null };
  events: Array<{ time: string; type: "high" | "low"; height: number }>;
  curve: { t0: string; step_s: number; n: number; height: number[] } | null;
};

const CURVE_STEP_S = 1800;

export async function resolveTides(
  lat: number,
  lon: number,
  tile: string,
  now: Date,
  hours: number,
  units: UnitSystem
): Promise<TideBlock | Unavailable> {
  const station = await findNearestStation(lat, lon, tile);

  if (!station) {
    return {
      available: false,
      reason: "no_supported_tide_source",
      detail: { max_station_distance_m: MAX_STATION_DISTANCE_M },
      message:
        "Tide predictions are currently available only near NOAA CO-OPS stations (US and territories).",
    };
  }

  const confidence = confidenceFor(station);
  const stationInfo = {
    id: station.id,
    name: station.name,
    distance_m: convertDistance(station.distanceM, units),
    type: station.stationType,
    datum: "MLLW" as const,
  };

  // Prefer our own reconstruction when the station's constants are cached: it is instant,
  // works to any horizon, and removes an upstream call from the request path. Falling back
  // to CO-OPS keeps every station usable before the import job has run, which is what makes
  // the Stage 1 -> Stage 2 migration a data change rather than a code change.
  const constituents = await loadConstituents(station.id);

  if (constituents.length > 0 && station.mllwToMslM !== null) {
    const z0 = station.mllwToMslM;
    const curveStart = new Date(Math.floor(now.getTime() / 1000 / CURVE_STEP_S) * CURVE_STEP_S * 1000);

    // Events are found on a 1-minute grid so the parabolic vertex fit lands well inside
    // NOAA's own 6-minute publication resolution. The curve returned to the client is
    // coarser because a watch face only needs enough points to draw a smooth arc.
    const fine = reconstruct(constituents, {
      start: now,
      stepSeconds: 60,
      count: hours * 60,
      datumOffsetM: z0,
    });
    const curvePoints = reconstruct(constituents, {
      start: curveStart,
      stepSeconds: CURVE_STEP_S,
      count: Math.ceil((hours * 3600) / CURVE_STEP_S),
      datumOffsetM: z0,
    });

    return {
      src: "harmonic",
      station: stationInfo,
      confidence,
      now: {
        height: convertHeight(heightAt(constituents, now, z0), units),
        state: tideState(constituents, now, z0),
      },
      events: findEvents(fine).map((e) => ({
        time: e.time,
        type: e.type,
        height: convertHeight(e.heightM, units),
      })),
      curve: {
        t0: curveStart.toISOString(),
        step_s: CURVE_STEP_S,
        n: curvePoints.length,
        height: curvePoints.map((p) => convertHeight(p.heightM, units)),
      },
    };
  }

  try {
    const end = new Date(now.getTime() + hours * 3600_000);
    const events = await fetchHiLo(station.id, now, end);
    return {
      src: "coops",
      station: stationInfo,
      confidence,
      // The passthrough path returns events only. Deriving "rising or falling" from the
      // hi/lo sequence alone would be guesswork between events, so it is reported as
      // unknown rather than invented; the harmonic path above fills it in properly.
      now: { height: null, state: null },
      events: events.map((e) => ({
        time: e.time,
        type: e.type,
        height: convertHeight(e.heightM, units),
      })),
      curve: null,
    };
  } catch {
    return {
      available: false,
      reason: "upstream_unavailable",
      detail: { station_id: station.id },
      message: "NOAA CO-OPS is not responding; tide predictions are temporarily unavailable.",
    };
  }
}
