CREATE TABLE manual_payment_audit (
    id uuid PRIMARY KEY,
    session_id text NOT NULL,
    payment_id uuid NOT NULL,
    store_id text NOT NULL,
    actor_id text NOT NULL,
    action text NOT NULL CHECK (action IN ('record', 'edit', 'void')),
    previous_payment jsonb,
    next_payment jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
