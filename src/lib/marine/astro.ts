import SunCalc from "suncalc";

// Sun and moon are pure astronomy: no upstream call, no data licence, no cache. That makes
// a third of the product's feature list free of both cost and legal exposure, and it is why
// /v1/marine/astro can be offered on the free tier without touching an upstream.

export type SunBlock = {
  src: "calc";
  sunrise: string | null;
  sunset: string | null;
  solar_noon: string | null;
  civil: { dawn: string | null; dusk: string | null };
  nautical: { dawn: string | null; dusk: string | null };
  astronomical: { dawn: string | null; dusk: string | null };
  golden_hour: { morning_end: string | null; evening_start: string | null };
  day_length_s: number | null;
  // Above the polar circles, sunrise and sunset genuinely do not exist for part of the
  // year. That is not an error and must not be reported as one — the nulls above are
  // explained by this field rather than left unexplained.
  polar_state: "normal" | "polar_day" | "polar_night";
};

export type MoonBlock = {
  src: "calc";
  phase: number;
  phase_name: string;
  illumination: number;
  rise: string | null;
  set: string | null;
  always_up: boolean;
  always_down: boolean;
};

// SunCalc signals "this event does not occur today" with an Invalid Date rather than null,
// which passes a truthiness check and then serialises as null via toISOString throwing.
// Every SunCalc time goes through here.
function iso(d: Date | undefined | null): string | null {
  if (!d) return null;
  const t = d.getTime();
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

function phaseName(phase: number): string {
  if (phase < 0.03 || phase > 0.97) return "new";
  if (phase < 0.22) return "waxing_crescent";
  if (phase < 0.28) return "first_quarter";
  if (phase < 0.47) return "waxing_gibbous";
  if (phase < 0.53) return "full";
  if (phase < 0.72) return "waning_gibbous";
  if (phase < 0.78) return "last_quarter";
  return "waning_crescent";
}

export function computeSun(date: Date, lat: number, lon: number): SunBlock {
  const t = SunCalc.getTimes(date, lat, lon);
  const sunrise = iso(t.sunrise);
  const sunset = iso(t.sunset);

  // Distinguishing polar day from polar night matters for the watch face: one should render
  // a permanently-up sun, the other a permanently-down one, and they are not interchangeable.
  // Solar altitude at local solar noon is the unambiguous discriminator.
  let polar_state: SunBlock["polar_state"] = "normal";
  if (!sunrise || !sunset) {
    const noon = t.solarNoon && !Number.isNaN(t.solarNoon.getTime()) ? t.solarNoon : date;
    const altitude = SunCalc.getPosition(noon, lat, lon).altitude;
    polar_state = altitude > 0 ? "polar_day" : "polar_night";
  }

  const day_length_s =
    sunrise && sunset
      ? Math.round((new Date(sunset).getTime() - new Date(sunrise).getTime()) / 1000)
      : polar_state === "polar_day"
        ? 86400
        : polar_state === "polar_night"
          ? 0
          : null;

  return {
    src: "calc",
    sunrise,
    sunset,
    solar_noon: iso(t.solarNoon),
    civil: { dawn: iso(t.dawn), dusk: iso(t.dusk) },
    nautical: { dawn: iso(t.nauticalDawn), dusk: iso(t.nauticalDusk) },
    astronomical: { dawn: iso(t.nightEnd), dusk: iso(t.night) },
    golden_hour: { morning_end: iso(t.goldenHourEnd), evening_start: iso(t.goldenHour) },
    day_length_s,
    polar_state,
  };
}

export function computeMoon(date: Date, lat: number, lon: number): MoonBlock {
  const illum = SunCalc.getMoonIllumination(date);
  const times = SunCalc.getMoonTimes(date, lat, lon);
  return {
    src: "calc",
    phase: Number(illum.phase.toFixed(3)),
    phase_name: phaseName(illum.phase),
    illumination: Number(illum.fraction.toFixed(3)),
    rise: iso(times.rise),
    set: iso(times.set),
    // The moon's ~24h50m cycle means it legitimately neither rises nor sets on some days at
    // any latitude, not just polar ones.
    always_up: Boolean((times as { alwaysUp?: boolean }).alwaysUp),
    always_down: Boolean((times as { alwaysDown?: boolean }).alwaysDown),
  };
}
