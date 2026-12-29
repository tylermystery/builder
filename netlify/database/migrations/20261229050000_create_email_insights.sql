-- A mailbox can be connected for finding client quotes and questions without searching it for payments.
ALTER TABLE payment_mailboxes ADD COLUMN find_payments boolean NOT NULL DEFAULT true;

-- One search of a mailbox between two dates. It runs in the background and keeps its place.
CREATE TABLE email_insight_scans (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    store_id text NOT NULL,
    mailbox_id uuid NOT NULL REFERENCES payment_mailboxes (id),
    search_from timestamptz NOT NULL,
    search_to timestamptz NOT NULL,
    status text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'paused', 'done')),
    page_token text,
    lease_until timestamptz,
    conversations_read integer NOT NULL DEFAULT 0,
    reached_at timestamptz,
    last_error text,
    started_by text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX email_insight_scans_one_running ON email_insight_scans (store_id) WHERE status = 'running';

-- Conversations already read, so searching again or further back doesn't repeat them.
CREATE TABLE email_insight_threads (
    mailbox_id uuid NOT NULL REFERENCES payment_mailboxes (id),
    thread_id text NOT NULL,
    history_id text NOT NULL,
    PRIMARY KEY (mailbox_id, thread_id)
);

-- What was found. 'quote' is a client's exact words. 'question' is one question a client asked,
-- reworded without personal details; similar ones are combined into an 'faq'. Emails are never stored.
CREATE TABLE email_insights (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    store_id text NOT NULL,
    mailbox_id uuid REFERENCES payment_mailboxes (id),
    kind text NOT NULL CHECK (kind IN ('quote', 'question', 'faq')),
    fingerprint text NOT NULL,
    thread_id text,
    item_id text,
    original_text text,
    text text,
    answer text,
    needs_check text,
    client_name text,
    client_company text,
    client_email text,
    said_at timestamptz,
    times_asked integer NOT NULL DEFAULT 1,
    sources jsonb NOT NULL DEFAULT '[]'::jsonb,
    status text NOT NULL DEFAULT 'suggested' CHECK (status IN ('suggested', 'approved', 'rejected')),
    -- Quotes only: whether the client agreed to be quoted, and how they want to be named.
    permission text NOT NULL DEFAULT 'not_asked' CHECK (permission IN ('not_asked', 'asked', 'granted', 'declined')),
    credit text,
    resolved_by text,
    resolved_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (store_id, kind, fingerprint)
);
