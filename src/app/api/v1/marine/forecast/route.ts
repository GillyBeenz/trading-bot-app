import { NextResponse } from "next/server";
import { z } from "zod";
import { guard, etagFor } from "@/lib/guard";
import { buildConditions } from "@/lib/marine/forecast";
import { snapToTile } from "@/lib/marine/geo";

const ENDPOINT = "/api/v1/marine/forecast";
const PRODUCT = "marine";

const ALL_BLOCKS = ["current", "hourly", "marine", "tides", "sun", "moon"] as const;

const querySchema = z.object({
  lat: z.coerce.number().min(-90).max(90),
  lon: z.coerce.number().min(-180).max(180),
  hours: z.coerce.number().int().min(1).max(168).default(48),
  units: z.enum(["metric", "imperial", "marine"]).default("metric"),
  // Lets a caller drop blocks they don't render. A watch face that shows no tide graph
  // shouldn't pay the latency of a CO-OPS call, and this is also the natural unit for
  // per-block pricing later.
  include: z
    .string()
    .optional()
    .transform((v) => (v ? v.split(",").map((s) => s.trim()).filter(Boolean) : [...ALL_BLOCKS]))
    .refine((blocks) => blocks.every((b) => (ALL_BLOCKS as readonly string[]).includes(b)), {
      message: `include must be a comma-separated subset of: ${ALL_BLOCKS.join(", ")}`,
    }),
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
    include: searchParams.get("include") ?? undefined,
  });

  if (!parsed.success) return g.fail(400, parsed.error.flatten());

  const { lat, lon, hours, units, include } = parsed.data;

  let body: Record<string, unknown>;
  try {
    body = await buildConditions({ lat, lon, hours, units, include: new Set(include) });
  } catch (err) {
    // buildConditions degrades per-block rather than throwing, so reaching here means
    // something structural failed. The customer is not charged for it.
    return g.fail(502, err instanceof Error ? err.message : "Upstream failure.");
  }

  const etag = await etagFor(body);
  if (request.headers.get("if-none-match") === etag) {
    // A 304 costs the client nothing to receive and is not a billable delivery of data,
    // so it is logged but never charged.
    return new NextResponse(null, { status: 304, headers: { ETag: etag } });
  }

  const paymentFailure = await g.charge(snapToTile(lat, lon));
  if (paymentFailure) return paymentFailure;

  return g.ok(body, {
    ETag: etag,
    // Weather updates on a 6-hourly cycle; 15 minutes is a conservative shared-cache hint
    // that keeps a watch face responsive without re-fetching constantly.
    "Cache-Control": "public, max-age=900",
  });
}
