// Units are declared once in the response envelope and applied here, never suffixed onto
// field names. Suffixing (temp_c) would make switching units a schema change, which breaks
// every client for a purely presentational choice.
//
// Internally everything is metric — the units below are applied only at serialisation.

export type UnitSystem = "metric" | "imperial";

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
};

const round = (v: number, dp: number) => Number(v.toFixed(dp));

export function convertTemp(celsius: number, to: UnitSystem): number {
  return to === "metric" ? round(celsius, 1) : round(celsius * 1.8 + 32, 1);
}

export function convertSpeed(mps: number, to: UnitSystem): number {
  return to === "metric" ? round(mps, 1) : round(mps * 1.943844, 1);
}

export function convertHeight(metres: number, to: UnitSystem): number {
  return to === "metric" ? round(metres, 2) : round(metres * 3.280840, 2);
}

export function convertDistance(metres: number, to: UnitSystem): number {
  return to === "metric" ? Math.round(metres) : Math.round(metres * 3.280840);
}

export function convertPressure(hpa: number, to: UnitSystem): number {
  return to === "metric" ? round(hpa, 1) : round(hpa * 0.02952998, 2);
}

export function convertPrecip(mm: number, to: UnitSystem): number {
  return to === "metric" ? round(mm, 1) : round(mm * 0.0393701, 2);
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
