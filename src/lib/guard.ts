import { NextResponse } from "next/server";
import { authenticateRequest, type AuthedKey } from "./auth";
import {
  isRateLimited, logUsage, consumePrepaidCall, consumeFreeTierCall, trackTile,
} from "./metering";

// cbamrates-api repeats the auth -> product -> rate-limit -> charge sequence inline in each
// route. With three routes here that would be three copies of a security-critical ordering,
// so it is factored out — but the ORDERING is preserved exactly, including the part that
// matters most: charging happens after the work succeeds, never before, so a 400 or a 404
// never costs the customer a call.

export type Guarded = {
  authed: AuthedKey;
  /** Call only once a successful body is in hand. Returns a Response if payment failed. */
  charge: (tile?: string) => Promise<NextResponse | null>;
  ok: (body: unknown, extraHeaders?: Record<string, string>) => Promise<NextResponse>;
  fail: (status: number, error: unknown) => Promise<NextResponse>;
};

export async function guard(
  request: Request,
  endpoint: string,
  product: string
): Promise<Guarded | NextResponse> {
  const authed = await authenticateRequest(request);
  if (!authed) {
    return NextResponse.json({ error: "Invalid or missing API key." }, { status: 401 });
  }

  if (!authed.products.includes(product)) {
    return NextResponse.json(
      { error: `This key doesn't have access to the ${product} product.` },
      { status: 403 }
    );
  }

  const limit = await isRateLimited(authed.apiKeyId, authed.rateLimitPerMinute);
  const rateHeaders = {
    "X-RateLimit-Limit": String(authed.rateLimitPerMinute),
    "X-RateLimit-Remaining": String(limit.remaining),
    "X-RateLimit-Reset": String(Math.ceil(limit.resetAt / 1000)),
  };

  if (limit.limited) {
    await logUsage(authed.apiKeyId, endpoint, 429);
    return NextResponse.json(
      { error: "Rate limit exceeded." },
      {
        status: 429,
        headers: {
          ...rateHeaders,
          "Retry-After": String(Math.max(1, Math.ceil((limit.resetAt - Date.now()) / 1000))),
        },
      }
    );
  }

  return {
    authed,
    async charge(tile?: string) {
      // Distinct-location cap. Per-request pricing otherwise invites someone on a cheap
      // tier to harvest the whole coastline and rebuild the dataset; a real user touches a
      // handful of places, a scraper touches thousands.
      if (tile && authed.distinctTilesLimit !== null) {
        const distinct = await trackTile(authed.apiKeyId, tile);
        if (distinct !== null && distinct > authed.distinctTilesLimit) {
          await logUsage(authed.apiKeyId, endpoint, 402);
          return NextResponse.json(
            {
              error: "Distinct-location limit reached for this period.",
              detail: { distinct_locations: distinct, limit: authed.distinctTilesLimit },
            },
            { status: 402, headers: rateHeaders }
          );
        }
      }

      // Only prepaid pay-as-you-go keys have a cap (null means unlimited within the rate limit).
      if (authed.prepaidCallsRemaining !== null) {
        if (!(await consumePrepaidCall(authed.apiKeyId))) {
          await logUsage(authed.apiKeyId, endpoint, 402);
          return NextResponse.json(
            { error: "No prepaid calls remaining. Buy another pack or subscribe." },
            { status: 402, headers: rateHeaders }
          );
        }
      }

      if (authed.planTier === "free") {
        if (!(await consumeFreeTierCall(authed.apiKeyId))) {
          await logUsage(authed.apiKeyId, endpoint, 402);
          return NextResponse.json(
            { error: "Free tier limit reached for this month. Subscribe or buy a call pack for more." },
            { status: 402, headers: rateHeaders }
          );
        }
      }

      return null;
    },

    async ok(body: unknown, extraHeaders: Record<string, string> = {}) {
      await logUsage(authed.apiKeyId, endpoint, 200);
      return NextResponse.json(body, { headers: { ...rateHeaders, ...extraHeaders } });
    },

    async fail(status: number, error: unknown) {
      await logUsage(authed.apiKeyId, endpoint, status);
      return NextResponse.json({ error }, { status, headers: rateHeaders });
    },
  };
}

// Weak ETag over the serialised body. A watch polling every 15-30 minutes against data that
// changes every 3-6 hours will mostly get a 304 with no body at all, which is a far larger
// battery saving than any amount of payload trimming.
export async function etagFor(body: unknown): Promise<string> {
  const json = JSON.stringify(body);
  const digest = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(json));
  const hex = Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `W/"${hex}"`;
}
