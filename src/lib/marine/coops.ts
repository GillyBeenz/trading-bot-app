// NOAA CO-OPS. Public domain (US Government work), no API key required.
//
// Stage 1 uses this as a passthrough: NOAA computes the predictions and we serve them.
// Stage 2 replaces the request-path call with our own harmonic reconstruction from cached
// constituents, at which point this module is only used by the monthly import job. The
// tide service picks whichever is available per station, so that migration is a data
// change rather than a code change.

const BASE = "https://api.tidesandcurrents.noaa.gov/api/prod/datagetter";
const MDAPI = "https://api.tidesandcurrents.noaa.gov/mdapi/prod/webapi";
const TIMEOUT_MS = 8_000;

// CO-OPS asks callers to identify themselves via an `application` parameter. Supplying it
// is both good manners and what keeps us from being lumped in with anonymous abuse if they
// ever tighten limits.
const APPLICATION = "marine-api";

async function getJson<T>(url: string): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: controller.signal, cache: "no-store" });
    if (!res.ok) throw new Error(`CO-OPS HTTP ${res.status}`);
    return (await res.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

const yyyymmdd = (d: Date) => d.toISOString().slice(0, 10).replace(/-/g, "");

type PredictionRow = { t: string; v: string; type?: "H" | "L" };

// CO-OPS returns local-ish timestamps as "YYYY-MM-DD HH:MM"; with time_zone=gmt they are
// UTC but carry no zone marker, so the Z must be added explicitly. Parsing these as local
// time is a subtle, timezone-dependent bug that only shows up outside UTC.
const parseUtc = (t: string) => new Date(`${t.replace(" ", "T")}:00Z`);

export async function fetchHiLo(
  stationId: string,
  from: Date,
  to: Date
): Promise<Array<{ time: string; type: "high" | "low"; heightM: number }>> {
  const url =
    `${BASE}?product=predictions&interval=hilo&datum=MLLW&units=metric&time_zone=gmt` +
    `&format=json&application=${APPLICATION}&station=${stationId}` +
    `&begin_date=${yyyymmdd(from)}&end_date=${yyyymmdd(to)}`;
  const json = await getJson<{ predictions?: PredictionRow[] }>(url);
  return (json.predictions ?? []).map((p) => ({
    time: parseUtc(p.t).toISOString(),
    type: p.type === "H" ? "high" : "low",
    heightM: Number(p.v),
  }));
}

export async function fetchCurve(
  stationId: string,
  from: Date,
  to: Date
): Promise<Array<{ time: string; heightM: number }>> {
  const url =
    `${BASE}?product=predictions&datum=MLLW&units=metric&time_zone=gmt` +
    `&format=json&application=${APPLICATION}&station=${stationId}` +
    `&begin_date=${yyyymmdd(from)}&end_date=${yyyymmdd(to)}`;
  const json = await getJson<{ predictions?: PredictionRow[] }>(url);
  return (json.predictions ?? []).map((p) => ({
    time: parseUtc(p.t).toISOString(),
    heightM: Number(p.v),
  }));
}

export type HarconResponse = {
  units?: string;
  HarmonicConstituents?: Array<{
    name: string;
    amplitude: number;
    phase_GMT?: number;
    phase_local?: number;
    speed: number;
  }>;
};

export async function fetchHarmonicConstituents(stationId: string) {
  const json = await getJson<HarconResponse>(`${MDAPI}/stations/${stationId}/harcon.json`);

  // Amplitudes come back in the station's native unit. Assuming metres would give a curve
  // with exactly the right shape and 3.28x the range — which is easy to miss on a small
  // watch display, and is why the unit is read rather than presumed.
  const unit = (json.units ?? "meters").toLowerCase();
  const toMetres = unit.startsWith("f") ? 0.3048 : 1;

  return (json.HarmonicConstituents ?? [])
    .filter((c) => c.amplitude > 0)
    .map((c) => ({
      name: c.name.toUpperCase(),
      amplitudeM: c.amplitude * toMetres,
      // Kappa referenced to the equilibrium argument at Greenwich, which is what the
      // reconstruction expects. phase_local would introduce a constant time offset.
      phaseDeg: c.phase_GMT ?? c.phase_local ?? 0,
    }));
}

export async function fetchDatums(stationId: string): Promise<{ mllwToMslM: number | null }> {
  const json = await getJson<{ datums?: Array<{ name: string; value: number }>; units?: string }>(
    `${MDAPI}/stations/${stationId}/datums.json`
  );
  const unit = (json.units ?? "meters").toLowerCase();
  const toMetres = unit.startsWith("f") ? 0.3048 : 1;
  const find = (n: string) => json.datums?.find((d) => d.name.toUpperCase() === n)?.value;

  const msl = find("MSL");
  const mllw = find("MLLW");
  if (msl === undefined || mllw === undefined) return { mllwToMslM: null };
  // Z0: how far MSL sits above chart datum. Harmonic amplitudes are referenced to MSL, so
  // this is what puts the reconstructed curve on MLLW, the datum users expect. Getting it
  // wrong shifts every prediction by up to a metre while the curve still looks perfect.
  return { mllwToMslM: (msl - mllw) * toMetres };
}
