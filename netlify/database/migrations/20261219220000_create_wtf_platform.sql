-- Platform-level ("WTF") publishers. Separate from each store's Airtable
-- PublishPermission list: these people manage the shop directory itself
-- (archive/restore/remove shops, escalate items into independent stores).
CREATE TABLE wtf_publishers (
  email text PRIMARY KEY,
  added_by text,
  created_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO wtf_publishers (email) VALUES
  ('unionmachineworks@gmail.com'),
  ('tyler@tylersmysterytours.com'),
  ('twelch310@gmail.com')
ON CONFLICT (email) DO NOTHING;

-- Directory status overlay for Airtable stores. A store with no row is 'active'.
-- 'draft'    — newly escalated store, not yet listed publicly.
-- 'archived' — hidden from shop lists, restorable.
-- 'removed'  — hidden everywhere (soft remove; Airtable data is never deleted).
CREATE TABLE store_statuses (
  store_id text PRIMARY KEY,
  status text NOT NULL CHECK (status IN ('active', 'draft', 'archived', 'removed')),
  updated_by text,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- An item that represents (links to) an entire store, e.g. an item escalated
-- into its own independent store. item_key is the client record id
-- ('rec…' for curated catalog items, 'public-N' for public-layer items).
CREATE TABLE store_item_links (
  item_key text PRIMARY KEY,
  store_id text NOT NULL,
  source_store_id text,
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX store_item_links_store_idx ON store_item_links (store_id);
