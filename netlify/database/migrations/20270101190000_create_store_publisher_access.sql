-- A store's publishers stay in Airtable (Stores.PublishPermission). These tables
-- hold what Airtable doesn't: who changed that list, and who is asking to join it.
CREATE TABLE store_publisher_changes (
  id bigserial PRIMARY KEY,
  store_id text NOT NULL,
  action text NOT NULL CHECK (action IN ('added', 'removed')),
  user_id text NOT NULL,
  email text,
  changed_by text NOT NULL,
  changed_by_email text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX store_publisher_changes_store_idx ON store_publisher_changes (store_id, created_at DESC);

CREATE TABLE store_access_requests (
  store_id text NOT NULL,
  user_id text NOT NULL,
  store_name text NOT NULL,
  user_name text,
  user_email text,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'declined')),
  requested_at timestamptz NOT NULL DEFAULT now(),
  decided_by text,
  decided_at timestamptz,
  PRIMARY KEY (store_id, user_id)
);
CREATE INDEX store_access_requests_pending_idx ON store_access_requests (requested_at) WHERE status = 'pending';
