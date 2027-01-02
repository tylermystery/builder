-- Service providers: one record per person, certified separately for each service (utils/services.mjs lists
-- them), the jobs they are hired for, and ratings. Deliveries use the same certification.
-- delivery_providers.status, decided_by and decided_at are no longer read; service_certifications decides.

CREATE TABLE service_providers (
  user_id text PRIMARY KEY,
  public_id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(), -- used in links instead of the account's id
  name text NOT NULL,
  email text NOT NULL,
  phone text NOT NULL,
  area_label text NOT NULL,
  area_lat double precision NOT NULL,
  area_lng double precision NOT NULL,
  travel_miles numeric(4,1) NOT NULL CHECK (travel_miles > 0 AND travel_miles <= 100),
  agreement_version integer NOT NULL DEFAULT 0, -- the newest one signed; 0: none
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Every signature is kept, also after the agreement changes.
CREATE TABLE service_agreements (
  user_id text NOT NULL REFERENCES service_providers (user_id),
  version integer NOT NULL,
  signed_name text NOT NULL,
  signed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, version)
);

-- Certified means certified_until is in the future, whatever the status: someone renewing stays certified
-- while their renewal ('submitted') is looked at. Declining or suspending clears it.
CREATE TABLE service_certifications (
  user_id text NOT NULL REFERENCES service_providers (user_id),
  service text NOT NULL,
  status text NOT NULL CHECK (status IN ('submitted', 'returned', 'certified', 'declined', 'suspended')),
  experience text NOT NULL DEFAULT '',
  reference_people jsonb NOT NULL DEFAULT '[]'::jsonb,
  credentials jsonb NOT NULL DEFAULT '[]'::jsonb, -- [{ key, details, expires, seen }]; never the documents
  certified_until timestamptz,
  note text, -- from the reviewer, for the applicant
  submitted_at timestamptz NOT NULL DEFAULT now(),
  reminded_at timestamptz,
  listed boolean NOT NULL DEFAULT true,
  about text NOT NULL DEFAULT '',
  rate_cents integer CHECK (rate_cents >= 0),
  rate_unit text NOT NULL DEFAULT 'hour' CHECK (rate_unit IN ('hour', 'job')),
  PRIMARY KEY (user_id, service)
);
CREATE INDEX service_certifications_queue_idx ON service_certifications (submitted_at) WHERE status = 'submitted';
CREATE INDEX service_certifications_listed_idx ON service_certifications (service, certified_until) WHERE listed;
CREATE INDEX service_certifications_until_idx ON service_certifications (certified_until) WHERE certified_until IS NOT NULL;

CREATE TABLE service_certification_log (
  id bigserial PRIMARY KEY,
  user_id text NOT NULL,
  service text NOT NULL,
  action text NOT NULL,
  note text,
  checks jsonb,
  actor text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX service_certification_log_person_idx ON service_certification_log (user_id, service, created_at DESC);

-- A job is between the person who asked and the provider. WTFun isn't a party to it and doesn't move its money.
CREATE TABLE service_jobs (
  id uuid PRIMARY KEY,
  service text NOT NULL,
  provider_user_id text NOT NULL REFERENCES service_providers (user_id),
  client_user_id text NOT NULL,
  client_name text NOT NULL,
  client_email text NOT NULL,
  client_phone text NOT NULL,
  plan_id text,
  title text NOT NULL,
  starts_at timestamptz NOT NULL,
  hours numeric(4,1) NOT NULL CHECK (hours > 0 AND hours <= 72),
  ends_at timestamptz NOT NULL,
  location text NOT NULL,
  details text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested', 'offered', 'booked', 'done', 'no_show', 'declined', 'cancelled', 'expired')),
  estimate_cents integer, -- from the rate when asked; null without one
  price_cents integer,
  message text,
  terms_version integer NOT NULL,
  cancelled_by text CHECK (cancelled_by IN ('client', 'provider')),
  paid_how text,
  paid_at timestamptz,
  paid_recorded_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  booked_at timestamptz,
  finished_at timestamptz,
  CHECK (provider_user_id <> client_user_id)
);
CREATE INDEX service_jobs_provider_idx ON service_jobs (provider_user_id, starts_at DESC);
CREATE INDEX service_jobs_client_idx ON service_jobs (client_user_id, created_at DESC);
CREATE INDEX service_jobs_open_idx ON service_jobs (starts_at) WHERE status IN ('requested', 'offered');

-- One rating for each delivery or job, from whoever received it.
CREATE TABLE service_ratings (
  id bigserial PRIMARY KEY,
  source text NOT NULL CHECK (source IN ('delivery', 'job')),
  source_id uuid NOT NULL,
  provider_user_id text NOT NULL REFERENCES service_providers (user_id),
  service text NOT NULL,
  stars smallint NOT NULL CHECK (stars BETWEEN 1 AND 5),
  comment text,
  reply text,
  hidden boolean NOT NULL DEFAULT false,
  looked_at timestamptz,
  looked_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (source, source_id)
);
CREATE INDEX service_ratings_provider_idx ON service_ratings (provider_user_id, service, created_at DESC) WHERE NOT hidden;
CREATE INDEX service_ratings_low_idx ON service_ratings (created_at) WHERE stars <= 2 AND looked_at IS NULL;

-- People who already signed up to deliver. Those approved stay certified for a year, but sign the agreement first.
-- Where they start from was private and area_label is public, so it's left empty for them to fill in.
INSERT INTO service_providers (user_id, name, email, phone, area_label, area_lat, area_lng, travel_miles, created_at)
SELECT user_id, name, email, phone, '', start_lat, start_lng, radius_miles, created_at FROM delivery_providers;
INSERT INTO service_certifications (user_id, service, status, experience, certified_until, submitted_at, listed)
SELECT user_id, 'delivery', CASE status WHEN 'approved' THEN 'certified' WHEN 'paused' THEN 'suspended' WHEN 'pending' THEN 'submitted' ELSE status END,
  COALESCE(about, ''), CASE WHEN status = 'approved' THEN COALESCE(decided_at, created_at) + interval '1 year' END, created_at, false
FROM delivery_providers;
