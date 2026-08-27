import { CONSTITUENTS_BY_NAME, type Constituent } from "./constituents";
import { astroArgs, nodalCorrection, type AstroArgs } from "./astronomy";

// Tide reconstruction from harmonic constants:
//
//   h(t) = Z0 + SUM_i  f_i * A_i * cos( V0_i(t) + u_i - kappa_i )
//
// where A is amplitude, kappa is the phase lag referenced to the equilibrium argument at
// GREENWICH (which is how NOAA publishes it), f and u are the nodal corrections, and Z0
// shifts the result from mean sea level onto the chart datum.

export type StationConstituent = {
  name: string;
  amplitudeM: number;
  phaseDeg: number;
};

export type TidePoint = { t: number; heightM: number };
export type TideEvent = { time: string; type: "high" | "low"; heightM: number };

const DEG = Math.PI / 180;
const norm360 = (deg: number) => ((deg % 360) + 360) % 360;

function equilibriumArg(c: Constituent, a: AstroArgs): number {
  const [cT, cS, cH, cP, cN, cP1] = c.coeff;
  return norm360(
    cT * a.T + cS * a.s + cH * a.h + cP * a.p + cN * a.Nprime + cP1 * a.p1 + c.offsetDeg
  );
}

type Prepared = {
  amplitudeM: number;
  /** f * A, precomputed. */
  scale: number;
  /** V0 at t0 plus u, minus kappa, in degrees. */
  phase0Deg: number;
  speedDegPerHr: number;
};

// f and u are recomputed once per reconstruction window rather than per sample. They track
// an 18.6-year cycle, so they are effectively constant across the hours or days a single
// request covers, and this turns the inner loop into a plain cosine sum.
function prepare(
  constituents: StationConstituent[],
  t0: Date
): Prepared[] {
  const a = astroArgs(t0);
  const prepared: Prepared[] = [];

  for (const sc of constituents) {
    const def = CONSTITUENTS_BY_NAME.get(sc.name.toUpperCase());
    // A station may report a constituent we don't model. Skipping it is correct and far
    // better than guessing: an unknown constituent with a fabricated speed would inject a
    // wrong-frequency wave into an otherwise good curve.
    if (!def) continue;
    if (!Number.isFinite(sc.amplitudeM) || sc.amplitudeM === 0) continue;

    const { f, u } = nodalCorrection(def.nodal, a);
    prepared.push({
      amplitudeM: sc.amplitudeM,
      scale: f * sc.amplitudeM,
      phase0Deg: equilibriumArg(def, a) + u - sc.phaseDeg,
      speedDegPerHr: def.speedDegPerHr,
    });
  }
  return prepared;
}

export function reconstruct(
  constituents: StationConstituent[],
  opts: { start: Date; stepSeconds: number; count: number; datumOffsetM?: number }
): TidePoint[] {
  const prepared = prepare(constituents, opts.start);
  const z0 = opts.datumOffsetM ?? 0;
  const t0Ms = opts.start.getTime();
  const stepHours = opts.stepSeconds / 3600;

  const points: TidePoint[] = new Array(opts.count);
  for (let i = 0; i < opts.count; i++) {
    const hoursFromStart = i * stepHours;
    let height = z0;
    for (const p of prepared) {
      height += p.scale * Math.cos((p.phase0Deg + p.speedDegPerHr * hoursFromStart) * DEG);
    }
    points[i] = { t: t0Ms + i * opts.stepSeconds * 1000, heightM: height };
  }
  return points;
}

// Minimum tidal range, in metres, before a turning point counts as a real event.
//
// This is measured between SUCCESSIVE EXTREMA, not between neighbouring samples. At
// 1-minute sampling the curve changes by only ~5e-5 m either side of a peak, so a
// prominence test against adjacent samples would reject every genuine event — the whole
// point of dense sampling is that neighbours are nearly equal. Comparing extremum to
// extremum is what actually distinguishes a real tide from numerical noise at the
// effectively non-tidal stations in the CO-OPS list (the Great Lakes ones).
const MIN_RANGE_M = 0.02;

// Extrema by dense sampling plus parabolic vertex interpolation, rather than a root-finder
// on the derivative. Simpler, needs no analytic derivative, and reuses the curve we are
// already computing. With 1-minute sampling the vertex fit lands well inside the 6-minute
// resolution NOAA itself publishes predictions at.
export function findEvents(points: TidePoint[]): TideEvent[] {
  if (points.length < 3) return [];

  const raw: TideEvent[] = [];
  for (let i = 1; i < points.length - 1; i++) {
    const prev = points[i - 1].heightM;
    const curr = points[i].heightM;
    const next = points[i + 1].heightM;

    const isHigh = curr > prev && curr >= next;
    const isLow = curr < prev && curr <= next;
    if (!isHigh && !isLow) continue;

    // Vertex of the parabola through the three samples. `denom` is proportional to the
    // second derivative; if it vanishes the points are collinear and there is nothing to
    // refine, so fall back to the sampled point itself.
    const denom = prev - 2 * curr + next;
    let offset = 0;
    let heightM = curr;
    if (Math.abs(denom) > 1e-15) {
      offset = (0.5 * (prev - next)) / denom;
      if (offset > 1 || offset < -1) offset = 0;
      heightM = curr - 0.25 * (prev - next) * offset;
    }

    const stepMs = points[i + 1].t - points[i].t;
    raw.push({
      time: new Date(Math.round(points[i].t + offset * stepMs)).toISOString(),
      type: isHigh ? "high" : "low",
      heightM: Number(heightM.toFixed(3)),
    });
  }

  // Drop turning points that are not separated from an adjacent extremum by a real tidal
  // range. On a flat curve every neighbouring pair fails this and nothing survives, which
  // is the correct answer for a non-tidal station.
  const significant = raw.filter((e, i) => {
    const dPrev = i > 0 ? Math.abs(e.heightM - raw[i - 1].heightM) : 0;
    const dNext = i < raw.length - 1 ? Math.abs(e.heightM - raw[i + 1].heightM) : 0;
    return Math.max(dPrev, dNext) >= MIN_RANGE_M;
  });

  // Highs and lows must strictly alternate. Where noise leaves two of a kind in a row,
  // keep the more extreme one rather than emitting an impossible sequence.
  const events: TideEvent[] = [];
  for (const e of significant) {
    const last = events[events.length - 1];
    if (last && last.type === e.type) {
      const better =
        e.type === "high" ? e.heightM > last.heightM : e.heightM < last.heightM;
      if (better) events[events.length - 1] = e;
      continue;
    }
    events.push(e);
  }

  return events;
}

export function heightAt(
  constituents: StationConstituent[],
  when: Date,
  datumOffsetM?: number
): number {
  return reconstruct(constituents, {
    start: when,
    stepSeconds: 60,
    count: 1,
    datumOffsetM,
  })[0].heightM;
}

// "rising" / "falling" from the sign of the slope over a few minutes either side. Reported
// alongside the height because a watch face wants to render a direction arrow, and deriving
// it client-side from a sparse curve is error-prone near the turn.
export function tideState(
  constituents: StationConstituent[],
  when: Date,
  datumOffsetM?: number
): "rising" | "falling" {
  const before = heightAt(constituents, new Date(when.getTime() - 300_000), datumOffsetM);
  const after = heightAt(constituents, new Date(when.getTime() + 300_000), datumOffsetM);
  return after >= before ? "rising" : "falling";
}
