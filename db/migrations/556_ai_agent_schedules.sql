-- MIGRATION_KIND: schema
-- SAFETY: Additive and idempotent. Creates one new empty table that points to agents and users. No existing row is read, updated or deleted.
-- ROLLBACK: Restore the previous application; it ignores the table and nothing starts by itself any more. Work that has already begun stays ordinary work.

-- «Щопонеділка о 09:00»: an agent begins the same work on chosen days. It starts for the person who has set it up, with the rights they have at that moment.
CREATE TABLE IF NOT EXISTS ai_agent_schedules (
    id SERIAL PRIMARY KEY,
    business_context VARCHAR(64) NOT NULL,
    agent_id INTEGER NOT NULL REFERENCES ai_agents(id) ON DELETE RESTRICT,
    -- ai_agents.grant_version when the person set this up. It grows when the agent loses rights or gets another owner: then the person looks again.
    grant_version INTEGER NOT NULL,
    -- On whose behalf it starts and who answers for the tasks. Nobody else can change it: that would be work with the rights of another person.
    owner_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    title VARCHAR(200) NOT NULL,
    goal TEXT,
    -- 1 is Monday, 7 is Sunday. The time is on the clock in Kyiv, also when the clock changes.
    weekdays SMALLINT[] NOT NULL CHECK (cardinality(weekdays) BETWEEN 1 AND 7 AND weekdays <@ ARRAY[1, 2, 3, 4, 5, 6, 7]::SMALLINT[]),
    minute_of_day SMALLINT NOT NULL CHECK (minute_of_day BETWEEN 0 AND 1439),
    due_days SMALLINT NOT NULL DEFAULT 0 CHECK (due_days BETWEEN 0 AND 60),
    until_day DATE,
    status VARCHAR(16) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'finished', 'removed')),
    status_reason VARCHAR(40),
    -- The next start, or nothing while it is not active.
    next_run_at TIMESTAMPTZ,
    -- The last day that is settled: the work has begun, or it is known why not. One day never begins twice.
    last_day DATE,
    last_outcome VARCHAR(24),
    last_delegation_id INTEGER REFERENCES ai_agent_delegations(id) ON DELETE SET NULL,
    version INTEGER NOT NULL DEFAULT 1,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS ai_agent_schedules_due ON ai_agent_schedules (next_run_at) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS ai_agent_schedules_business ON ai_agent_schedules (business_context, owner_user_id) WHERE status <> 'removed';
