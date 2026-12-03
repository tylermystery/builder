CREATE TABLE plan_email_invite_owners (
    session_id text PRIMARY KEY,
    user_id text NOT NULL
);

CREATE TABLE plan_email_invites (
    id uuid PRIMARY KEY,
    session_id text NOT NULL,
    email text NOT NULL,
    role text NOT NULL CHECK (role IN ('editor', 'viewer')),
    inviter_id text,
    team_invite boolean NOT NULL DEFAULT false,
    sent_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL,
    joined_user_id text,
    joined_name text,
    UNIQUE (session_id, email)
);

CREATE INDEX plan_email_invites_joined_user ON plan_email_invites (session_id, joined_user_id);
