-- MIGRATION_KIND: schema
-- SAFETY: Additive and idempotent. Creates three new empty tables. No existing row is read, updated or deleted. No agent, right or setting is created, so the section stays off until the owner turns it on.
-- ROLLBACK: Restore the previous application; it ignores the tables. Keep them: they hold who owned an agent and what it was allowed to do.

-- The switch of AI agents in one business. No row means off. Spec: docs/specs/agent-work.md
CREATE TABLE IF NOT EXISTS ai_agent_settings (
    business_context VARCHAR(64) PRIMARY KEY,
    mode VARCHAR(8) NOT NULL DEFAULT 'off' CHECK (mode IN ('off', 'pilot', 'on')),
    -- pilot: only these people see the section, and only what they started runs.
    pilot_user_ids INTEGER[] NOT NULL DEFAULT '{}',
    -- «Спинити всіх»: the section stays readable, nothing new starts and no action is allowed.
    halted BOOLEAN NOT NULL DEFAULT false,
    updated_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- An agent is not an account and not an employee: it has no login, no shift and no salary. It works for one person in one business.
CREATE TABLE IF NOT EXISTS ai_agents (
    id SERIAL PRIMARY KEY,
    business_context VARCHAR(64) NOT NULL,
    -- NULL only after the account is gone; such an agent may do nothing.
    owner_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    name VARCHAR(80) NOT NULL,
    role_key VARCHAR(32) NOT NULL DEFAULT 'general',
    avatar VARCHAR(32) NOT NULL DEFAULT 'spark',
    purpose TEXT,
    -- script: the built-in one, without any AI model. The others are named, not connected (docs/specs/agent-work.md).
    executor VARCHAR(16) NOT NULL DEFAULT 'script' CHECK (executor IN ('script', 'mcp_events', 'api')),
    status VARCHAR(16) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'revoked')),
    status_reason VARCHAR(32),
    status_changed_at TIMESTAMPTZ,
    -- Raised with every change of rights, owner or status. Work started under an older number may do nothing more.
    grant_version INTEGER NOT NULL DEFAULT 1,
    accepts_from VARCHAR(16) NOT NULL DEFAULT 'owner' CHECK (accepts_from IN ('owner', 'business')),
    accepts_agents BOOLEAN NOT NULL DEFAULT false,
    max_parallel SMALLINT NOT NULL DEFAULT 1 CHECK (max_parallel BETWEEN 1 AND 5),
    daily_run_limit INTEGER NOT NULL DEFAULT 50 CHECK (daily_run_limit BETWEEN 1 AND 1000),
    -- In kopecks. 0 = this agent may start nothing that costs money.
    monthly_budget_minor BIGINT NOT NULL DEFAULT 0 CHECK (monthly_budget_minor >= 0),
    deadline_mode VARCHAR(16) NOT NULL DEFAULT 'ask' CHECK (deadline_mode IN ('ask', 'template', 'auto')),
    default_due_days SMALLINT NOT NULL DEFAULT 1 CHECK (default_due_days BETWEEN 0 AND 60),
    version INTEGER NOT NULL DEFAULT 1,
    created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS ai_agents_business ON ai_agents (business_context, status);
CREATE INDEX IF NOT EXISTS ai_agents_owner ON ai_agents (owner_user_id);

-- What this agent may do, by key of services/agentWork/actions. It only narrows: the owner and the person who started the work need the right too.
CREATE TABLE IF NOT EXISTS ai_agent_grants (
    agent_id INTEGER NOT NULL REFERENCES ai_agents(id) ON DELETE CASCADE,
    action_key VARCHAR(64) NOT NULL,
    granted_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    granted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (agent_id, action_key)
);
