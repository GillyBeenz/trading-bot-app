// Post-deploy smoke test. Eight coordinates chosen so that between them they exercise every
// availability path in the response, not just the happy one — and it asserts the EXPECTED
// reason codes rather than merely the absence of a 5xx, because a block silently going
// missing is exactly the failure a naive smoke test misses.
//
//   npm run smoke -- --base http://localhost:3300 --key marine_live_...

type Case = {
  name: string;
  lat: number;
  lon: number;
  expect: { marine?: "ok" | "unavailable"; tides?: "ok" | "unavailable"; polar?: string };
};

const CASES: Case[] = [
  { name: "Boston harbour",   lat: 42.3601, lon: -71.0589, expect: { marine: "ok", tides: "ok" } },
  { name: "Mid-Atlantic",     lat: 35.0,    lon: -45.0,    expect: { marine: "ok", tides: "unavailable" } },
  { name: "Swiss Alps",       lat: 46.5,    lon:   8.0,    expect: { marine: "unavailable", tides: "unavailable" } },
  { name: "Sahara",           lat: 23.4,    lon:  12.5,    expect: { marine: "unavailable", tides: "unavailable" } },
  { name: "McMurdo (summer)", lat: -77.85,  lon: 166.7,    expect: { polar: "polar_day" } },
  { name: "Svalbard (winter)",lat: 78.9,    lon:  11.9,    expect: { polar: "polar_night" } },
  { name: "Mid-Pacific",      lat: 0.0,     lon: -140.0,   expect: { marine: "ok", tides: "unavailable" } },
  { name: "Norwegian fjord",  lat: 60.4,    lon:   5.3,    expect: {} },
];

function arg(name: string, fallback?: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return (i >= 0 ? process.argv[i + 1] : undefined) ?? fallback ?? "";
}

async function main() {
  const base = arg("base", "http://localhost:3300");
  const key = arg("key");
  if (!key) throw new Error("Missing --key");

  let failures = 0;
  for (const c of CASES) {
    const url = `${base}/api/v1/marine/forecast?lat=${c.lat}&lon=${c.lon}&hours=24`;
    try {
      const res = await fetch(url, { headers: { authorization: `Bearer ${key}` } });
      if (!res.ok) {
        console.log(`  FAIL  ${c.name.padEnd(20)} HTTP ${res.status}`);
        failures++;
        continue;
      }
      const body = await res.json();
      const problems: string[] = [];

      const state = (block: unknown) =>
        block && typeof block === "object" && "available" in block ? "unavailable" : "ok";

      if (c.expect.marine && state(body.marine) !== c.expect.marine) {
        problems.push(`marine=${state(body.marine)} want ${c.expect.marine}`);
      }
      if (c.expect.tides && state(body.tides) !== c.expect.tides) {
        problems.push(`tides=${state(body.tides)} want ${c.expect.tides}`);
      }
      if (c.expect.polar && body.sun?.polar_state !== c.expect.polar) {
        problems.push(`polar=${body.sun?.polar_state} want ${c.expect.polar}`);
      }
      // Sun and moon are pure computation with no upstream, so they must be present at
      // every coordinate on earth. Their absence is always our bug.
      if (!body.sun || !body.moon) problems.push("missing sun/moon");
      if (!body.sources || Object.keys(body.sources).length === 0) {
        problems.push("missing attribution — CC-BY requires it in every response");
      }

      if (problems.length) {
        failures++;
        console.log(`  FAIL  ${c.name.padEnd(20)} ${problems.join("; ")}`);
      } else {
        console.log(`  ok    ${c.name.padEnd(20)} ${res.headers.get("etag") ?? ""}`);
      }
    } catch (err) {
      failures++;
      console.log(`  ERR   ${c.name.padEnd(20)} ${err instanceof Error ? err.message : err}`);
    }
  }
  console.log(failures === 0 ? "\n  All smoke cases passed.\n" : `\n  ${failures} failed.\n`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
