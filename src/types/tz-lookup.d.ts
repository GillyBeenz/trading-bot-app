// tz-lookup ships no types. It exports a single function mapping a coordinate to an IANA
// zone name, and throws for the handful of ocean coordinates its polygon set doesn't cover.
declare module "tz-lookup" {
  export default function tzLookup(lat: number, lon: number): string;
}
