CREATE TABLE task_due_times (
    task_id text PRIMARY KEY,
    due_date text NOT NULL,
    due_time text NOT NULL
);
CREATE INDEX task_due_times_due_date_idx ON task_due_times (due_date);

CREATE TABLE task_reminders_sent (
    task_id text NOT NULL,
    user_id text NOT NULL,
    due_at timestamptz NOT NULL,
    PRIMARY KEY (task_id, user_id, due_at)
);
