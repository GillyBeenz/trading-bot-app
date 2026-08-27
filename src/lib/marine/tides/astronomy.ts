import type { NodalFormula } from "./constituents";

// Schureman (Special Publication 98) astronomical arguments and nodal corrections.
//
// The nodal factors f and u vary over the moon's 18.6-year nodal cycle. Omitting them —
// setting f=1, u=0 — is the classic silent tide bug: it costs about 4% of amplitude on M2
// and considerably more on the lunar diurnals, but it is INVISIBLE in a single-year test
// because the error is a slow drift the noise floor absorbs. It only shows up when
// validation spans a nodal cycle, which is why the golden test fixtures deliberately
// include years roughly a decade apart.

const DEG = Math.PI / 180;
const sinD = (deg: number) => Math.sin(deg * DEG);
const cosD = (deg: number) => Math.cos(deg * DEG);
const norm360 = (deg: number) => ((deg % 360) + 360) % 360;

export type AstroArgs = {
  /** Hour angle of the mean sun at Greenwich, degrees. */
  T: number;
  /** Mean longitude of the moon. */
  s: number;
  /** Mean longitude of the sun. */
  h: number;
  /** Longitude of lunar perigee. */
  p: number;
  /** NEGATIVE longitude of the ascending node (N' = -N), matching the coefficient table. */
  Nprime: number;
  /** Longitude of solar perigee. */
  p1: number;
  /** Longitude of the ascending node itself, in degrees — used by the nodal formulas. */
  N: number;
};

const MS_PER_DAY = 86_400_000;
// Julian centuries are measured from 1900-01-00.5 ET (JD 2415020.0), Schureman's epoch.
const EPOCH_1900_MS = Date.UTC(1899, 11, 31, 12, 0, 0);

export function astroArgs(date: Date): AstroArgs {
  const t = (date.getTime() - EPOCH_1900_MS) / MS_PER_DAY / 36525;
  const t2 = t * t;
  const t3 = t2 * t;

  const s = 277.0248 + 481267.8906 * t + 0.0020 * t2 + 0.0000020 * t3;
  const h = 280.1895 + 36000.7689 * t + 0.000303 * t2;
  const p = 334.3853 + 4069.0340 * t - 0.010340 * t2 - 0.0000120 * t3;
  const N = 259.1833 - 1934.1420 * t + 0.002078 * t2 + 0.0000022 * t3;
  const p1 = 281.2208 + 1.7192 * t + 0.000450 * t2 + 0.0000030 * t3;

  // At 00:00 UT the mean sun is at lower transit over Greenwich, so its hour angle is 180.
  const utHours =
    date.getUTCHours() + date.getUTCMinutes() / 60 + date.getUTCSeconds() / 3600 +
    date.getUTCMilliseconds() / 3_600_000;
  const T = 15 * utHours + 180;

  return {
    T: norm360(T),
    s: norm360(s),
    h: norm360(h),
    p: norm360(p),
    Nprime: norm360(-N),
    p1: norm360(p1),
    N: norm360(N),
  };
}

export type NodalCorrection = { f: number; u: number };

// Base nodal formulas. Compound constituents are products of these, because a compound
// tide is literally a product of its parent tides — so its amplitude factor multiplies
// and its phase correction adds.
function baseM2(N: number): NodalCorrection {
  return {
    f: 1.0004 - 0.0373 * cosD(N) + 0.0002 * cosD(2 * N),
    u: -2.14 * sinD(N),
  };
}

function baseO1(N: number): NodalCorrection {
  return {
    f: 1.0089 + 0.1871 * cosD(N) - 0.0147 * cosD(2 * N) + 0.0014 * cosD(3 * N),
    u: 10.80 * sinD(N) - 1.34 * sinD(2 * N) + 0.19 * sinD(3 * N),
  };
}

function baseK1(N: number): NodalCorrection {
  return {
    f: 1.0060 + 0.1150 * cosD(N) - 0.0088 * cosD(2 * N) + 0.0006 * cosD(3 * N),
    u: -8.86 * sinD(N) + 0.68 * sinD(2 * N) - 0.07 * sinD(3 * N),
  };
}

export function nodalCorrection(formula: NodalFormula, a: AstroArgs): NodalCorrection {
  const N = a.N;
  const m2 = baseM2(N);
  const o1 = baseO1(N);
  const k1 = baseK1(N);

  switch (formula) {
    case "none":
      return { f: 1, u: 0 };
    case "M2":
      return m2;
    case "O1":
      return o1;
    case "K1":
      return k1;
    case "K2":
      return {
        f: 1.0241 + 0.2863 * cosD(N) + 0.0083 * cosD(2 * N) - 0.0015 * cosD(3 * N),
        u: -17.74 * sinD(N) + 0.68 * sinD(2 * N) - 0.04 * sinD(3 * N),
      };
    case "J1":
      return {
        f: 1.0129 + 0.1676 * cosD(N) - 0.0170 * cosD(2 * N) + 0.0016 * cosD(3 * N),
        u: -12.94 * sinD(N) + 1.34 * sinD(2 * N) - 0.19 * sinD(3 * N),
      };
    case "OO1":
      return {
        f: 1.1027 + 0.6504 * cosD(N) + 0.0317 * cosD(2 * N) - 0.0014 * cosD(3 * N),
        u: -36.68 * sinD(N) + 4.02 * sinD(2 * N) - 0.57 * sinD(3 * N),
      };
    case "MM":
      return { f: 1.0000 - 0.1300 * cosD(N) + 0.0013 * cosD(2 * N), u: 0 };
    case "MF":
      return {
        f: 1.0429 + 0.4135 * cosD(N) - 0.0040 * cosD(2 * N),
        u: -23.74 * sinD(N) + 2.68 * sinD(2 * N) - 0.38 * sinD(3 * N),
      };

    // Overtides of M2: f multiplies, u adds, once per power.
    case "M3":
      return { f: Math.pow(m2.f, 1.5), u: 1.5 * m2.u };
    case "M4":
      return { f: m2.f * m2.f, u: 2 * m2.u };
    case "M6":
      return { f: Math.pow(m2.f, 3), u: 3 * m2.u };
    case "M8":
      return { f: Math.pow(m2.f, 4), u: 4 * m2.u };

    // Compounds.
    case "MK3":
      return { f: m2.f * k1.f, u: m2.u + k1.u };
    case "2MK3":
      return { f: m2.f * m2.f * k1.f, u: 2 * m2.u - k1.u };

    // M1 and L2 have nodal factors that depend on the lunar perigee as well as the node,
    // via Schureman's Q and R corrections. Both are small constituents (typically under a
    // couple of centimetres), so we use the documented same-species approximation rather
    // than the full expansion. If a golden test at an estuary station ever fails on L2
    // specifically, this is the first place to look.
    case "M1":
      return o1;
    case "L2":
      return m2;
  }
}
