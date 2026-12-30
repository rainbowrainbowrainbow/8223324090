-- MIGRATION_KIND: schema
-- SAFETY: Additive and idempotent. Creates one new empty table. No existing row is read, updated or deleted.
-- ROLLBACK: Restore the previous application; it ignores the table. Keep it: it holds who allowed what and with which facts.

-- One approval = one action with exactly these facts. Used by people (purchases, suppliers) and by AI agents,
-- so it knows nothing about agents: services/agentWork/approvals.js, docs/specs/agent-work.md.
CREATE TABLE IF NOT EXISTS action_approvals (
    id SERIAL PRIMARY KEY,
    business_context VARCHAR(64) NOT NULL,
    action_key VARCHAR(64) NOT NULL,
    subject_type VARCHAR(40) NOT NULL,
    subject_id VARCHAR(80) NOT NULL,
    subject_version VARCHAR(40),
    -- permission: anybody who holds permission_key in this business; responsible: only approver_user_id.
    level VARCHAR(16) NOT NULL CHECK (level IN ('responsible', 'permission')),
    permission_key VARCHAR(80),
    approver_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    title TEXT NOT NULL,
    facts JSONB NOT NULL,
    facts_hash CHAR(64) NOT NULL,
    requested_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    -- Plain numbers without a foreign key: an approval outlives the work it was asked for.
    agent_id INTEGER,
    delegation_id INTEGER,
    task_id INTEGER,
    state VARCHAR(16) NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'approved', 'rejected', 'used', 'expired', 'withdrawn')),
    expires_at TIMESTAMPTZ NOT NULL,
    decided_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    decided_at TIMESTAMPTZ,
    comment TEXT,
    used_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (level <> 'permission' OR permission_key IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS action_approvals_one_live ON action_approvals (business_context, action_key, subject_type, subject_id) WHERE state IN ('open', 'approved');
CREATE INDEX IF NOT EXISTS action_approvals_subject ON action_approvals (business_context, subject_type, subject_id);
CREATE INDEX IF NOT EXISTS action_approvals_delegation ON action_approvals (delegation_id) WHERE delegation_id IS NOT NULL;
