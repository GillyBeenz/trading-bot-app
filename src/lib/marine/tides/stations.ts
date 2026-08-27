import { db } from "@/lib/db";
import { haversineM } from "../geo";

export type Station = {
  id: string;
  name: string;
  lat: number;
  lon: number;
  stationType: "harmonic" | "subordinate";
  referenceStationId: string | null;
  mllwToMslM: number | null;
  distanceM: number;
};

export type Confidence = "high" | "medium" | "low";

// Distance bands. These are deliberately conservative because great-circle distance is a
// poor proxy for tidal similarity: a station 5 km away across a headland can be hours out
// of phase, while one 40 km up an open coast is nearly identical. We never interpolate
// between stations — phase interpolation across a coastline is physically meaningless and
// would produce confidently wrong answers. We pick one, name it, and report the distance so
// the user can judge for themselves.
const HIGH_M = 15_000;
const MEDIUM_M = 50_000;
const LOW_M = 150_000;
export const MAX_STATION_DISTANCE_M = LOW_M;

export function confidenceFor(station: Station): Confidence {
  const base: Confidence =
    station.distanceM <= HIGH_M ? "high" : station.distanceM <= MEDIUM_M ? "medium" : "low";
  // Subordinate stations carry only time/height offsets against a reference, and those
  // offsets are defined AT THE EXTREMA — so the curve between extrema is an interpolation
  // even when the station is close. Cap them accordingly.
  if (station.stationType === "subordinate" && base === "high") return "medium";
  return base;
}

// Known-bad pairings: places where the nearest station by distance is the wrong station
// hydrodynamically — opposite sides of a barrier island, across a headland, up an estuary.
// Kept as data so fixing a user report is a one-line change rather than a code change.
// Key is the tile the request falls in; value is the station id to force.
const STATION_OVERRIDES: Record<string, string> = {};

export function normaliseLongitude(lon: number): number {
  return ((((lon + 180) % 360) + 360) % 360) - 180;
}

// Longitude bounds for a search box, handling the antimeridian.
//
// A naive `lon between west and east` matches nothing once the box crosses +/-180: at
// lon 179.9 the raw range is 178.4..181.4, which excludes a station at -179.5 that is
// actually only ~60 km away. That is not hypothetical — CO-OPS operates Aleutian and
// western Pacific stations either side of the antimeridian, so without this the API
// would report "no tide station nearby" at exactly the places it should be most useful.
// When the box wraps, both bounds are normalised and the caller ORs the two halves.
export function longitudeBox(
  lon: number,
  degLon: number
): { west: number; east: number; wraps: boolean } {
  const west = lon - degLon;
  const east = lon + degLon;
  // A box wider than the whole globe cannot meaningfully wrap; clamp it instead.
  if (degLon >= 180) return { west: -180, east: 180, wraps: false };
  const wraps = west < -180 || east > 180;
  return {
    west: wraps ? normaliseLongitude(west) : west,
    east: wraps ? normaliseLongitude(east) : east,
    wraps,
  };
}

export async function findNearestStation(
  lat: number,
  lon: number,
  tile: string
): Promise<Station | null> {
  const forced = STATION_OVERRIDES[tile];

  // A bounding box first so Postgres can use the lat/lon index, then exact great-circle
  // distance in JS over the small candidate set. At ~3,000 stations the exact pass is
  // microseconds, so a spatial extension would be machinery for no gain.
  const degLat = MAX_STATION_DISTANCE_M / 111_320;
  const degLon = degLat / Math.max(0.1, Math.cos((lat * Math.PI) / 180));
  const box = longitudeBox(lon, degLon);

  // The clause is chosen from a boolean we computed, never from input, so there is no
  // injection surface here.
  const lonClause = box.wraps ? "(lon >= $3 or lon <= $4)" : "lon between $3 and $4";

  const { rows } = await db().query(
    `select id, name, lat, lon, station_type, reference_station_id, mllw_to_msl_m
     from tide_stations
     where ($5::text is not null and id = $5)
        or (lat between $1 and $2 and ${lonClause})`,
    [lat - degLat, lat + degLat, box.west, box.east, forced ?? null]
  );

  let best: Station | null = null;
  for (const row of rows) {
    const distanceM = haversineM({ lat, lon }, { lat: row.lat, lon: row.lon });
    if (forced && row.id === forced) {
      return {
        id: row.id, name: row.name, lat: row.lat, lon: row.lon,
        stationType: row.station_type, referenceStationId: row.reference_station_id,
        mllwToMslM: row.mllw_to_msl_m === null ? null : Number(row.mllw_to_msl_m),
        distanceM,
      };
    }
    if (!best || distanceM < best.distanceM) {
      best = {
        id: row.id, name: row.name, lat: row.lat, lon: row.lon,
        stationType: row.station_type, referenceStationId: row.reference_station_id,
        mllwToMslM: row.mllw_to_msl_m === null ? null : Number(row.mllw_to_msl_m),
        distanceM,
      };
    }
  }

  if (!best || best.distanceM > MAX_STATION_DISTANCE_M) return null;
  return best;
}

export async function loadConstituents(stationId: string) {
  const { rows } = await db().query(
    `select name, amplitude_m, phase_deg from tide_constituents where station_id = $1`,
    [stationId]
  );
  return rows.map((r) => ({
    name: r.name as string,
    amplitudeM: Number(r.amplitude_m),
    phaseDeg: Number(r.phase_deg),
  }));
}
