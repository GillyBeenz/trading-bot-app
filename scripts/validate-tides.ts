import { db } from "../src/lib/db";
import { fetchCurve, fetchHiLo, fetchHarmonicConstituents, fetchDatums } from "../src/lib/marine/coops";
import { reconstruct, findEvents } from "../src/lib/marine/tides/harmonic";

// Golden validation of the harmonic engine against NOAA's own published predictions.
//
// NOAA publishes the answer key: their prediction service is an exact, free, authoritative
// oracle for the same stations whose constants we reconstruct from. That makes tide
// correctness measurable rather than a matter of hope, which is unusual and worth
// exploiting fully.
//
//   npm run tides:validate
//   npm run tides:validate -- --year 2015   # a different point in the nodal cycle
//
// WHY THE YEAR MATTERS: the nodal factors f and u track an 18.6-year cycle. If they were
// wrong — or omitted entirely, the classic silent tide bug — a single year of validation
// would still pass, because the error is a slow amplitude drift the noise floor absorbs.
// Run this at two points roughly a decade apart. Passing both is what actually proves the
// nodal correction, and it is the one test that cannot be replaced by a unit test.

// Deliberately diverse: each entry breaks a different naive assumption.
const STATIONS: Array<{ id: string; name: string; why: string }> = [
  { id: "8443970", name: "Boston, MA",          why: "mixed semidiurnal, large range" },
  { id: "8410140", name: "Eastport, ME",        why: "Bay of Fundy approach, extreme range" },
  { id: "8761724", name: "Grand Isle, LA",      why: "diurnal — one high per day, breaks naive extrema finders" },
  { id: "9447130", name: "Seattle, WA",         why: "strong diurnal inequality" },
  { id: "9455920", name: "Anchorage, AK",       why: "very large range, high latitude" },
  { id: "1612340", name: "Honolulu, HI",        why: "small range, different constituent mix" },
  { id: "8557380", name: "Lewes, DE",           why: "shallow estuary — overtides test M4/M6" },
  { id: "9087044", name: "Gladstone, MI",       why: "Great Lakes — effectively non-tidal, degenerate path" },
];

const CURVE_RMSE_LIMIT_M = 0.03;
const CURVE_MAX_ERR_LIMIT_M = 0.10;
const EVENT_TIME_LIMIT_MIN = 6;
const EVENT_HEIGHT_LIMIT_M = 0.05;

async function validateStation(id: string, name: string, year: number) {
  const constituents = await fetchHarmonicConstituents(id);
  const { mllwToMslM } = await fetchDatums(id);

  if (constituents.length === 0) {
    return { id, name, skipped: "no harmonic constants (subordinate station)" };
  }
  if (mllwToMslM === null) {
    // Without Z0 the curve would be shape-correct but datum-shifted by up to a metre — the
    // single largest silent-wrongness risk in the product. Refuse rather than approximate.
    return { id, name, skipped: "no MSL/MLLW datum published" };
  }

  // A 30-day window is enough to exercise spring/neap and every major constituent beat
  // without downloading a year of 6-minute data per station.
  const start = new Date(Date.UTC(year, 5, 1));
  const end = new Date(Date.UTC(year, 5, 31));

  const [noaaCurve, noaaEvents] = await Promise.all([
    fetchCurve(id, start, end),
    fetchHiLo(id, start, end),
  ]);
  if (noaaCurve.length === 0) return { id, name, skipped: "no predictions returned" };

  // NOAA's 6-minute series is our sample grid, so both sides are evaluated at identical
  // instants and no interpolation error creeps into the comparison.
  const stepSeconds = 360;
  const ours = reconstruct(constituents, {
    start: new Date(noaaCurve[0].time),
    stepSeconds,
    count: noaaCurve.length,
    datumOffsetM: mllwToMslM,
  });

  let sumSq = 0;
  let maxErr = 0;
  for (let i = 0; i < noaaCurve.length; i++) {
    const err = ours[i].heightM - noaaCurve[i].heightM;
    sumSq += err * err;
    maxErr = Math.max(maxErr, Math.abs(err));
  }
  const rmse = Math.sqrt(sumSq / noaaCurve.length);

  // Events are found on a 1-minute grid: the parabolic vertex fit then lands well inside
  // NOAA's own 6-minute publication resolution.
  const fine = reconstruct(constituents, {
    start: new Date(noaaCurve[0].time),
    stepSeconds: 60,
    count: Math.floor((noaaCurve.length * stepSeconds) / 60),
    datumOffsetM: mllwToMslM,
  });
  const ourEvents = findEvents(fine);

  let worstTimeMin = 0;
  let worstHeightM = 0;
  let matched = 0;
  for (const expected of noaaEvents) {
    const want = Date.parse(expected.time);
    const near = ourEvents
      .filter((e) => e.type === expected.type)
      .map((e) => ({ e, dtMin: Math.abs(Date.parse(e.time) - want) / 60000 }))
      .sort((a, b) => a.dtMin - b.dtMin)[0];
    if (!near || near.dtMin > 60) continue;
    matched++;
    worstTimeMin = Math.max(worstTimeMin, near.dtMin);
    worstHeightM = Math.max(worstHeightM, Math.abs(near.e.heightM - expected.heightM));
  }

  const pass =
    rmse < CURVE_RMSE_LIMIT_M &&
    maxErr < CURVE_MAX_ERR_LIMIT_M &&
    worstTimeMin < EVENT_TIME_LIMIT_MIN &&
    worstHeightM < EVENT_HEIGHT_LIMIT_M &&
    matched >= noaaEvents.length - 2;

  return {
    id, name, pass, rmse, maxErr, worstTimeMin, worstHeightM,
    matched, expected: noaaEvents.length,
  };
}

async function main() {
  const yearIdx = process.argv.indexOf("--year");
  const year = yearIdx >= 0 ? Number(process.argv[yearIdx + 1]) : new Date().getUTCFullYear() - 1;

  console.log(`\nValidating harmonic reconstruction against NOAA predictions (June ${year})\n`);
  console.log(`  limits: RMSE < ${CURVE_RMSE_LIMIT_M} m, max < ${CURVE_MAX_ERR_LIMIT_M} m, `
    + `event time < ${EVENT_TIME_LIMIT_MIN} min, event height < ${EVENT_HEIGHT_LIMIT_M} m\n`);

  let failures = 0;
  for (const s of STATIONS) {
    try {
      const r = await validateStation(s.id, s.name, year);
      if ("skipped" in r) {
        console.log(`  SKIP  ${s.name.padEnd(18)} ${r.skipped}`);
        continue;
      }
      const mark = r.pass ? "PASS" : "FAIL";
      if (!r.pass) failures++;
      console.log(
        `  ${mark}  ${s.name.padEnd(18)} ` +
        `rmse=${r.rmse.toFixed(4)}m max=${r.maxErr.toFixed(4)}m ` +
        `dt=${r.worstTimeMin.toFixed(1)}min dh=${r.worstHeightM.toFixed(3)}m ` +
        `events=${r.matched}/${r.expected}`
      );
    } catch (err) {
      failures++;
      console.log(`  ERR   ${s.name.padEnd(18)} ${err instanceof Error ? err.message : err}`);
    }
    await new Promise((r) => setTimeout(r, 250));
  }

  console.log(
    failures === 0
      ? `\n  All stations within tolerance. Re-run with --year ${year - 10} to cover the nodal cycle.\n`
      : `\n  ${failures} station(s) outside tolerance.\n`
  );
  await db().end().catch(() => undefined);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
