// Direction handling. This module exists because averaging or interpolating bearings
// arithmetically is wrong in a way that looks right most of the time: the mean of 350 deg
// and 10 deg is 0 deg, but (350 + 10) / 2 gives 180 — the exact opposite. It is the most
// common bug in weather APIs, and it only shows up near north, which is why it survives
// casual testing.
//
// The fix is always the same: convert to vector components, operate there, convert back.
//
// Convention: bearings are meteorological "direction FROM" in degrees true, matching both
// NOAA and Open-Meteo for wind and waves. u is the eastward component, v northward.

const toRad = (deg: number) => (deg * Math.PI) / 180;
const toDeg = (rad: number) => (rad * 180) / Math.PI;

export function toUV(speed: number, bearingDeg: number): { u: number; v: number } {
  const r = toRad(bearingDeg);
  return { u: -speed * Math.sin(r), v: -speed * Math.cos(r) };
}

export function fromUV(u: number, v: number): { speed: number; bearing: number } {
  const speed = Math.hypot(u, v);
  // Calm air has no meaningful direction; report 0 rather than atan2's arbitrary answer.
  if (speed < 1e-9) return { speed: 0, bearing: 0 };
  const bearing = (toDeg(Math.atan2(-u, -v)) + 360) % 360;
  return { speed, bearing };
}

export function normaliseBearing(deg: number): number {
  return ((deg % 360) + 360) % 360;
}

// Weighted circular mean of (speed, bearing) pairs — the correct way to combine grid
// points during spatial interpolation.
export function meanVector(
  samples: Array<{ speed: number; bearing: number; weight: number }>
): { speed: number; bearing: number } {
  let u = 0;
  let v = 0;
  let totalWeight = 0;
  for (const s of samples) {
    const c = toUV(s.speed, s.bearing);
    u += c.u * s.weight;
    v += c.v * s.weight;
    totalWeight += s.weight;
  }
  if (totalWeight === 0) return { speed: 0, bearing: 0 };
  return fromUV(u / totalWeight, v / totalWeight);
}

// Smallest signed angle from a to b, in [-180, 180]. Used for tolerance assertions in
// tests and for detecting direction shifts across forecast hours.
export function bearingDelta(a: number, b: number): number {
  return ((((b - a) % 360) + 540) % 360) - 180;
}
