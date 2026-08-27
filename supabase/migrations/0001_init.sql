-- Independent schema for the marine API. Its own Supabase project, not shared with
-- cbamrates-api's tables.
--
-- No RLS policies here on purpose: nothing talks to Supabase directly from a browser.
-- Every read goes through our own API routes, which authenticate the API key themselves
-- and then query over the trusted SUPABASE_DB_URL connection (never a service-role key).
--
-- The customers / api_keys / usage_logs / processed_checkout_sessions tables are kept
-- structurally identical to cbamrates-api so the two products stay portable: the same
-- auth, metering and Stripe code works against either, and a customer could eventually
-- hold one key spanning both.

create table customers (
  id uuid primary key default gen_random_uuid(),
  email text not null unique,
  company_name text,
  stripe_customer_id text unique,
  created_at timestamptz not null default now()
);

create table api_keys (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references customers(id) on delete cascade,
  key_hash text not null unique,       -- sha256 of the raw key; raw key is shown once at issuance
  key_prefix text not null,            -- e.g. "marine_live_8f2a" — safe to display in dashboards/logs
  plan_tier text not null default 'trial' check (plan_tier in ('free', 'trial', 'starter', 'pro')),
  products text[] not null default '{}', -- which product namespaces this key may call, e.g. '{marine}'
  rate_limit_per_minute int not null default 30,
  -- null = unlimited within the rate limit (subscriptions). A number is a hard cap that
  -- decrements per call (prepaid pay-as-you-go packs).
  prepaid_calls_remaining int,
  free_calls_used_this_period int not null default 0,
  free_calls_reset_at timestamptz not null default now() + interval '1 month',
  -- Reseller/proxy keys (RapidAPI, etc.) can additionally require the marketplace's own
  -- secret header, so a leaked backend key alone can't bypass their billing.
  requires_proxy_secret boolean not null default false,
  -- Distinct-tile cap per period. A real user hits a handful of locations; someone
  -- harvesting the coastline to rebuild our dataset hits thousands. null = uncapped.
  distinct_tiles_limit int,
  status text not null default 'active' check (status in ('active', 'revoked')),
  created_at timestamptz not null default now(),
  revoked_at timestamptz
);

create index api_keys_customer_id_idx on api_keys(customer_id);

create table usage_logs (
  id bigint generated always as identity primary key,
  api_key_id uuid not null references api_keys(id) on delete cascade,
  endpoint text not null,
  status_code int not null,
  called_at timestamptz not null default now()
);

create index usage_logs_api_key_id_called_at_idx on usage_logs(api_key_id, called_at);

-- Stripe redelivers webhook events; this makes "checkout completed" idempotent so a retry
-- never issues a second key or double-applies a plan change for the same session.
create table processed_checkout_sessions (
  stripe_checkout_session_id text primary key,
  processed_at timestamptz not null default now()
);


-- ---------------------------------------------------------------------------
-- Marine reference data
-- ---------------------------------------------------------------------------

-- NOAA CO-OPS tide stations. Public domain (US Government work).
-- Refreshed monthly by scripts/import-tide-stations.ts; the list changes rarely.
create table tide_stations (
  id text primary key,                 -- CO-OPS station id, e.g. '8443970'
  name text not null,
  state text,
  lat double precision not null,
  lon double precision not null,
  -- 'harmonic' stations carry their own constituents. 'subordinate' stations carry only
  -- time/height offsets against a reference station — about two thirds of the network,
  -- so supporting them roughly triples usable coverage.
  station_type text not null check (station_type in ('harmonic', 'subordinate')),
  reference_station_id text references tide_stations(id),

  -- Subordinate offsets. Defined AT THE EXTREMA only, which is why a reconstructed
  -- subordinate curve between extrema is an interpolation and caps at 'medium' confidence.
  high_time_offset_min int,
  low_time_offset_min int,
  high_height_ratio numeric,
  low_height_ratio numeric,

  -- Harmonic amplitudes are referenced to MSL, but chart datum (and what users expect)
  -- is MLLW. This is Z0 in the reconstruction. Getting it wrong shifts every prediction
  -- by up to a metre while the curve still looks perfectly shaped — the largest silent
  -- wrongness risk in the product, so it is NOT nullable for harmonic stations.
  mllw_to_msl_m numeric,

  updated_at timestamptz not null default now()
);

create index tide_stations_latlon_idx on tide_stations(lat, lon);

-- Harmonic constants from CO-OPS /mdapi/.../harcon.json. These change only when NOAA
-- republishes a datum epoch, so they are cached effectively forever.
create table tide_constituents (
  station_id text not null references tide_stations(id) on delete cascade,
  name text not null,                  -- 'M2', 'S2', 'K1', ... (NOAA's 37)
  amplitude_m numeric not null,        -- always stored in METRES; source units are converted on import
  phase_deg numeric not null,          -- kappa, referenced to the equilibrium argument at Greenwich
  speed_deg_per_hr numeric not null,
  primary key (station_id, name)
);
