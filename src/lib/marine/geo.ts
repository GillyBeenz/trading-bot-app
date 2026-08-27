// Tile size for cache keys. ~0.05 degrees of latitude is roughly 5.5 km, finer than any
// source model grid (GFS is 0.25 deg / ~27 km, ICON global ~13 km), so snapping to it
// discards no real information relative to the source. What it buys is a large cache hit
// rate: a watch's GPS jitter moves several hundred metres while stationary, and everyone
// at the same beach collapses onto one key.
const TILE_DEG = 0.05;

export function snapToTile(lat: number, lon: number): string {
  const q = (v: number) => (Math.round(v / TILE_DEG) * TILE_DEG).toFixed(2);
  return `${q(lat)},${q(lon)}`;
}

export function snapToTileCoords(lat: number, lon: number): { lat: number; lon: number } {
  const q = (v: number) => Math.round(v / TILE_DEG) * TILE_DEG;
  return { lat: Number(q(lat).toFixed(4)), lon: Number(q(lon).toFixed(4)) };
}

const EARTH_RADIUS_M = 6_371_008.8;
const toRad = (deg: number) => (deg * Math.PI) / 180;

export function haversineM(
  a: { lat: number; lon: number },
  b: { lat: number; lon: number }
): number {
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

const CARDINALS = [
  "N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE",
  "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW",
] as const;

export function bearingToCardinal(deg: number): string {
  const normalised = ((deg % 360) + 360) % 360;
  return CARDINALS[Math.round(normalised / 22.5) % 16];
}
