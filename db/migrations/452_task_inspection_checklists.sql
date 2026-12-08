-- MIGRATION_KIND: schema
-- SAFETY: Adds nullable inspection fields for existing subtasks and a separate repair relation.
-- ROLLBACK: Roll back application code first. Preserve the additive schema to retain walkthrough history.

ALTER TABLE task_subtasks
    ADD COLUMN IF NOT EXISTS inspection_status TEXT
        CHECK (inspection_status IN ('pending', 'ok', 'issue', 'skipped')),
    ADD COLUMN IF NOT EXISTS inspection_note TEXT;

CREATE TABLE IF NOT EXISTS task_checklist_repairs (
    subtask_id INTEGER NOT NULL REFERENCES task_subtasks(id) ON DELETE CASCADE,
    repair_task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE RESTRICT,
    note TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (subtask_id, repair_task_id)
);

CREATE INDEX IF NOT EXISTS idx_task_checklist_repairs_task
    ON task_checklist_repairs (repair_task_id, subtask_id);

CREATE OR REPLACE FUNCTION enforce_inspected_task_completion() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.status = 'done' AND OLD.status IS DISTINCT FROM NEW.status AND EXISTS (
        SELECT 1
        FROM task_subtasks item
        WHERE item.task_id = NEW.id AND (
            item.inspection_status = 'pending'
            OR (item.inspection_status = 'skipped' AND COALESCE(BTRIM(item.inspection_note), '') = '')
            OR (item.inspection_status = 'issue' AND NOT EXISTS (
                SELECT 1 FROM task_checklist_repairs repair WHERE repair.subtask_id = item.id
            ))
        )
    ) THEN
        RAISE EXCEPTION 'Complete every checklist item before closing the task.'
            USING ERRCODE = '23514', CONSTRAINT = 'task_inspection_complete';
    END IF;
    RETURN NEW;
END;
$$;

CREATE OR REPLACE TRIGGER trg_enforce_inspected_task_completion
    BEFORE UPDATE OF status ON tasks FOR EACH ROW
    EXECUTE FUNCTION enforce_inspected_task_completion();


CREATE UNIQUE INDEX IF NOT EXISTS idx_telegram_crm_repair_observer_delivery
    ON telegram_crm_delivery_outbox (task_id, owner_user_id)
    WHERE event_kind = 'assignment' AND assignment_role = 'observer';