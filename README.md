# Marine & Weather Point API

One call returns everything a watch face needs for a GPS coordinate: weather, wind, waves,
tides, sunrise/sunset and moon.

Structured to match [`cbamrates-api`](https://github.com/GillyBeenz/cbamrates-api) — Next.js
App Router, TypeScript, Supabase Postgres, key-per-customer auth with tiered metering — so
the commercial layer is the same code you already run, against its own Supabase project.

## Endpoints

| Route | What it returns |
|---|---|
| `GET /api/v1/marine/forecast` | Everything: current, hourly, marine, tides, sun, moon |
| `GET /api/v1/marine/tides` | Tides only |
| `GET /api/v1/marine/astro` | Sun and moon only — pure computation, no upstream |
| `GET /api/v1/marine/health` | Unauthenticated liveness |

```
curl -H "Authorization: Bearer marine_live_..." \
  "https://<host>/api/v1/marine/forecast?lat=42.36&lon=-71.06&hours=48&units=metric"
```

Parameters: `lat`, `lon` (required); `hours` (1–168, default 48); `units`
(`metric`|`imperial`|`marine`); `include` (comma-separated subset of
`current,hourly,marine,tides,sun,moon`).

`units=marine` is the convention actual marine users work in — wind in **knots**, waves in
**metres**, temperature in **Celsius**. Neither metric nor imperial produces that mix, so
it is a real preset rather than a convenience: metric gives m/s for wind, imperial gives
feet and Fahrenheit for everything else.

Send `If-None-Match` with the previous `ETag` to get a `304` with no body — the largest
battery saving available to a polling watch face, and 304s are never billed.

## Data sources and licensing

Everything here is public-domain or CC-BY-4.0, deliberately: all of it can legally be
resold. Nothing is scraped.

| Source | Licence | Commercial resale |
|---|---|---|
| NOAA CO-OPS (tides) | US Government work, public domain | Yes |
| NOAA GFS / GFS-Wave | US Government work, public domain | Yes |
| DWD ICON | CC-BY-4.0 | Yes, with attribution |
| Sun / moon | Computed — no source | N/A |

Attribution is embedded in a `sources` block in **every response**, because CC-BY obliges
us to pass it downstream, and a machine-readable block is the only way a client can comply
in turn.

**The hosted Open-Meteo free tier is non-commercial only.** Stage 1 uses it legitimately for
personal use. Before charging anyone, self-host it (see Roadmap) and repoint
`OPEN_METEO_*_URL`. Run it unmodified in its own container over localhost — an arm's-length
process boundary — so AGPLv3 §13 stays manageable. **Never patch open-meteo.**

Not for navigation.

## Setup

```bash
npm install
cp .env.example .env.local          # fill in Supabase + Upstash
psql "$SUPABASE_DB_URL" -f supabase/migrations/0001_init.sql
npm run keys:issue -- --email you@example.com --tier pro --rate 60
npm run dev                          # http://localhost:3300
```

Tides need the station catalogue:

```bash
npm run tides:import -- --limit 25   # sample first; drop --limit for all ~3,000
```

## Testing

```bash
npm test              # pure math — no network required
npm run typecheck
npm run smoke -- --base http://localhost:3300 --key marine_live_...
npm run tides:validate                    # harmonic engine vs NOAA's own predictions
npm run tides:validate -- --year 2015     # and again a decade earlier
```

**Run `tides:validate` at two years about a decade apart.** The nodal factors `f` and `u`
track an 18.6-year cycle, and if they were wrong — or omitted, the classic silent tide bug —
a single year would still pass, because the error is a slow amplitude drift the noise floor
absorbs. Two separated years is what actually proves the correction.

## Architecture notes

**Three data classes, three strategies.** Sun and moon are pure astronomy: computed per
request, never cached, no licence. Tides are deterministic given harmonic constants:
constants cached indefinitely, curve computed on demand. Forecasts update on fixed model
cycles: cached against the **model run**, not a wall-clock TTL. Applying one flat TTL to all
three — the common mistake — both re-fetches data that never changes and serves stale
forecasts past a cycle boundary.

**Coordinates snap to ~5 km tiles before caching.** That is finer than any source grid, so
nothing real is lost, and it collapses GPS jitter and everyone at the same beach onto one
cache entry.

**Single-flight on cache misses.** Without it a cold cache plus a burst produces N identical
upstream calls — the fastest way to get blocked by NOAA.

**Stale-while-revalidate.** An upstream outage serves older data with a `stale_model` notice
rather than failing. For a glanceable watch face, a 40-minute-old reading beats a blank.

**Never a bare null.** A block that cannot be served is replaced by `{available: false,
reason, message}`. The watch cannot render a reason it was not given.

**Directions go through `vectors.ts`.** Bearings are never averaged arithmetically — the
mean of 350° and 10° is 0°, but naive arithmetic gives 180°. It is the most common bug in
weather APIs and it only shows up near north, which is why it survives casual testing.

**Tides are never interpolated between stations.** Tidal phase shifts sharply along a coast;
in a bay or estuary 50 km can mean a 30-minute offset. We pick one station, name it, report
the distance and a confidence band, and refuse beyond 150 km.

## Roadmap

- **Stage 1 (done)** — working API on Open-Meteo's free tier plus CO-OPS passthrough.
- **Stage 2** — run `tides:import` so stations reconstruct locally; validate with
  `tides:validate`. Data change, not a code change: the service prefers local constants
  wherever they exist and falls back to CO-OPS elsewhere.
- **Stage 3** — self-host Open-Meteo. **The gate on charging money.**
- **Stage 4** — Stripe, following cbamrates-api's `stripe-setup-*.ts` scripts.
- **Stage 5** — non-US tides, but only after reading the actual licence. FES2022 and TPXO
  both bar commercial use; NASA's GOT5.6 terms are not publicly stated. Canada's DFO/CHS
  under the Open Government Licence is the best next region.
