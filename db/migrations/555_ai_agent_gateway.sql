-- MIGRATION_KIND: schema
-- SAFETY: Additive and idempotent. Creates three new empty tables, one function and one trigger on the new audit table only. No existing row, table or trigger is changed.
-- ROLLBACK: Restore the previous application; it ignores the tables. Keep them: the audit table is the proof of what agents were allowed and refused.

-- Receipts of changes: a repeated call with the same key gets the stored answer, the change itself happens once.
CREATE TABLE IF NOT EXISTS ai_agent_actions (
    id SERIAL PRIMARY KEY,
    business_context VARCHAR(64) NOT NULL,
    root_task_id INTEGER NOT NULL,
    delegation_id INTEGER NOT NULL REFERENCES ai_agent_delegations(id) ON DELETE CASCADE,
    run_id INTEGER,
    agent_id INTEGER NOT NULL,
    action_key VARCHAR(64) NOT NULL,
    idempotency_key VARCHAR(160) NOT NULL,
    payload_hash CHAR(64) NOT NULL,
    approval_id INTEGER,
    result JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (root_task_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS ai_agent_actions_delegation ON ai_agent_actions (delegation_id);

-- The course of the work, by numbers only. People see it as the history of the work; a future outside connection reads the same rows.
CREATE TABLE IF NOT EXISTS ai_agent_events (
    id SERIAL PRIMARY KEY,
    event_id UUID NOT NULL DEFAULT gen_random_uuid() UNIQUE,
    business_context VARCHAR(64) NOT NULL,
    name VARCHAR(40) NOT NULL,
    correlation_id UUID NOT NULL,
    task_id INTEGER NOT NULL,
    delegation_id INTEGER NOT NULL REFERENCES ai_agent_delegations(id) ON DELETE CASCADE,
    agent_id INTEGER NOT NULL,
    -- The person who did it, when it was a person.
    actor_user_id INTEGER,
    sequence INTEGER NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (delegation_id, sequence)
);

-- Every request of an agent and every decision about agents. Numbers and codes only: no text, no sum, no name.
CREATE TABLE IF NOT EXISTS ai_agent_audit (
    id SERIAL PRIMARY KEY,
    at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    business_context VARCHAR(64) NOT NULL,
    kind VARCHAR(24) NOT NULL,
    decision VARCHAR(8) NOT NULL CHECK (decision IN ('allow', 'deny', 'info')),
    code VARCHAR(48) NOT NULL,
    agent_id INTEGER,
    owner_user_id INTEGER,
    initiator_user_id INTEGER,
    actor_user_id INTEGER,
    delegation_id INTEGER,
    run_id INTEGER,
    task_id INTEGER,
    action_key VARCHAR(64),
    resource_type VARCHAR(40),
    resource_id VARCHAR(80),
    approval_id INTEGER,
    payload_hash CHAR(64)
);
CREATE INDEX IF NOT EXISTS ai_agent_audit_time ON ai_agent_audit (business_context, at DESC);
CREATE INDEX IF NOT EXISTS ai_agent_audit_agent ON ai_agent_audit (agent_id, at DESC);
CREATE INDEX IF NOT EXISTS ai_agent_audit_delegation ON ai_agent_audit (delegation_id) WHERE delegation_id IS NOT NULL;

CREATE OR REPLACE FUNCTION ai_agent_audit_is_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'ai_agent_audit is append-only' USING ERRCODE = '42501';
END;
$$;
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'ai_agent_audit_append_only' AND tgrelid = 'ai_agent_audit'::regclass) THEN
        CREATE TRIGGER ai_agent_audit_append_only BEFORE UPDATE OR DELETE ON ai_agent_audit
            FOR EACH ROW EXECUTE FUNCTION ai_agent_audit_is_append_only();
    END IF;
END;
$$;
