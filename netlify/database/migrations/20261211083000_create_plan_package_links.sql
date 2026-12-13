CREATE TABLE plan_package_links (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    parent_plan_id text NOT NULL,
    child_plan_id text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (parent_plan_id, child_plan_id),
    CHECK (parent_plan_id <> child_plan_id)
);

CREATE INDEX plan_package_links_child ON plan_package_links (child_plan_id);
