-- MIGRATION_KIND: schema
-- SAFETY: Additive and backward-compatible: widens the CHECK on task_kpi_reminders.kind from ('owner','manager') to ('owner','manager','general'). No row is read, changed or deleted; every existing row still satisfies the wider rule, and the previous application never writes the new value.
-- ROLLBACK: Restore the previous application. The wider constraint can stay. To narrow it again, first run DELETE FROM task_kpi_reminders WHERE kind = 'general' (it only holds idempotency markers) and then re-add CHECK (kind IN ('owner', 'manager')).

ALTER TABLE task_kpi_reminders DROP CONSTRAINT IF EXISTS task_kpi_reminders_kind_check;
ALTER TABLE task_kpi_reminders
    ADD CONSTRAINT task_kpi_reminders_kind_check CHECK (kind IN ('owner', 'manager', 'general'));
