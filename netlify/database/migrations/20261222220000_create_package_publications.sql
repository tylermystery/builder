CREATE TABLE package_publications (
    plan_id text PRIMARY KEY,
    store_id text NOT NULL,
    audience text NOT NULL CHECK (audience IN ('team', 'public')),
    detail text NOT NULL DEFAULT 'totals' CHECK (detail IN ('totals', 'full')),
    name text NOT NULL,
    description text NOT NULL DEFAULT '',
    discount numeric(5, 2) NOT NULL DEFAULT 0 CHECK (discount >= 0 AND discount <= 100),
    item_id text,
    published_by text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX package_publications_store ON package_publications (store_id, audience);
CREATE UNIQUE INDEX package_publications_item ON package_publications (item_id) WHERE item_id IS NOT NULL;
