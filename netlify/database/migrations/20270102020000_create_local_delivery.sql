-- Local delivery: shops that offer it, what they sell for delivery, the people who deliver, and orders.
-- Separate from plans and their checkout. Money is in cents; coordinates are WGS84.

CREATE TABLE delivery_shops (
  store_id text PRIMARY KEY,
  name text NOT NULL,
  enabled boolean NOT NULL DEFAULT false,
  address text NOT NULL,
  lat double precision NOT NULL,
  lng double precision NOT NULL,
  prep_minutes integer NOT NULL DEFAULT 10 CHECK (prep_minutes BETWEEN 0 AND 240),
  max_miles numeric(4,1) NOT NULL DEFAULT 3 CHECK (max_miles > 0 AND max_miles <= 25),
  base_fee_cents integer NOT NULL DEFAULT 500 CHECK (base_fee_cents >= 0),
  per_mile_cents integer NOT NULL DEFAULT 100 CHECK (per_mile_cents >= 0),
  minimum_cents integer NOT NULL DEFAULT 0 CHECK (minimum_cents >= 0),
  pay_in_person boolean NOT NULL DEFAULT false,
  open_from text,
  open_until text,
  pickup_note text,
  updated_by text,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE delivery_items (
  id bigserial PRIMARY KEY,
  store_id text NOT NULL,
  catalog_item_id text,
  name text NOT NULL,
  description text,
  price_cents integer NOT NULL CHECK (price_cents > 0),
  image_url text,
  stock integer CHECK (stock >= 0), -- null: not counted
  active boolean NOT NULL DEFAULT true,
  removed boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX delivery_items_store_idx ON delivery_items (store_id) WHERE NOT removed;
CREATE UNIQUE INDEX delivery_items_catalog_idx ON delivery_items (store_id, catalog_item_id) WHERE catalog_item_id IS NOT NULL AND NOT removed;

-- One approval covers every shop in reach. live_* is only the latest shared position, never a history.
CREATE TABLE delivery_providers (
  user_id text PRIMARY KEY,
  name text NOT NULL,
  email text NOT NULL,
  phone text NOT NULL,
  about text,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'declined', 'paused')),
  mode text NOT NULL CHECK (mode IN ('walk', 'bike', 'ebike', 'car')),
  start_label text NOT NULL,
  start_lat double precision NOT NULL,
  start_lng double precision NOT NULL,
  radius_miles numeric(4,1) NOT NULL CHECK (radius_miles > 0 AND radius_miles <= 25),
  available_until timestamptz,
  live_lat double precision,
  live_lng double precision,
  live_at timestamptz,
  decided_by text,
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX delivery_providers_available_idx ON delivery_providers (available_until) WHERE status = 'approved';

CREATE TABLE delivery_orders (
  id uuid PRIMARY KEY,
  key uuid NOT NULL, -- what the browser that ordered proves it with
  store_id text NOT NULL,
  store_name text NOT NULL,
  status text NOT NULL CHECK (status IN ('checkout', 'placed', 'accepted', 'on_the_way', 'delivered', 'cancelled', 'expired')),
  lines jsonb NOT NULL,
  items_cents integer NOT NULL,
  delivery_fee_cents integer NOT NULL,
  tip_cents integer NOT NULL DEFAULT 0,
  card_fee_cents integer NOT NULL DEFAULT 0,
  total_cents integer NOT NULL,
  customer_name text NOT NULL,
  customer_email text NOT NULL,
  customer_phone text NOT NULL,
  address text NOT NULL,
  lat double precision NOT NULL,
  lng double precision NOT NULL,
  miles numeric(5,1) NOT NULL,
  note text,
  quoted_minutes integer NOT NULL,
  pay_method text NOT NULL,
  pay_name text NOT NULL,
  payment_status text NOT NULL DEFAULT 'unpaid' CHECK (payment_status IN ('unpaid', 'paid', 'refunded')),
  paid_how text,
  refunded_cents integer NOT NULL DEFAULT 0,
  payment_intent_id text,
  stripe_account jsonb,
  test boolean NOT NULL DEFAULT false,
  provider_user_id text REFERENCES delivery_providers (user_id),
  self_delivered boolean NOT NULL DEFAULT false,
  eta_at timestamptz,
  eta_checked_at timestamptz,
  ready_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  accepted_at timestamptz,
  picked_up_at timestamptz,
  delivered_at timestamptz,
  provider_paid_at timestamptz,
  provider_paid_by text
);
CREATE INDEX delivery_orders_store_idx ON delivery_orders (store_id, created_at DESC);
CREATE INDEX delivery_orders_provider_idx ON delivery_orders (provider_user_id, created_at DESC);
CREATE INDEX delivery_orders_open_idx ON delivery_orders (created_at) WHERE status = 'accepted' AND provider_user_id IS NULL;
