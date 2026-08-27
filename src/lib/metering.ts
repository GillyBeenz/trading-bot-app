import { Redis } from "@upstash/redis";
import { db } from "./db";

// Rate limiting lives in Upstash, not an in-process Map. cbamrates-api uses a Map and
// documents the limitation (each serverless instance counts separately), which is
// tolerable for static reference data. It isn't here: this API fans out to upstream
// weather services, so an under-counted limit turns into real load on NOAA and
// Open-Meteo, not just extra CPU. Upstash is already required for the forecast cache,
// so a shared counter costs nothing extra.

let client: Redis | undefined;

function redis(): Redis | null {
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return null;
  if (!client) client = new Redis({ url, token });
  return client;
}

// Fixed window rather than a sliding log: one INCR plus one EXPIRE, no per-request member
// list to store or trim. The tradeoff is that a client can burst up to 2x the limit across
// a window boundary, which is acceptable for abuse control at this scale.
export async function isRateLimited(
  apiKeyId: string,
  limitPerMinute: number
): Promise<{ limited: boolean; remaining: number; resetAt: number }> {
  const r = redis();
  const windowStart = Math.floor(Date.now() / 60_000);
  const resetAt = (windowStart + 1) * 60_000;

  // No Upstash configured (local dev): fail open. Refusing traffic because the limiter is
  // unavailable would be worse than briefly not limiting it.
  if (!r) return { limited: false, remaining: limitPerMinute, resetAt };

  try {
    const key = `rl:${apiKeyId}:${windowStart}`;
    const hits = await r.incr(key);
    if (hits === 1) await r.expire(key, 120);
    return {
      limited: hits > limitPerMinute,
      remaining: Math.max(0, limitPerMinute - hits),
      resetAt,
    };
  } catch {
    return { limited: false, remaining: limitPerMinute, resetAt };
  }
}

// Distinct-tile tracking, to catch someone harvesting the whole coastline on a cheap tier.
// A HyperLogLog holds the cardinality in a fixed ~12KB regardless of how many tiles are
// added, so this costs the same whether the key touches 5 locations or 5 million.
export async function trackTile(apiKeyId: string, tile: string): Promise<number | null> {
  const r = redis();
  if (!r) return null;
  const period = new Date().toISOString().slice(0, 7); // YYYY-MM
  try {
    const key = `tiles:${apiKeyId}:${period}`;
    await r.pfadd(key, tile);
    await r.expire(key, 60 * 60 * 24 * 62);
    return await r.pfcount(key);
  } catch {
    return null;
  }
}

export async function logUsage(apiKeyId: string, endpoint: string, statusCode: number) {
  try {
    await db().query(
      `insert into usage_logs (api_key_id, endpoint, status_code) values ($1, $2, $3)`,
      [apiKeyId, endpoint, statusCode]
    );
  } catch {
    // Never let a metering write failure turn a good response into a 500. The structured
    // request log is the billing audit trail of record; this table is the convenience copy.
  }
}

// Atomic decrement guarded by the row's current balance, so two concurrent requests on the
// last remaining call can't both succeed and push the balance negative.
export async function consumePrepaidCall(apiKeyId: string): Promise<boolean> {
  const { rowCount } = await db().query(
    `update api_keys set prepaid_calls_remaining = prepaid_calls_remaining - 1
     where id = $1 and prepaid_calls_remaining > 0`,
    [apiKeyId]
  );
  return (rowCount ?? 0) > 0;
}

const FREE_TIER_MONTHLY_LIMIT = 50;

// Same atomicity concern as consumePrepaidCall, plus a rolling monthly reset: the WHERE
// clause matches either "still under quota" or "period has elapsed", and the SET expressions
// do the reset-and-count-as-first-call in the same statement — no read-then-write race.
export async function consumeFreeTierCall(apiKeyId: string): Promise<boolean> {
  const { rowCount } = await db().query(
    `update api_keys set
       free_calls_used_this_period = case
         when free_calls_reset_at <= now() then 1
         else free_calls_used_this_period + 1
       end,
       free_calls_reset_at = case
         when free_calls_reset_at <= now() then now() + interval '1 month'
         else free_calls_reset_at
       end
     where id = $1
       and (free_calls_reset_at <= now() or free_calls_used_this_period < $2)`,
    [apiKeyId, FREE_TIER_MONTHLY_LIMIT]
  );
  return (rowCount ?? 0) > 0;
}
