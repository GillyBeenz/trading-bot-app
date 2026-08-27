import { NextResponse } from "next/server";
import { z } from "zod";
import { guard, etagFor } from "@/lib/guard";
import { buildConditions } from "@/lib/marine/forecast";

// Sun and moon only. This route touches no upstream and no cache — it is pure astronomy —
// so it is the cheapest thing we serve and the natural free-tier offering. It is also the
// best end-to-end smoke test of auth, metering and serialisation, because a failure here
// can only be our own code.
const ENDPOINT = "/api/v1/marine/astro";
const PRODUCT = "marine";

const querySchema = z.object({
  lat: z.coerce.number().min(-90).max(90),
  lon: z.coerce.number().min(-180).max(180),
  date: z.coerce.date().optional(),
});

export async function GET(request: Request) {
  const g = await guard(request, ENDPOINT, PRODUCT);
  if (g instanceof NextResponse) return g;

  const { searchParams } = new URL(request.url);
  const parsed = querySchema.safeParse({
    lat: searchParams.get("lat"),
    lon: searchParams.get("lon"),
    date: searchParams.get("date") ?? undefined,
  });
  if (!parsed.success) return g.fail(400, parsed.error.flatten());

  const { lat, lon, date } = parsed.data;
  const body = await buildConditions({
    lat, lon, hours: 24, units: "metric",
    include: new Set(["sun", "moon"]),
    now: date,
  });

  const etag = await etagFor(body);
  if (request.headers.get("if-none-match") === etag) {
    return new NextResponse(null, { status: 304, headers: { ETag: etag } });
  }

  const paymentFailure = await g.charge();
  if (paymentFailure) return paymentFailure;

  return g.ok(body, { ETag: etag, "Cache-Control": "public, max-age=3600" });
}
