import { Pool } from "pg";

// Trusted server-side connection, same pattern as cbamrates-api: a normal least-privilege
// Postgres role, never a service-role key. Only server code (API routes, scripts) ever
// imports this — never sent to the browser.
//
// max is deliberately small: on serverless every instance opens its own pool, so a large
// max multiplies across instances and exhausts Supabase's connection limit. Point
// SUPABASE_DB_URL at the pooler (Supavisor, port 6543) in production for the same reason.

let pool: Pool | undefined;

export function db(): Pool {
  if (!pool) {
    const connectionString = process.env.SUPABASE_DB_URL;
    if (!connectionString) {
      throw new Error("SUPABASE_DB_URL is not set");
    }
    pool = new Pool({ connectionString, max: 5 });
  }
  return pool;
}
