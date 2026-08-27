import { db } from "../src/lib/db";
import { fetchHarmonicConstituents, fetchDatums } from "../src/lib/marine/coops";

// Monthly refresh of the CO-OPS station catalogue, harmonic constants and datums.
//
// Once a station is in here with constituents and a datum, the tide service switches from
// calling NOAA per request to reconstructing locally — so this script is what promotes a
// station from Stage 1 (passthrough) to Stage 2 (offline). That makes the migration a data
// change rather than a code change, and it can be done incrementally, station by station.
//
//   npm run tides:import               # all stations
//   npm run tides:import -- --limit 25 # a sample, for a first run

const MDAPI = "https://api.tidesandcurrents.noaa.gov/mdapi/prod/webapi";

type StationRow = {
  id: string;
  name: string;
  state?: string;
  lat: number;
  lng: number;
  type?: string;
  reference_id?: string;
};

async function main() {
  const limitIdx = process.argv.indexOf("--limit");
  const limit = limitIdx >= 0 ? Number(process.argv[limitIdx + 1]) : Infinity;

  const res = await fetch(`${MDAPI}/stations.json?type=tidepredictions`);
  if (!res.ok) throw new Error(`station list HTTP ${res.status}`);
  const { stations } = (await res.json()) as { stations: StationRow[] };

  console.log(`CO-OPS lists ${stations.length} tide-prediction stations.`);
  const target = stations.slice(0, Math.min(stations.length, limit));

  let harmonic = 0;
  let subordinate = 0;
  let failed = 0;

  for (const [i, s] of target.entries()) {
    // Two passes would be needed to satisfy the self-reference on reference_station_id if we
    // inserted it now, so the FK is filled in a second pass below.
    const isSubordinate = (s.type ?? "").toUpperCase() === "S";
    try {
      const datums = await fetchDatums(s.id);
      await db().query(
        `insert into tide_stations
           (id, name, state, lat, lon, station_type, mllw_to_msl_m, updated_at)
         values ($1, $2, $3, $4, $5, $6, $7, now())
         on conflict (id) do update set
           name = excluded.name, state = excluded.state,
           lat = excluded.lat, lon = excluded.lon,
           station_type = excluded.station_type,
           mllw_to_msl_m = excluded.mllw_to_msl_m,
           updated_at = now()`,
        [s.id, s.name, s.state ?? null, s.lat, s.lng,
         isSubordinate ? "subordinate" : "harmonic", datums.mllwToMslM]
      );

      if (!isSubordinate) {
        const constituents = await fetchHarmonicConstituents(s.id);
        if (constituents.length > 0) {
          await db().query(`delete from tide_constituents where station_id = $1`, [s.id]);
          for (const c of constituents) {
            await db().query(
              `insert into tide_constituents (station_id, name, amplitude_m, phase_deg, speed_deg_per_hr)
               values ($1, $2, $3, $4, 0)
               on conflict (station_id, name) do update set
                 amplitude_m = excluded.amplitude_m, phase_deg = excluded.phase_deg`,
              [s.id, c.name, c.amplitudeM, c.phaseDeg]
            );
          }
          harmonic++;
        }
      } else {
        subordinate++;
      }
    } catch (err) {
      failed++;
      console.warn(`  ${s.id} ${s.name}: ${err instanceof Error ? err.message : err}`);
    }

    if ((i + 1) % 25 === 0) console.log(`  ${i + 1}/${target.length}...`);
    // CO-OPS is a public service with no key and no published quota. Pacing the import is
    // simply good citizenship; nothing here is latency-sensitive.
    await new Promise((r) => setTimeout(r, 120));
  }

  // Second pass for subordinate stations' reference FK, now that every row exists.
  for (const s of target) {
    if (s.reference_id) {
      await db()
        .query(
          `update tide_stations set reference_station_id = $2
           where id = $1 and exists (select 1 from tide_stations where id = $2)`,
          [s.id, s.reference_id]
        )
        .catch(() => undefined);
    }
  }

  console.log(`\n  harmonic (offline-capable): ${harmonic}`);
  console.log(`  subordinate (passthrough) : ${subordinate}`);
  console.log(`  failed                    : ${failed}\n`);
  await db().end();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
