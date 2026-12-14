CREATE TABLE manual_item_favorites (
  user_id text NOT NULL,
  item_id text NOT NULL,
  record jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, item_id)
);
