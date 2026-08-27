// Units are declared once in the response envelope and applied here, never suffixed onto
// field names. Suffixing (temp_c) would make switching units a schema change, which breaks
// every client for a purely presentational choice.
//
// Internally everything is metric — the units below are applied only at serialisation.

export type UnitSystem = "metric" | "imperial" | "marine";

export type UnitLabels = {
  temp: string;
  speed: string;
  height: string;
  distance: string;
  pressure: string;
  precip: string;
  period: string;
  direction: string;
};

export const UNIT_LABELS: Record<UnitSystem, UnitLabels> = {
  metric: {
    temp: "C", speed: "m/s", height: "m", distance: "m",
    pressure: "hPa", precip: "mm", period: "s", direction: "deg_true",
  },
  imperial: {
    temp: "F", speed: "kt", height: "ft", distance: "ft",
    pressure: "inHg", precip: "in", period: "s", direction: "deg_true",
  },
  // The convention actual marine users work in, and it is neither of the above: wind in
  // knots, but waves in metres and temperature in Celsius. A strict metric/imperial toggle
  // cannot express it — metric gives m/s for wind, imperial gives feet and Fahrenheit for
  // everything else — so a mixed preset is not a convenience, it is the only way to serve
  // the audience this API is for.
  marine: {
    temp: "C", speed: "kt", height: "m", distance: "m",
    pressure: "hPa", precip: "mm", period: "s", direction: "deg_true",
  },
};

const round = (v: number, dp: number) => Number(v.toFixed(dp));

const MPS_TO_KT = 1.943844;
const M_TO_FT = 3.280840;
const HPA_TO_INHG = 0.02952998;
const MM_TO_IN = 0.0393701;

export function convertTemp(celsius: number, to: UnitSystem): number {
  return to === "imperial" ? round(celsius * 1.8 + 32, 1) : round(celsius, 1);
}

export function convertSpeed(mps: number, to: UnitSystem): number {
  // Knots for both imperial and marine; only strict metric keeps m/s.
  return to === "metric" ? round(mps, 1) : round(mps * MPS_TO_KT, 1);
}

export function convertHeight(metres: number, to: UnitSystem): number {
  return to === "imperial" ? round(metres * M_TO_FT, 2) : round(metres, 2);
}

export function convertDistance(metres: number, to: UnitSystem): number {
  return to === "imperial" ? Math.round(metres * M_TO_FT) : Math.round(metres);
}

export function convertPressure(hpa: number, to: UnitSystem): number {
  return to === "imperial" ? round(hpa * HPA_TO_INHG, 2) : round(hpa, 1);
}

export function convertPrecip(mm: number, to: UnitSystem): number {
  return to === "imperial" ? round(mm * MM_TO_IN, 2) : round(mm, 1);
}

// Applies a converter across an array, preserving nulls. Upstream models legitimately
// return null for a variable at a given step, and a null must stay null rather than
// silently becoming 32 F.
export function convertSeries(
  values: Array<number | null>,
  fn: (v: number, to: UnitSystem) => number,
  to: UnitSystem
): Array<number | null> {
  return values.map((v) => (v === null || v === undefined ? null : fn(v, to)));
}
