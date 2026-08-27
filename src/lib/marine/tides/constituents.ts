// The 37 harmonic constituents NOAA publishes per station.
//
// Each is defined by Schureman coefficients over the astronomical arguments
// [T, s, h, p, N', p1], where:
//   T  = hour angle of the mean sun at Greenwich   (15.0        deg/hr)
//   s  = mean longitude of the moon                ( 0.54901653 deg/hr)
//   h  = mean longitude of the sun                 ( 0.04106864 deg/hr)
//   p  = longitude of lunar perigee                ( 0.00464183 deg/hr)
//   N' = negative longitude of the ascending node  ( 0.00220641 deg/hr)
//   p1 = longitude of solar perigee                ( 0.00000196 deg/hr)
//
// The equilibrium argument is V0 = T*cT + s*cS + h*cH + p*cP + N'*cN + p1*cP1 + offsetDeg.
//
// `speedDegPerHr` below is NOAA's own published speed for the constituent. It is
// redundant with the coefficients — and that is the point: the coefficients must
// reproduce it, which is asserted in tests. A transcription error in the coefficient
// table is otherwise invisible, because a wrong constituent still produces a smooth,
// plausible-looking curve.

export type NodalFormula =
  | "none" | "M2" | "O1" | "K1" | "K2" | "J1" | "OO1" | "MM" | "MF"
  | "M3" | "M4" | "M6" | "M8" | "MK3" | "2MK3" | "M1" | "L2";

export type Constituent = {
  name: string;
  /** [T, s, h, p, N', p1] */
  coeff: [number, number, number, number, number, number];
  offsetDeg: number;
  nodal: NodalFormula;
  /** NOAA's published speed, used as a cross-check on `coeff`. */
  speedDegPerHr: number;
};

export const RATES: [number, number, number, number, number, number] = [
  15.0, 0.54901653, 0.04106864, 0.00464183, 0.00220641, 0.00000196,
];

export function speedFromCoeff(coeff: Constituent["coeff"]): number {
  return coeff.reduce((sum, c, i) => sum + c * RATES[i], 0);
}

export const CONSTITUENTS: Constituent[] = [
  // --- Semidiurnal ---
  { name: "M2",   coeff: [2, -2,  2,  0, 0,  0], offsetDeg:   0, nodal: "M2",   speedDegPerHr: 28.9841042 },
  { name: "S2",   coeff: [2,  0,  0,  0, 0,  0], offsetDeg:   0, nodal: "none", speedDegPerHr: 30.0000000 },
  { name: "N2",   coeff: [2, -3,  2,  1, 0,  0], offsetDeg:   0, nodal: "M2",   speedDegPerHr: 28.4397295 },
  { name: "K2",   coeff: [2,  0,  2,  0, 0,  0], offsetDeg:   0, nodal: "K2",   speedDegPerHr: 30.0821373 },
  { name: "NU2",  coeff: [2, -3,  4, -1, 0,  0], offsetDeg:   0, nodal: "M2",   speedDegPerHr: 28.5125831 },
  { name: "MU2",  coeff: [2, -4,  4,  0, 0,  0], offsetDeg:   0, nodal: "M2",   speedDegPerHr: 27.9682084 },
  { name: "2N2",  coeff: [2, -4,  2,  2, 0,  0], offsetDeg:   0, nodal: "M2",   speedDegPerHr: 27.8953548 },
  { name: "LAM2", coeff: [2, -1,  0,  1, 0,  0], offsetDeg: 180, nodal: "M2",   speedDegPerHr: 29.4556253 },
  { name: "T2",   coeff: [2,  0, -1,  0, 0,  1], offsetDeg:   0, nodal: "none", speedDegPerHr: 29.9589333 },
  { name: "R2",   coeff: [2,  0,  1,  0, 0, -1], offsetDeg: 180, nodal: "none", speedDegPerHr: 30.0410667 },
  { name: "L2",   coeff: [2, -1,  2, -1, 0,  0], offsetDeg: 180, nodal: "L2",   speedDegPerHr: 29.5284789 },
  { name: "2SM2", coeff: [2,  2, -2,  0, 0,  0], offsetDeg:   0, nodal: "M2",   speedDegPerHr: 31.0158958 },

  // --- Diurnal ---
  { name: "K1",   coeff: [1,  0,  1,  0, 0,  0], offsetDeg: -90, nodal: "K1",   speedDegPerHr: 15.0410686 },
  { name: "O1",   coeff: [1, -2,  1,  0, 0,  0], offsetDeg:  90, nodal: "O1",   speedDegPerHr: 13.9430356 },
  { name: "P1",   coeff: [1,  0, -1,  0, 0,  0], offsetDeg:  90, nodal: "none", speedDegPerHr: 14.9589314 },
  { name: "Q1",   coeff: [1, -3,  1,  1, 0,  0], offsetDeg:  90, nodal: "O1",   speedDegPerHr: 13.3986609 },
  { name: "2Q1",  coeff: [1, -4,  1,  2, 0,  0], offsetDeg:  90, nodal: "O1",   speedDegPerHr: 12.8542862 },
  { name: "RHO1", coeff: [1, -3,  3, -1, 0,  0], offsetDeg:  90, nodal: "O1",   speedDegPerHr: 13.4715145 },
  { name: "M1",   coeff: [1, -1,  1,  0, 0,  0], offsetDeg:  90, nodal: "M1",   speedDegPerHr: 14.4920521 },
  { name: "J1",   coeff: [1,  1,  1, -1, 0,  0], offsetDeg: -90, nodal: "J1",   speedDegPerHr: 15.5854433 },
  { name: "OO1",  coeff: [1,  2,  1,  0, 0,  0], offsetDeg: -90, nodal: "OO1",  speedDegPerHr: 16.1391017 },
  { name: "S1",   coeff: [1,  0,  0,  0, 0,  0], offsetDeg:   0, nodal: "none", speedDegPerHr: 15.0000000 },

  // --- Long period ---
  { name: "MM",   coeff: [0,  1,  0, -1, 0,  0], offsetDeg:   0, nodal: "MM",   speedDegPerHr:  0.5443747 },
  { name: "MF",   coeff: [0,  2,  0,  0, 0,  0], offsetDeg:   0, nodal: "MF",   speedDegPerHr:  1.0980331 },
  { name: "MSF",  coeff: [0,  2, -2,  0, 0,  0], offsetDeg:   0, nodal: "M2",   speedDegPerHr:  1.0158958 },
  { name: "SSA",  coeff: [0,  0,  2,  0, 0,  0], offsetDeg:   0, nodal: "none", speedDegPerHr:  0.0821373 },
  { name: "SA",   coeff: [0,  0,  1,  0, 0,  0], offsetDeg:   0, nodal: "none", speedDegPerHr:  0.0410686 },

  // --- Overtides and compound (shallow water) ---
  { name: "M3",   coeff: [3, -3,  3,  0, 0,  0], offsetDeg:   0, nodal: "M3",   speedDegPerHr: 43.4761563 },
  { name: "M4",   coeff: [4, -4,  4,  0, 0,  0], offsetDeg:   0, nodal: "M4",   speedDegPerHr: 57.9682084 },
  { name: "M6",   coeff: [6, -6,  6,  0, 0,  0], offsetDeg:   0, nodal: "M6",   speedDegPerHr: 86.9523127 },
  { name: "M8",   coeff: [8, -8,  8,  0, 0,  0], offsetDeg:   0, nodal: "M8",   speedDegPerHr: 115.9364169 },
  { name: "MN4",  coeff: [4, -5,  4,  1, 0,  0], offsetDeg:   0, nodal: "M4",   speedDegPerHr: 57.4238337 },
  { name: "MS4",  coeff: [4, -2,  2,  0, 0,  0], offsetDeg:   0, nodal: "M2",   speedDegPerHr: 58.9841042 },
  { name: "MK3",  coeff: [3, -2,  3,  0, 0,  0], offsetDeg: -90, nodal: "MK3",  speedDegPerHr: 44.0251729 },
  { name: "2MK3", coeff: [3, -4,  3,  0, 0,  0], offsetDeg:  90, nodal: "2MK3", speedDegPerHr: 42.9271398 },
  { name: "S4",   coeff: [4,  0,  0,  0, 0,  0], offsetDeg:   0, nodal: "none", speedDegPerHr: 60.0000000 },
  { name: "S6",   coeff: [6,  0,  0,  0, 0,  0], offsetDeg:   0, nodal: "none", speedDegPerHr: 90.0000000 },
];

export const CONSTITUENTS_BY_NAME = new Map(CONSTITUENTS.map((c) => [c.name, c]));
