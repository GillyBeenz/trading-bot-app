import { Redis } from "@upstash/redis";

// Upstash rather than a TCP Redis client because this runs on Vercel serverless, where a
// long-lived socket doesn't survive between invocations. Upstash speaks HTTP, so it works
// from a cold function.
//
// Caching matters far more here than it does for cbamrates-api's static reference data:
// an uncached forecast request costs an upstream call to NOAA or Open-Meteo, and every
// serverless instance would otherwise miss independently. Hence the single-flight lock.

let client: Redis | undefined;

function redis(): Redis | null {
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  // Not configured (local dev without Upstash) — callers degrade to fetching every time
  // rather than failing. Correct, just slower.
  if (!url || !token) return null;
  if (!client) client = new Redis({ url, token });
  return client;
}

type Envelope<T> = {
  data: T;
  storedAt: number;
  softExpiresAt: number;
};

export type CacheHit<T> = { value: T; stale: boolean; storedAt: number };

export async function getCached<T>(key: string): Promise<CacheHit<T> | null> {
  const r = redis();
  if (!r) return null;
  try {
    const env = await r.get<Envelope<T>>(key);
    if (!env) return null;
    return { value: env.data, stale: Date.now() > env.softExpiresAt, storedAt: env.storedAt };
  } catch {
    // A cache outage must never take the API down — degrade to a live fetch.
    return null;
  }
}

export async function setCached<T>(
  key: string,
  value: T,
  opts: { softTtlMs: number; hardTtlMs: number }
): Promise<void> {
  const r = redis();
  if (!r) return;
  const now = Date.now();
  const env: Envelope<T> = { data: value, storedAt: now, softExpiresAt: now + opts.softTtlMs };
  try {
    // Redis TTL enforces the hard expiry; softExpiresAt inside the envelope drives
    // stale-while-revalidate. Past hard expiry the key is simply gone.
    await r.set(key, env, { px: Math.max(1000, opts.hardTtlMs) });
  } catch {
    // Ignore — a failed cache write just means the next request refetches.
  }
}

const LOCK_TTL_MS = 30_000;

// Collapses concurrent misses onto one upstream call. Without this, a cold cache plus a
// burst of requests produces N identical calls to NOAA — the fastest way to get blocked.
// The loser waits briefly for the winner's result rather than duplicating the work.
export async function withSingleFlight<T>(
  key: string,
  fetcher: () => Promise<T>,
  opts: { softTtlMs: number; hardTtlMs: number; waitMs?: number }
): Promise<T> {
  const r = redis();
  if (!r) return fetcher();

  const lockKey = `lock:${key}`;
  let acquired = false;
  try {
    acquired = (await r.set(lockKey, "1", { nx: true, px: LOCK_TTL_MS })) === "OK";
  } catch {
    return fetcher();
  }

  if (acquired) {
    try {
      const value = await fetcher();
      await setCached(key, value, opts);
      return value;
    } finally {
      try {
        await r.del(lockKey);
      } catch {
        // Lock expires on its own via PX; nothing to do.
      }
    }
  }

  // Someone else is fetching. Poll briefly for their result.
  const deadline = Date.now() + (opts.waitMs ?? 3_000);
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 120));
    const hit = await getCached<T>(key);
    if (hit) return hit.value;
  }

  // Winner is slow or died. Fetch it ourselves rather than failing the request.
  return fetcher();
}
