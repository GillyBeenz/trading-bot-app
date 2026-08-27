import { NextResponse } from "next/server";

// Unauthenticated on purpose: an uptime checker shouldn't need a key, and this deliberately
// reports nothing about upstreams or configuration that would be useful to a prober.
export async function GET() {
  return NextResponse.json({ status: "ok", schema: "1.0" });
}
