-- A linked plan is Confirmed, an Idea, Done or Archived, like an item. Done and Archived keep
-- whether it was confirmed, so "counts" says if its balance is part of the parent plan's total.
ALTER TABLE plan_package_links ADD COLUMN status text NOT NULL DEFAULT 'confirmed'
    CHECK (status IN ('idea', 'confirmed', 'done', 'archived'));
ALTER TABLE plan_package_links ADD COLUMN counts boolean NOT NULL DEFAULT true;
ALTER TABLE plan_package_links ADD COLUMN status_at timestamptz;
