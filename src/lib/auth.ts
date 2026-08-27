import { db } from "./db";
import { extractApiKey, hashApiKey, secretsMatch } from "./keys";

export type AuthedKey = {
  apiKeyId: string;
  customerId: string;
  planTier: string;
  products: string[];
  rateLimitPerMinute: number;
  // null = unlimited within the rate limit (subscriptions). A number is a hard cap that
  // decrements per call (prepaid pay-as-you-go packs).
  prepaidCallsRemaining: number | null;
  // null = uncapped. Otherwise the max distinct ~5km tiles this key may touch per month,
  // which is what separates a real user from someone harvesting the coastline.
  distinctTilesLimit: number | null;
};

export async function authenticateRequest(request: Request): Promise<AuthedKey | null> {
  const rawKey = extractApiKey(request.headers.get("authorization"));
  if (!rawKey) return null;

  const { rows } = await db().query(
    `select id, customer_id, plan_tier, products, rate_limit_per_minute,
            prepaid_calls_remaining, distinct_tiles_limit, requires_proxy_secret
     from api_keys
     where key_hash = $1 and status = 'active'`,
    [hashApiKey(rawKey)]
  );

  const row = rows[0];
  if (!row) return null;

  // Reseller/proxy keys (RapidAPI, etc.) can additionally require the marketplace's own
  // secret header. Without this, a leaked backend key alone would be enough to call the
  // API directly, bypassing the marketplace's billing entirely — this closes that gap.
  // Customer-facing keys never have this flag set, so they're unaffected.
  if (row.requires_proxy_secret) {
    const expected = process.env.RAPIDAPI_PROXY_SECRET;
    const provided = request.headers.get("x-rapidapi-proxy-secret");
    if (!expected || !provided || !secretsMatch(provided, expected)) return null;
  }

  return {
    apiKeyId: row.id,
    customerId: row.customer_id,
    planTier: row.plan_tier,
    products: row.products ?? [],
    rateLimitPerMinute: row.rate_limit_per_minute,
    prepaidCallsRemaining: row.prepaid_calls_remaining,
    distinctTilesLimit: row.distinct_tiles_limit,
  };
}
