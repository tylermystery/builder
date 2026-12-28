-- People on a plan who may view, react, comment and RSVP, but not change it.
-- Anyone on a plan without a row here is a collaborator, so existing teams keep their access.
CREATE TABLE plan_guests (
    plan_id text NOT NULL,
    user_id text NOT NULL,
    added_at timestamptz NOT NULL DEFAULT now(),
    -- Set when an owner made this person a guest. Only an editor invitation sent later undoes it.
    locked_at timestamptz,
    PRIMARY KEY (plan_id, user_id)
);
CREATE INDEX plan_guests_user_idx ON plan_guests (user_id);

-- Chats (their first message) and tasks that guests can see. Everything else is private.
CREATE TABLE plan_guest_shares (
    plan_id text NOT NULL,
    record_id text NOT NULL,
    shared_by text,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (plan_id, record_id)
);

CREATE TABLE plan_rsvp_settings (
    plan_id text PRIMARY KEY,
    open boolean NOT NULL DEFAULT false,
    updated_by text,
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE plan_rsvps (
    plan_id text NOT NULL,
    user_id text NOT NULL,
    name text,
    response text NOT NULL CHECK (response IN ('yes', 'maybe', 'no')),
    party_size integer NOT NULL DEFAULT 1 CHECK (party_size BETWEEN 1 AND 99),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (plan_id, user_id)
);
