CREATE TABLE plan_replay_operations (
    id uuid PRIMARY KEY,
    fingerprint text NOT NULL,
    plan_ids text[] NOT NULL,
    outcome text NOT NULL CHECK (outcome IN ('pending', 'committed', 'rejected')),
    response_status integer,
    response_body jsonb,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX plan_replay_operations_pending_idx ON plan_replay_operations USING gin (plan_ids) WHERE outcome = 'pending';

CREATE TABLE plan_replay_events (
    sequence bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    plan_id text NOT NULL,
    operation_id uuid,
    kind text NOT NULL CHECK (kind IN ('baseline', 'change')),
    actor_id text,
    actor_name text,
    changes jsonb NOT NULL,
    records jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (plan_id, operation_id)
);

CREATE INDEX plan_replay_events_plan_idx ON plan_replay_events (plan_id, sequence DESC);
CREATE UNIQUE INDEX plan_replay_events_baseline_idx ON plan_replay_events (plan_id) WHERE kind = 'baseline';
