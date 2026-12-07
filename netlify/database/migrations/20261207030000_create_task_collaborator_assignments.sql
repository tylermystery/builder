CREATE TABLE task_collaborator_assignments (
    task_id text NOT NULL,
    plan_id text NOT NULL,
    assignees text[] NOT NULL,
    PRIMARY KEY (task_id, plan_id)
);

CREATE INDEX task_collaborator_assignments_plan ON task_collaborator_assignments (plan_id);
