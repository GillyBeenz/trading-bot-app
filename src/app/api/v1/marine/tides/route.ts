import { NextResponse } from "next/server";
import { z } from "zod";
import { guard, etagFor } from "@/lib/guard";
import { buildConditions } from "@/lib/marine/forecast";
import { snapToTile } from "@/lib/marine/geo";

// Tides on their own: useful for debugging the harmonic engine against NOAA, and a
// narrower product for customers who only want tide data.
const ENDPOINT = "/api/v1/marine/tides";
const PRODUCT = "marine";

const querySchema = z.object({
  lat: z.coerce.number().min(-90).max(90),
  lon: z.coerce.number().min(-180).max(180),
  hours: z.coerce.number().int().min(1).max(168).default(48),
  units: z.enum(["metric", "imperial", "marine"]).default("metric"),
});

export async function GET(request: Request) {
  const g = await guard(request, ENDPOINT, PRODUCT);
  if (g instanceof NextResponse) return g;

  const { searchParams } = new URL(request.url);
  const parsed = querySchema.safeParse({
    lat: searchParams.get("lat"),
    lon: searchParams.get("lon"),
    hours: searchParams.get("hours") ?? undefined,
    units: searchParams.get("units") ?? undefined,
  });
  if (!parsed.success) return g.fail(400, parsed.error.flatten());

  const { lat, lon, hours, units } = parsed.data;
  const body = await buildConditions({
    lat, lon, hours, units, include: new Set(["tides"]),
  });

  const etag = await etagFor(body);
  if (request.headers.get("if-none-match") === etag) {
    return new NextResponse(null, { status: 304, headers: { ETag: etag } });
  }

  const paymentFailure = await g.charge(snapToTile(lat, lon));
  if (paymentFailure) return paymentFailure;

  return g.ok(body, { ETag: etag, "Cache-Control": "public, max-age=900" });
}
