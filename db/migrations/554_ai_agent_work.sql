-- MIGRATION_KIND: schema
-- SAFETY: Additive and idempotent. Creates four new empty tables that point to tasks and users. No task, message or other existing row is read, updated or deleted.
-- ROLLBACK: Restore the previous application; it ignores the tables, and the tasks behind the work stay ordinary tasks. Keep the tables: they hold reports people have accepted.

-- One piece of work an agent does for an ordinary task. The task keeps its responsible person; the state of the work is here.
CREATE TABLE IF NOT EXISTS ai_agent_delegations (
    id SERIAL PRIMARY KEY,
    -- One number for a whole tree of work, also given to outside systems.
    correlation_id UUID NOT NULL DEFAULT gen_random_uuid(),
    business_context VARCHAR(64) NOT NULL,
    task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    root_task_id INTEGER NOT NULL,
    parent_id INTEGER REFERENCES ai_agent_delegations(id) ON DELETE CASCADE,
    depth SMALLINT NOT NULL DEFAULT 0 CHECK (depth BETWEEN 0 AND 10),
    -- The logical step inside a tree, so that two agents do not do the same thing twice.
    step_key VARCHAR(120),
    agent_id INTEGER NOT NULL REFERENCES ai_agents(id) ON DELETE RESTRICT,
    grant_version INTEGER NOT NULL,
    -- Who started the work: the signed-in person, or the same person copied from the parent. Never a name from a text.
    initiator_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    -- Who answers for the result and accepts it is always the owner of the task; it is not copied here.
    source_kind VARCHAR(24) NOT NULL,
    source_id VARCHAR(80),
    -- For a chat message: whose words these are and what they were when the work was given.
    source_author_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    source_channel_id INTEGER,
    source_hash CHAR(64),
    goal TEXT NOT NULL,
    criterion TEXT,
    flexibility VARCHAR(16) NOT NULL DEFAULT 'fixed' CHECK (flexibility IN ('fixed', 'flexible', 'auto')),
    latest_due DATE,
    input JSONB NOT NULL DEFAULT '{}'::jsonb,
    state VARCHAR(20) NOT NULL DEFAULT 'queued' CHECK (state IN
        ('queued', 'running', 'needs_input', 'needs_approval', 'waiting_agents', 'ready_for_review', 'failed', 'paused', 'accepted', 'stopped')),
    state_reason VARCHAR(40),
    -- Raised by «Повернути»: an answer or a report of an earlier round cannot close a later one.
    round SMALLINT NOT NULL DEFAULT 1,
    idempotency_key VARCHAR(120),
    version INTEGER NOT NULL DEFAULT 1,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    started_at TIMESTAMPTZ,
    submitted_at TIMESTAMPTZ,
    closed_at TIMESTAMPTZ,
    closed_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS ai_agent_delegations_one_open_per_task ON ai_agent_delegations (task_id) WHERE state NOT IN ('accepted', 'stopped');
CREATE UNIQUE INDEX IF NOT EXISTS ai_agent_delegations_one_open_per_source ON ai_agent_delegations (business_context, source_kind, source_id)
    WHERE parent_id IS NULL AND source_id IS NOT NULL AND source_kind NOT IN ('task', 'agents_page') AND state NOT IN ('accepted', 'stopped');
CREATE UNIQUE INDEX IF NOT EXISTS ai_agent_delegations_one_step ON ai_agent_delegations (root_task_id, step_key) WHERE step_key IS NOT NULL AND state <> 'stopped';
CREATE UNIQUE INDEX IF NOT EXISTS ai_agent_delegations_request ON ai_agent_delegations (initiator_user_id, business_context, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS ai_agent_delegations_tree ON ai_agent_delegations (root_task_id);
CREATE INDEX IF NOT EXISTS ai_agent_delegations_agent ON ai_agent_delegations (agent_id, state);
CREATE INDEX IF NOT EXISTS ai_agent_delegations_initiator ON ai_agent_delegations (initiator_user_id, state);

-- One start of the executor. Every answer, approval or return starts a new run, so a restart of the server loses nothing.
CREATE TABLE IF NOT EXISTS ai_agent_runs (
    id SERIAL PRIMARY KEY,
    delegation_id INTEGER NOT NULL REFERENCES ai_agent_delegations(id) ON DELETE CASCADE,
    agent_id INTEGER NOT NULL REFERENCES ai_agents(id) ON DELETE RESTRICT,
    reason VARCHAR(24) NOT NULL,
    attempt SMALLINT NOT NULL DEFAULT 1,
    state VARCHAR(16) NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'running', 'finished', 'failed', 'stopped')),
    run_after TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    -- Given to the run that took the work. A late answer of an older run carries an old one and is refused.
    claim_token UUID,
    lease_until TIMESTAMPTZ,
    outcome VARCHAR(24),
    error_code VARCHAR(48),
    cost_minor BIGINT NOT NULL DEFAULT 0 CHECK (cost_minor >= 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    started_at TIMESTAMPTZ,
    finished_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS ai_agent_runs_one_live ON ai_agent_runs (delegation_id) WHERE state IN ('queued', 'running');
CREATE INDEX IF NOT EXISTS ai_agent_runs_queue ON ai_agent_runs (run_after, id) WHERE state = 'queued';
CREATE INDEX IF NOT EXISTS ai_agent_runs_agent_day ON ai_agent_runs (agent_id, started_at);

-- What the agent did not understand. Only the responsible person sees it; the answer continues the same task.
CREATE TABLE IF NOT EXISTS ai_agent_questions (
    id SERIAL PRIMARY KEY,
    delegation_id INTEGER NOT NULL REFERENCES ai_agent_delegations(id) ON DELETE CASCADE,
    round SMALLINT NOT NULL,
    question_key VARCHAR(80) NOT NULL,
    question TEXT NOT NULL,
    options JSONB NOT NULL DEFAULT '[]'::jsonb,
    asked_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    state VARCHAR(16) NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'answered', 'withdrawn')),
    answer TEXT,
    answered_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    answered_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (delegation_id, round, question_key)
);
CREATE INDEX IF NOT EXISTS ai_agent_questions_open ON ai_agent_questions (asked_user_id) WHERE state = 'open';

-- «Готово до перевірки»: every version stays, also after a return.
CREATE TABLE IF NOT EXISTS ai_agent_reports (
    id SERIAL PRIMARY KEY,
    delegation_id INTEGER NOT NULL REFERENCES ai_agent_delegations(id) ON DELETE CASCADE,
    round SMALLINT NOT NULL,
    summary TEXT NOT NULL,
    -- { facts: [{ label, value, source }], actions: [], notDone: [], unknown: [], proposal }
    body JSONB NOT NULL DEFAULT '{}'::jsonb,
    decision VARCHAR(16) CHECK (decision IN ('accepted', 'returned')),
    comment TEXT,
    decided_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    decided_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (delegation_id, round)
);
