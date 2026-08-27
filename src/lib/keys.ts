import { randomBytes, createHash, timingSafeEqual } from "crypto";

// Brand-level prefix, not product-specific — one key can grant access to multiple products
// (see api_keys.products), so it shouldn't be named after just one of them.
const KEY_PREFIX = "marine_live_";

// Raw key is only ever returned once, at issuance. We persist its hash, never the raw value.
export function generateApiKey(): { raw: string; hash: string; prefix: string } {
  const secret = randomBytes(24).toString("hex");
  const raw = `${KEY_PREFIX}${secret}`;
  return { raw, hash: hashApiKey(raw), prefix: raw.slice(0, 16) };
}

export function hashApiKey(rawKey: string): string {
  return createHash("sha256").update(rawKey).digest("hex");
}

export function extractApiKey(authHeader: string | null): string | null {
  if (!authHeader?.startsWith("Bearer ")) return null;
  const key = authHeader.slice("Bearer ".length).trim();
  return key.startsWith(KEY_PREFIX) ? key : null;
}

// Constant-time compare for the marketplace proxy secret. A plain !== leaks the length of
// the matching prefix through timing; that's a weak channel but this costs nothing to close.
export function secretsMatch(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}
