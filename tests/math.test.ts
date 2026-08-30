import { test } from "node:test";
import assert from "node:assert/strict";

import { CONSTITUENTS, speedFromCoeff } from "../src/lib/marine/tides/constituents.ts";
import { astroArgs, nodalCorrection } from "../src/lib/marine/tides/astronomy.ts";
import { reconstruct, findEvents } from "../src/lib/marine/tides/harmonic.ts";
import { toUV, fromUV, meanVector, bearingDelta } from "../src/lib/marine/vectors.ts";
import { haversineM, snapToTile, bearingToCardinal } from "../src/lib/marine/geo.ts";
import { computeSun, computeMoon } from "../src/lib/marine/astro.ts";
import { longitudeBox, normaliseLongitude } from "../src/lib/marine/tides/stations.ts";
import { timeAxis, toIsoUtc } from "../src/lib/marine/forecast.ts";
import {
  UNIT_LABELS, convertSpeed, convertHeight, convertTemp, convertPressure, convertSeries,
} from "../src/lib/marine/units.ts";

// ---------------------------------------------------------------------------
// Constituent table
// ---------------------------------------------------------------------------

// The Doodson coefficients and NOAA's published speed are two independent statements about
// the same constituent. If they agree to 1e-6 deg/hr across all 37, the coefficient table
// was transcribed correctly. This is the check that makes a silent transcription error —
// which would otherwise still produce a smooth, plausible curve — impossible to miss.
test("every constituent's coefficients reproduce NOAA's published speed", () => {
  for (const c of CONSTITUENTS) {
    const derived = speedFromCoeff(c.coeff);
    assert.ok(
      Math.abs(derived - c.speedDegPerHr) < 1e-6,
      `${c.name}: coefficients give ${derived}, NOAA publishes ${c.speedDegPerHr}`
    );
  }
});

test("constituent names are unique", () => {
  const names = CONSTITUENTS.map((c) => c.name);
  assert.equal(new Set(names).size, names.length);
});

test("the 37 NOAA constituents are all present", () => {
  assert.equal(CONSTITUENTS.length, 37);
  for (const required of ["M2", "S2", "N2", "K1", "O1", "P1", "Q1", "K2", "M4", "M6"]) {
    assert.ok(CONSTITUENTS.some((c) => c.name === required), `missing ${required}`);
  }
});

// ---------------------------------------------------------------------------
// Nodal corrections
// ---------------------------------------------------------------------------

test("M2 nodal factor varies across the 18.6-year cycle", () => {
  // If f were hardcoded to 1 — the classic silent tide bug — these would be equal.
  // Schureman's M2 amplitude factor ranges roughly 0.963..1.038.
  const samples = [2015, 2020, 2025, 2034].map((y) => {
    const a = astroArgs(new Date(Date.UTC(y, 6, 1)));
    return nodalCorrection("M2", a).f;
  });
  const spread = Math.max(...samples) - Math.min(...samples);
  assert.ok(spread > 0.03, `M2 nodal factor barely moves (spread ${spread}) — is f hardcoded?`);
  for (const f of samples) assert.ok(f > 0.95 && f < 1.05, `M2 f out of range: ${f}`);
});

test("solar constituents take no nodal correction", () => {
  const a = astroArgs(new Date(Date.UTC(2026, 0, 1)));
  const { f, u } = nodalCorrection("none", a);
  assert.equal(f, 1);
  assert.equal(u, 0);
});

test("compound nodal factors are products of their parents", () => {
  const a = astroArgs(new Date(Date.UTC(2026, 3, 15)));
  const m2 = nodalCorrection("M2", a);
  const m4 = nodalCorrection("M4", a);
  assert.ok(Math.abs(m4.f - m2.f * m2.f) < 1e-12);
  assert.ok(Math.abs(m4.u - 2 * m2.u) < 1e-12);
});

test("astronomical arguments stay in range", () => {
  for (const y of [1990, 2026, 2050]) {
    const a = astroArgs(new Date(Date.UTC(y, 5, 15, 7, 30)));
    for (const [k, v] of Object.entries(a)) {
      assert.ok(v >= 0 && v < 360, `${k}=${v} out of [0,360)`);
    }
  }
});

// ---------------------------------------------------------------------------
// Harmonic reconstruction
// ---------------------------------------------------------------------------

test("a pure M2 tide has the right period and alternating extrema", () => {
  const start = new Date(Date.UTC(2026, 5, 1));
  const points = reconstruct([{ name: "M2", amplitudeM: 1.5, phaseDeg: 0 }], {
    start,
    stepSeconds: 60,
    count: 60 * 24 * 3,
  });
  const events = findEvents(points);

  // M2's period is 12.4206 hours: one high and one low per period, so 2 * 72 / 12.4206
  // is about 11.6 extrema over three days.
  assert.ok(events.length >= 11 && events.length <= 13, `got ${events.length} events`);

  for (let i = 1; i < events.length; i++) {
    assert.notEqual(events[i].type, events[i - 1].type, "extrema must alternate high/low");
  }

  // Consecutive highs should be one M2 period apart.
  const highs = events.filter((e) => e.type === "high");
  for (let i = 1; i < highs.length; i++) {
    const gapHours =
      (Date.parse(highs[i].time) - Date.parse(highs[i - 1].time)) / 3_600_000;
    assert.ok(Math.abs(gapHours - 12.4206) < 0.05, `high-to-high gap ${gapHours}h`);
  }

  // Peaks sit at f * A, not at A: the nodal factor scales the amplitude. Asserting
  // against f * A rather than A is what proves the correction is actually applied —
  // against a bare 1.5 this test would only pass if f were (wrongly) hardcoded to 1.
  const f = nodalCorrection("M2", astroArgs(start)).f;
  assert.ok(f > 0.95 && f < 1.05 && Math.abs(f - 1) > 0.005, `implausible f: ${f}`);
  for (const e of events) {
    const expected = (e.type === "high" ? 1 : -1) * 1.5 * f;
    assert.ok(Math.abs(e.heightM - expected) < 0.01, `${e.type} at ${e.heightM}, expected ${expected}`);
  }
});

test("the datum offset shifts the whole curve", () => {
  const start = new Date(Date.UTC(2026, 5, 1));
  const args = { start, stepSeconds: 600, count: 144 };
  const base = reconstruct([{ name: "M2", amplitudeM: 1, phaseDeg: 0 }], args);
  const shifted = reconstruct([{ name: "M2", amplitudeM: 1, phaseDeg: 0 }], {
    ...args,
    datumOffsetM: 2.5,
  });
  for (let i = 0; i < base.length; i++) {
    assert.ok(Math.abs(shifted[i].heightM - base[i].heightM - 2.5) < 1e-9);
  }
});

test("a diurnal-dominant station produces roughly one high per day", () => {
  // K1 + O1 with no semidiurnal energy — the Gulf of Mexico case that breaks naive
  // extrema finders that assume two highs a day.
  const points = reconstruct(
    [
      { name: "K1", amplitudeM: 0.45, phaseDeg: 30 },
      { name: "O1", amplitudeM: 0.42, phaseDeg: 10 },
    ],
    { start: new Date(Date.UTC(2026, 2, 10)), stepSeconds: 60, count: 60 * 24 * 4 }
  );
  const highs = findEvents(points).filter((e) => e.type === "high");
  assert.ok(highs.length >= 3 && highs.length <= 6, `got ${highs.length} highs in 4 days`);
});

test("a near-flat station produces no spurious events", () => {
  // Great Lakes stations are effectively non-tidal. Without a prominence floor,
  // floating-point noise would manufacture extrema here.
  const points = reconstruct([{ name: "M2", amplitudeM: 0.002, phaseDeg: 0 }], {
    start: new Date(Date.UTC(2026, 5, 1)),
    stepSeconds: 60,
    count: 60 * 24 * 2,
  });
  assert.equal(findEvents(points).length, 0);
});

test("unknown constituents are skipped, not guessed at", () => {
  const withJunk = reconstruct(
    [
      { name: "M2", amplitudeM: 1, phaseDeg: 0 },
      { name: "NOT_A_REAL_CONSTITUENT", amplitudeM: 5, phaseDeg: 0 },
    ],
    { start: new Date(Date.UTC(2026, 5, 1)), stepSeconds: 600, count: 72 }
  );
  const clean = reconstruct([{ name: "M2", amplitudeM: 1, phaseDeg: 0 }], {
    start: new Date(Date.UTC(2026, 5, 1)),
    stepSeconds: 600,
    count: 72,
  });
  for (let i = 0; i < clean.length; i++) {
    assert.ok(Math.abs(withJunk[i].heightM - clean[i].heightM) < 1e-12);
  }
});

// ---------------------------------------------------------------------------
// Direction vectors — the wraparound bug
// ---------------------------------------------------------------------------

test("speed/bearing survives a round trip through u/v", () => {
  for (let bearing = 0; bearing < 360; bearing += 7) {
    const { u, v } = toUV(9.3, bearing);
    const back = fromUV(u, v);
    assert.ok(Math.abs(back.speed - 9.3) < 1e-9, `speed at ${bearing}`);
    assert.ok(Math.abs(bearingDelta(bearing, back.bearing)) < 1e-6, `bearing at ${bearing}`);
  }
});

test("averaging bearings across north gives north, not south", () => {
  // The canonical bug: arithmetic mean of 350 and 10 is 180, the exact opposite.
  const mean = meanVector([
    { speed: 5, bearing: 350, weight: 1 },
    { speed: 5, bearing: 10, weight: 1 },
  ]);
  assert.ok(Math.abs(bearingDelta(0, mean.bearing)) < 1e-6, `got ${mean.bearing}`);
});

test("weighting shifts the mean toward the heavier sample", () => {
  const mean = meanVector([
    { speed: 5, bearing: 0, weight: 3 },
    { speed: 5, bearing: 90, weight: 1 },
  ]);
  assert.ok(mean.bearing > 0 && mean.bearing < 45, `got ${mean.bearing}`);
});

test("calm air reports no direction rather than an arbitrary one", () => {
  assert.deepEqual(fromUV(0, 0), { speed: 0, bearing: 0 });
});

test("cardinal points map correctly", () => {
  assert.equal(bearingToCardinal(0), "N");
  assert.equal(bearingToCardinal(359), "N");
  assert.equal(bearingToCardinal(90), "E");
  assert.equal(bearingToCardinal(247.5), "WSW");
});

// ---------------------------------------------------------------------------
// Geo
// ---------------------------------------------------------------------------

test("haversine matches known distances", () => {
  // Boston to New York, about 306 km.
  const d = haversineM({ lat: 42.3601, lon: -71.0589 }, { lat: 40.7128, lon: -74.006 });
  assert.ok(Math.abs(d - 306_000) < 5_000, `got ${d} m`);
});

test("tile snapping collapses nearby coordinates onto one key", () => {
  // GPS jitter of a few hundred metres must not produce a cache miss.
  assert.equal(snapToTile(42.3601, -71.0589), snapToTile(42.3612, -71.0601));
  // But genuinely different locations must not collide.
  assert.notEqual(snapToTile(42.36, -71.06), snapToTile(42.5, -71.06));
});

test("tile snapping is stable across the antimeridian and equator signs", () => {
  assert.equal(typeof snapToTile(-0.001, 179.999), "string");
  assert.equal(snapToTile(0, 0), snapToTile(-0.001, 0.001));
});

// ---------------------------------------------------------------------------
// Astronomy — the polar cases that crash naive implementations
// ---------------------------------------------------------------------------

test("sunrise and sunset are sane at mid latitudes", () => {
  const sun = computeSun(new Date(Date.UTC(2026, 5, 21, 12)), 42.36, -71.06);
  assert.equal(sun.polar_state, "normal");
  assert.ok(sun.sunrise && sun.sunset);
  // Boston's longest day is a bit over 15 hours.
  assert.ok(sun.day_length_s! > 14 * 3600 && sun.day_length_s! < 16 * 3600);
});

test("polar day is reported as polar day, not as an error", () => {
  const sun = computeSun(new Date(Date.UTC(2026, 5, 21, 12)), 78.9, 11.9); // Svalbard, midsummer
  assert.equal(sun.polar_state, "polar_day");
  assert.equal(sun.sunrise, null);
  assert.equal(sun.sunset, null);
  assert.equal(sun.day_length_s, 86400);
});

test("polar night is distinguished from polar day", () => {
  const sun = computeSun(new Date(Date.UTC(2026, 11, 21, 12)), 78.9, 11.9); // Svalbard, midwinter
  assert.equal(sun.polar_state, "polar_night");
  assert.equal(sun.day_length_s, 0);
});

test("Antarctic summer does not crash and reports polar day", () => {
  const sun = computeSun(new Date(Date.UTC(2026, 0, 15, 12)), -77.85, 166.7); // McMurdo
  assert.equal(sun.polar_state, "polar_day");
});

test("moon phase and illumination are in range everywhere we ask", () => {
  for (const lat of [-89, -45, 0, 45, 89]) {
    const moon = computeMoon(new Date(Date.UTC(2026, 7, 27, 12)), lat, 0);
    assert.ok(moon.phase >= 0 && moon.phase <= 1, `phase ${moon.phase} at lat ${lat}`);
    assert.ok(moon.illumination >= 0 && moon.illumination <= 1);
    assert.ok(typeof moon.phase_name === "string" && moon.phase_name.length > 0);
  }
});

test("a full moon is named and illuminated as one", () => {
  // 2026-08-28 is a full moon.
  const moon = computeMoon(new Date(Date.UTC(2026, 7, 28, 9, 19)), 0, 0);
  assert.ok(moon.illumination > 0.98, `illumination ${moon.illumination}`);
  assert.equal(moon.phase_name, "full");
});

// ---------------------------------------------------------------------------
// Longitude boxes across the antimeridian
// ---------------------------------------------------------------------------

test("a longitude box that doesn't cross the antimeridian is left alone", () => {
  const box = longitudeBox(-71.06, 1.5);
  assert.equal(box.wraps, false);
  assert.ok(Math.abs(box.west - -72.56) < 1e-9);
  assert.ok(Math.abs(box.east - -69.56) < 1e-9);
});

test("a box crossing +180 wraps and normalises both bounds", () => {
  // Aleutian case: a station at -179.5 is ~60 km from 179.9 and must be found.
  const box = longitudeBox(179.9, 1.5);
  assert.equal(box.wraps, true);
  assert.ok(Math.abs(box.west - 178.4) < 1e-9);
  assert.ok(Math.abs(box.east - -178.6) < 1e-9, `east ${box.east}`);
  // The wrapped clause is (lon >= west or lon <= east): -179.5 satisfies the second half.
  assert.ok(-179.5 <= box.east);
  // And a station well away from the box must not satisfy either half.
  assert.ok(!(0 >= box.west || 0 <= box.east));
});

test("a box crossing -180 wraps the other way", () => {
  const box = longitudeBox(-179.9, 1.5);
  assert.equal(box.wraps, true);
  assert.ok(Math.abs(box.west - 178.6) < 1e-9, `west ${box.west}`);
  assert.ok(Math.abs(box.east - -178.4) < 1e-9, `east ${box.east}`);
  assert.ok(179.5 >= box.west);
});

test("a box wider than the globe clamps instead of wrapping", () => {
  // Near the poles the cos() term blows the box up; it must not invert into a clause
  // that matches nothing.
  const box = longitudeBox(0, 200);
  assert.equal(box.wraps, false);
  assert.equal(box.west, -180);
  assert.equal(box.east, 180);
});

test("longitude normalisation is stable at the boundaries", () => {
  assert.equal(normaliseLongitude(181), -179);
  assert.equal(normaliseLongitude(-181), 179);
  assert.equal(normaliseLongitude(0), 0);
  assert.equal(normaliseLongitude(180), -180);
});

// ---------------------------------------------------------------------------
// Time axis — the lossy optimisation must verify its own assumption
// ---------------------------------------------------------------------------

test("upstream timestamps are normalised to full ISO-8601 instants", () => {
  // Open-Meteo returns "2026-08-27T15:00" — no seconds, no zone. Parsed as local time it
  // shifts the whole series by the server's offset, a bug invisible on a UTC machine.
  // And seconds are not optional in practice: "2026-08-27T15:00Z" is valid ISO-8601 but
  // Java's Instant.parse rejects it, so every JVM client would need a workaround.
  assert.equal(toIsoUtc("2026-08-27T15:00"), "2026-08-27T15:00:00Z");
  assert.equal(toIsoUtc("2026-08-27T15:00:00Z"), "2026-08-27T15:00:00Z");
  assert.equal(
    Date.parse(toIsoUtc("2026-08-27T15:00")),
    Date.UTC(2026, 7, 27, 15, 0, 0)
  );
  // Matches Java's ISO_INSTANT shape: date, T, HH:MM:SS, Z.
  assert.match(toIsoUtc("2026-08-27T15:00"), /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
});

test("regular hourly timestamps collapse to t0 + step + n", () => {
  const axis = timeAxis(
    ["2026-08-27T15:00", "2026-08-27T16:00", "2026-08-27T17:00"],
    3600
  );
  assert.equal(axis.t0, "2026-08-27T15:00:00Z");
  assert.equal(axis.step_s, 3600);
  assert.equal(axis.n, 3);
  assert.ok(!("time" in axis), "regular series must not carry a redundant time array");
});

test("an irregular series keeps its timestamps rather than lying about them", () => {
  // If the upstream ever switches resolution mid-range, t0 + step would place every
  // value on a wrong instant with nothing in the response to reveal it.
  const axis = timeAxis(
    ["2026-08-27T15:00", "2026-08-27T16:00", "2026-08-27T19:00"],
    3600
  );
  assert.equal(axis.step_s, null);
  assert.equal(axis.n, 3);
  assert.deepEqual((axis as { time?: string[] }).time, [
    "2026-08-27T15:00:00Z",
    "2026-08-27T16:00:00Z",
    "2026-08-27T19:00:00Z",
  ]);
});

test("a three-hourly series reports its real step, not the expected one", () => {
  const axis = timeAxis(
    ["2026-08-27T15:00", "2026-08-27T18:00", "2026-08-27T21:00"],
    3600
  );
  assert.equal(axis.step_s, 10800);
});

test("an empty series is reported as empty, not as a single null instant", () => {
  const axis = timeAxis([], 3600);
  assert.equal(axis.t0, null);
  assert.equal(axis.n, 0);
});

// ---------------------------------------------------------------------------
// Unit presets
// ---------------------------------------------------------------------------

test("the marine preset is knots with metres and Celsius", () => {
  // This is the convention real marine users work in, and neither metric nor imperial
  // produces it — which is exactly why the preset exists.
  assert.equal(UNIT_LABELS.marine.speed, "kt");
  assert.equal(UNIT_LABELS.marine.height, "m");
  assert.equal(UNIT_LABELS.marine.temp, "C");

  assert.equal(convertSpeed(10, "marine"), 19.4);   // m/s -> kt
  assert.equal(convertHeight(1.5, "marine"), 1.5);  // stays metres
  assert.equal(convertTemp(22.4, "marine"), 22.4);  // stays Celsius
  assert.equal(convertPressure(1013.2, "marine"), 1013.2);
});

test("metric keeps m/s, imperial converts everything", () => {
  assert.equal(convertSpeed(10, "metric"), 10);
  assert.equal(convertSpeed(10, "imperial"), 19.4);
  assert.equal(convertTemp(0, "imperial"), 32);
  assert.equal(convertHeight(1, "imperial"), 3.28);
});

test("unit conversion preserves nulls rather than turning them into zero", () => {
  // An upstream model legitimately returns null for a variable at a given step. A null
  // that silently became 32 F would be indistinguishable from a real reading.
  const out = convertSeries([1.5, null, 3.0], convertHeight, "imperial");
  assert.equal(out[1], null);
  assert.equal(out[0], 4.92);
});
