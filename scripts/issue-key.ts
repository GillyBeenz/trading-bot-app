import { db } from "../src/lib/db";
import { generateApiKey } from "../src/lib/keys";

// Issue a key by hand. Deliberately a CLI and not a signup flow: for the first handful of
// customers, hand-issuing costs minutes total, and building self-serve billing before
// anyone has paid means building the wrong one.
//
//   npm run keys:issue -- --email a@b.com --tier pro --rate 60

function arg(name: string, fallback?: string): string {
  const i = process.argv.indexOf(`--${name}`);
  const v = i >= 0 ? process.argv[i + 1] : undefined;
  if (v === undefined && fallback === undefined) {
    throw new Error(`Missing required --${name}`);
  }
  return v ?? fallback!;
}

async function main() {
  const email = arg("email");
  const tier = arg("tier", "trial");
  const rate = Number(arg("rate", "30"));
  const products = arg("products", "marine").split(",");
  const prepaid = arg("prepaid", "");
  const tilesLimit = arg("tiles", "");

  const client = await db().connect();
  try {
    await client.query("begin");

    const { rows: existing } = await client.query(
      `insert into customers (email) values ($1)
       on conflict (email) do update set email = excluded.email
       returning id`,
      [email]
    );
    const customerId = existing[0].id;

    const { raw, hash, prefix } = generateApiKey();
    await client.query(
      `insert into api_keys
         (customer_id, key_hash, key_prefix, plan_tier, products,
          rate_limit_per_minute, prepaid_calls_remaining, distinct_tiles_limit)
       values ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        customerId, hash, prefix, tier, products, rate,
        prepaid === "" ? null : Number(prepaid),
        tilesLimit === "" ? null : Number(tilesLimit),
      ]
    );

    await client.query("commit");

    // Shown exactly once — only the hash is stored, so it cannot be recovered later.
    console.log(`\n  customer : ${email}`);
    console.log(`  tier     : ${tier} (${rate}/min, products: ${products.join(",")})`);
    console.log(`  key      : ${raw}`);
    console.log(`\n  Store it now. Only its hash is persisted.\n`);
  } catch (err) {
    await client.query("rollback");
    throw err;
  } finally {
    client.release();
    await db().end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
