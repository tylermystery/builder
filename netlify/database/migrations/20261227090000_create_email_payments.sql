-- Mailboxes a store has connected so payment emails can be found.
CREATE TABLE payment_mailboxes (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    store_id text NOT NULL,
    email text NOT NULL,
    encrypted_refresh_token text,
    token_iv text,
    token_tag text,
    status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'reconnect', 'disconnected')),
    time_zone text NOT NULL DEFAULT 'America/Los_Angeles',
    history_from timestamptz NOT NULL,
    scan_from timestamptz NOT NULL,
    scan_started_at timestamptz,
    page_token text,
    scanned_through timestamptz,
    last_checked_at timestamptz,
    last_error text,
    connected_by text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (store_id, email)
);

-- One row per payment email. Only the payment details are kept, never the email's text.
CREATE TABLE email_payments (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    store_id text NOT NULL,
    mailbox_id uuid NOT NULL REFERENCES payment_mailboxes (id),
    message_id text NOT NULL,
    source text NOT NULL,
    method text NOT NULL,
    verified boolean NOT NULL DEFAULT false,
    payer text,
    amount_cents integer CHECK (amount_cents > 0),
    fee_cents integer,
    memo text,
    reference text,
    destination text,
    subject text,
    problem text,
    received_on date NOT NULL,
    received_at timestamptz NOT NULL,
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'recording', 'matched', 'ignored')),
    ignored_reason text,
    allocations jsonb NOT NULL DEFAULT '[]'::jsonb,
    resolved_by text,
    resolved_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (store_id, message_id)
);

CREATE INDEX email_payments_store_received ON email_payments (store_id, received_at);
CREATE UNIQUE INDEX email_payments_reference ON email_payments (store_id, source, reference) WHERE reference IS NOT NULL;
