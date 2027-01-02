'use strict';

/** Agents: who owns them, what they may do, pause and disconnect. An agent is never an account and never an employee. */
const { registry, worksIn } = require('./actions');
const params = require('./actions/params');
const { audit, recordEvent } = require('./audit');
const { AVATARS, EXECUTORS, REASON_LABELS, ROLES } = require('./constants');
const { refuse } = require('./errors');
const { can, loadPerson, missingRight, personName } = require('./people');
const { NEVER, allowedActions, buildPrompt } = require('./prompt');
const { hasSection, loadSettings, mayUse } = require('./settings');
const { WORK_COLUMNS, WORK_TABLES, inTransaction, resumeAgentWork, suspendAgentWork } = require('./store');

const MANAGE_RIGHT = 'agents.manage_team';
const isManager = person => can(person, MANAGE_RIGHT);
const isOwner = (person, agent) => Number(agent.owner_user_id) === Number(person.id);

const AGENT_COLUMNS = `agent.*, COALESCE(NULLIF(owner.name, ''), owner.username) AS owner_name, owner.is_active IS NOT FALSE AND owner.id IS NOT NULL AS owner_active,
    ARRAY(SELECT action_key FROM ai_agent_grants grants WHERE grants.agent_id = agent.id ORDER BY action_key) AS grants`;

/** The person with a live right to the section, or a refusal. Everything a person does with agents starts here. */
async function requirePerson(db, user, businessContext) {
    const [person, settings] = [await loadPerson(db, user?.id, businessContext), await loadSettings(db, businessContext)];
    if (settings.mode === 'off') throw refuse('agent_work_disabled', 404, 'Розділ «Агенти» ще не ввімкнено.');
    if (!mayUse(person, settings)) throw refuse('forbidden', 403, 'У вас немає доступу до агентів.');
    return { person, settings };
}

async function loadAgent(db, id, businessContext, { lock = '' } = {}) {
    const number = Number(id);
    if (!Number.isSafeInteger(number) || number < 1 || number > 2147483647) return null;
    const { rows: [agent] } = await db.query(
        `SELECT ${AGENT_COLUMNS} FROM ai_agents agent LEFT JOIN users owner ON owner.id = agent.owner_user_id
          WHERE agent.id = $1 AND agent.business_context = $2 ${lock}`, [number, businessContext]);
    return agent || null;
}

const notFound = () => refuse('agent_not_found', 404, 'Агента не знайдено.');

/** May this person give this agent work? What the agent can do ends where the rights of the person end, so without them there is nothing to give. */
const mayDelegateTo = (person, agent) => isOwner(person, agent)
    || (agent.accepts_from === 'business' && !missingRight(person, registry.get(ROLES[agent.role_key]?.needs)?.requires));

function whyUnavailable(agent) {
    if (agent.status === 'revoked') return 'Від’єднано';
    if (agent.status === 'paused') return 'На паузі';
    if (!agent.owner_user_id || agent.owner_active === false) return 'Немає власника';
    if (!EXECUTORS[agent.executor]?.connected) return 'Потрібне налаштування';
    return null;
}

/** Everybody who may give the agent work sees its name; rights, limits and money are for the owner and the managers. */
function viewAgent(person, agent, extra = {}) {
    const full = isOwner(person, agent) || isManager(person);
    return {
        id: agent.id, name: agent.name, roleKey: agent.role_key, roleLabel: ROLES[agent.role_key]?.label || 'Помічник', avatar: agent.avatar, purpose: agent.purpose,
        owner: agent.owner_user_id ? { id: agent.owner_user_id, name: agent.owner_name, active: agent.owner_active } : null,
        mine: isOwner(person, agent), status: agent.status, unavailable: whyUnavailable(agent), canDelegate: !whyUnavailable(agent) && mayDelegateTo(person, agent),
        executor: { key: agent.executor, label: EXECUTORS[agent.executor]?.label || agent.executor, connected: EXECUTORS[agent.executor]?.connected === true, ai: EXECUTORS[agent.executor]?.ai === true, note: EXECUTORS[agent.executor]?.note },
        ...(full ? {
            canManage: true, grants: agent.grants, acceptsFrom: agent.accepts_from, acceptsAgents: agent.accepts_agents, maxParallel: agent.max_parallel,
            dailyRunLimit: agent.daily_run_limit, monthlyBudgetMinor: Number(agent.monthly_budget_minor), deadlineMode: agent.deadline_mode, defaultDueDays: agent.default_due_days,
            statusReason: agent.status_reason ? REASON_LABELS[agent.status_reason] || null : null, version: agent.version, createdAt: agent.created_at
        } : {}),
        ...extra
    };
}

/** Numbers under an agent. Work the viewer may not see is only counted for the owner and the managers. */
async function loadCounters(db, agentIds) {
    const { rows } = await db.query(
        `SELECT agent.id,
                (SELECT COUNT(*) FROM ai_agent_delegations work WHERE work.agent_id = agent.id AND work.state = 'running')::int AS running,
                (SELECT COUNT(*) FROM ai_agent_delegations work WHERE work.agent_id = agent.id AND work.state = 'queued')::int AS queued,
                (SELECT COUNT(*) FROM ai_agent_delegations work WHERE work.agent_id = agent.id AND work.state IN ('needs_input', 'needs_approval', 'waiting_agents', 'paused', 'failed'))::int AS waiting,
                (SELECT COUNT(*) FROM ai_agent_delegations work WHERE work.agent_id = agent.id AND work.state = 'ready_for_review')::int AS review,
                (SELECT COUNT(*) FROM ai_agent_delegations work WHERE work.agent_id = agent.id AND work.state = 'accepted')::int AS accepted,
                (SELECT COUNT(*) FROM ai_agent_runs run WHERE run.agent_id = agent.id AND run.started_at >= date_trunc('day', NOW() AT TIME ZONE 'Europe/Kyiv') AT TIME ZONE 'Europe/Kyiv')::int AS runs_today,
                (SELECT COALESCE(SUM(run.cost_minor), 0) FROM ai_agent_runs run WHERE run.agent_id = agent.id AND run.started_at >= date_trunc('month', NOW() AT TIME ZONE 'Europe/Kyiv') AT TIME ZONE 'Europe/Kyiv')::bigint AS spent_minor,
                (SELECT MAX(run.started_at) FROM ai_agent_runs run WHERE run.agent_id = agent.id) AS last_run_at
           FROM ai_agents agent WHERE agent.id = ANY($1::int[])`, [agentIds]);
    return new Map(rows.map(row => [row.id, {
        running: row.running, queued: row.queued, waiting: row.waiting, review: row.review, accepted: row.accepted,
        runsToday: row.runs_today, spentMinor: Number(row.spent_minor), lastRunAt: row.last_run_at
    }]));
}

async function listAgents(db, { user, businessContext }) {
    const { person } = await requirePerson(db, user, businessContext);
    const { rows } = await db.query(
        `SELECT ${AGENT_COLUMNS} FROM ai_agents agent LEFT JOIN users owner ON owner.id = agent.owner_user_id
          WHERE agent.business_context = $1 AND (agent.owner_user_id = $2 OR $3 OR (agent.accepts_from = 'business' AND agent.status <> 'revoked'))
          ORDER BY (agent.owner_user_id = $2) DESC, agent.status = 'revoked', LOWER(agent.name), agent.id`, [businessContext, person.id, isManager(person)]);
    const counters = await loadCounters(db, rows.map(row => row.id));
    return rows.map(row => viewAgent(person, row, isOwner(person, row) || isManager(person) ? { counters: counters.get(row.id) } : {}));
}

/** Agents this person may give work to now. The ones that cannot take it are not offered. */
async function eligibleAgents(db, { user, businessContext, roleKey = null }) {
    return (await listAgents(db, { user, businessContext })).filter(agent => agent.canDelegate && (!roleKey || agent.roleKey === roleKey));
}

/** Whether «Доручити агенту» has anybody to offer to this person. */
async function hasAgentFor(db, person, businessContext) {
    const { rows } = await db.query(
        `SELECT ${AGENT_COLUMNS} FROM ai_agents agent LEFT JOIN users owner ON owner.id = agent.owner_user_id
          WHERE agent.business_context = $1 AND agent.status = 'active' AND (agent.owner_user_id = $2 OR agent.accepts_from = 'business')`, [businessContext, person.id]);
    return rows.some(agent => !whyUnavailable(agent) && mayDelegateTo(person, agent));
}

/** The card of an agent: what it does and never does for everybody who sees it; its rights and its instruction for the owner and the managers. */
async function agentCard(db, { user, businessContext, id }) {
    const agent = (await listAgents(db, { user, businessContext })).find(one => one.id === Number(id));
    if (!agent) throw notFound();
    return {
        agent, plan: ROLES[agent.roleKey]?.plan || '', never: NEVER,
        ...(agent.canManage ? { can: allowedActions(agent.grants), prompt: buildPrompt(agent) } : {})
    };
}

function readFields(input, before = {}) {
    const has = name => Object.hasOwn(input, name) && input[name] !== undefined;
    const pick = (name, read, fallback) => (has(name) ? read(input[name]) : fallback);
    const oneOf = (list, message) => value => { if (!list.includes(value)) throw refuse('bad_agent', 400, message); return value; };
    const whole = (min, max, message) => value => { const number = Number(value); if (!Number.isInteger(number) || number < min || number > max) throw refuse('bad_agent', 400, message); return number; };
    const name = pick('name', value => params.text(value, 80, { required: true, name: 'ім’я агента' }), before.name);
    if (!name) throw refuse('bad_agent', 400, 'Дайте агентові ім’я.');
    return {
        name, role_key: pick('roleKey', oneOf(Object.keys(ROLES), 'Невідома роль агента.'), before.role_key || 'general'),
        avatar: pick('avatar', oneOf(AVATARS, 'Невідомий значок.'), before.avatar || 'spark'),
        purpose: pick('purpose', value => params.text(value, 500, { name: 'призначення' }), before.purpose ?? null),
        executor: pick('executor', oneOf(Object.keys(EXECUTORS), 'Невідоме підключення.'), before.executor || 'script'),
        accepts_from: pick('acceptsFrom', oneOf(['owner', 'business'], 'Невідомо, від кого приймати задачі.'), before.accepts_from || 'owner'),
        accepts_agents: pick('acceptsAgents', value => value === true, before.accepts_agents ?? false),
        max_parallel: pick('maxParallel', whole(1, 5, 'Одночасних робіт може бути від 1 до 5.'), before.max_parallel ?? 1),
        daily_run_limit: pick('dailyRunLimit', whole(1, 1000, 'Денний ліміт: від 1 до 1000 запусків.'), before.daily_run_limit ?? 50),
        monthly_budget_minor: pick('monthlyBudgetMinor', whole(0, 100000000, 'Неправильний бюджет.'), Number(before.monthly_budget_minor ?? 0)),
        deadline_mode: pick('deadlineMode', oneOf(['ask', 'template', 'auto'], 'Невідоме правило строків.'), before.deadline_mode || 'ask'),
        default_due_days: pick('defaultDueDays', whole(0, 60, 'Типовий строк: від 0 до 60 днів.'), before.default_due_days ?? 1)
    };
}

/** An owner can pass on only what they may do themselves. It is checked again at every action, so this is a hint and not the guard. */
function readGrants(owner, businessContext, wanted) {
    const keys = [...new Set((Array.isArray(wanted) ? wanted : []).map(String))];
    const refused = keys.filter(key => { const action = registry.get(key); return !action || action.personOnly || !worksIn(action, businessContext) || missingRight(owner, action.requires); });
    if (refused.length) throw refuse('grant_not_allowed', 403, 'Агентові можна дозволити лише те, що дозволено його власнику.', { actions: refused });
    return keys;
}

/** What the owner may allow, with the reason why the rest is closed. What only people do is not offered at all. */
function grantOptions(owner, businessContext) {
    return registry.list(businessContext).filter(action => !action.personOnly).map(action => ({
        key: action.key, title: action.title, risk: action.risk, writes: action.writes, allowed: !missingRight(owner, action.requires)
    }));
}

async function saveGrants(client, agentId, keys, personId) {
    await client.query('DELETE FROM ai_agent_grants WHERE agent_id = $1 AND NOT (action_key = ANY($2::text[]))', [agentId, keys]);
    await client.query('INSERT INTO ai_agent_grants (agent_id, action_key, granted_by_user_id) SELECT $1, key, $3 FROM unnest($2::text[]) AS key ON CONFLICT DO NOTHING', [agentId, keys, personId]);
}

const FIELD_NAMES = Object.freeze(['name', 'role_key', 'avatar', 'purpose', 'executor', 'accepts_from', 'accepts_agents', 'max_parallel', 'daily_run_limit',
    'monthly_budget_minor', 'deadline_mode', 'default_due_days']);

const valuesOf = fields => FIELD_NAMES.map(name => (name === 'purpose' ? fields.purpose ?? ROLES[fields.role_key].purpose : fields[name]));
/** A new agent gets the usual actions of its role, but only those its owner has. */
const usualGrants = (owner, businessContext, roleKey) => grantOptions(owner, businessContext)
    .filter(action => action.allowed && ROLES[roleKey].actions.includes(action.key)).map(action => action.key);

async function createAgent(db, { user, businessContext, input = {} }) {
    const { person } = await requirePerson(db, user, businessContext);
    const fields = readFields(input);
    const keys = Array.isArray(input.grants) ? readGrants(person, businessContext, input.grants) : usualGrants(person, businessContext, fields.role_key);
    const values = valuesOf(fields);
    const id = await inTransaction(db, async client => {
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`agents:${businessContext}:${person.id}`]);
        // The same press again after a lost answer. Two equal agents of one person could not be told apart.
        const { rows: [same] } = await client.query(
            `SELECT agent.id FROM ai_agents agent WHERE agent.business_context = $1 AND agent.owner_user_id = $2 AND agent.status = 'active'
                AND ${FIELD_NAMES.map((name, index) => `agent.${name} IS NOT DISTINCT FROM $${index + 4}`).join(' AND ')}
                AND ARRAY(SELECT given.action_key::text FROM ai_agent_grants given WHERE given.agent_id = agent.id ORDER BY given.action_key::text COLLATE "C") = $3::text[]`,
            [businessContext, person.id, [...new Set(keys)].sort(), ...values]);
        if (same) return same.id;
        return insertAgent(client, { person, businessContext, values, keys });
    });
    return viewAgent(person, await loadAgent(db, id, businessContext));
}

async function insertAgent(client, { person, businessContext, values, keys }) {
    const { rows: [row] } = await client.query(
        `INSERT INTO ai_agents (business_context, owner_user_id, created_by_user_id, ${FIELD_NAMES.join(', ')})
         VALUES ($1, $2, $2, ${FIELD_NAMES.map((_, index) => `$${index + 3}`).join(', ')}) RETURNING id`, [businessContext, person.id, ...values]);
    await saveGrants(client, row.id, keys, person.id);
    await audit(client, { businessContext, kind: 'agent', decision: 'info', code: 'created', agentId: row.id, ownerUserId: person.id, actorUserId: person.id });
    return row.id;
}

// ── The ready team: an agent for every role, for everybody in the business ──

/** Roles that work in this business and have no agent for everybody yet. */
async function openRoles(db, businessContext) {
    const { rows } = await db.query("SELECT DISTINCT role_key FROM ai_agents WHERE business_context = $1 AND accepts_from = 'business' AND status <> 'revoked'", [businessContext]);
    return Object.keys(ROLES).filter(key => worksIn(registry.get(ROLES[key].needs), businessContext) && !rows.some(row => row.role_key === key));
}

/** The ready agents a manager can add with one press. For anybody else there are none. */
async function readyAgents(db, { user, businessContext }) {
    const { person } = await requirePerson(db, user, businessContext);
    if (!isManager(person)) return [];
    return (await openRoles(db, businessContext)).map(key => ({ roleKey: key, name: ROLES[key].label, avatar: ROLES[key].avatar, purpose: ROLES[key].purpose }));
}

/** Adds the ready agents, or one of them. Whoever presses becomes their owner, so they can do no more than this person. A second press adds nothing. */
async function addReadyAgents(db, { user, businessContext, roleKey = null }) {
    const { person } = await requirePerson(db, user, businessContext);
    if (!isManager(person)) throw refuse('forbidden', 403, 'Додати команду агентів може лише власник CRM або директор.');
    if (roleKey !== null && !Object.hasOwn(ROLES, roleKey)) throw refuse('bad_agent', 400, 'Невідома роль агента.');
    return inTransaction(db, async client => {
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`agents-ready:${businessContext}`]);
        const added = [];
        for (const key of await openRoles(client, businessContext)) {
            if (roleKey && key !== roleKey) continue;
            const fields = readFields({ name: ROLES[key].label, roleKey: key, avatar: ROLES[key].avatar, acceptsFrom: 'business', acceptsAgents: true });
            added.push(await insertAgent(client, { person, businessContext, values: valuesOf(fields), keys: usualGrants(person, businessContext, key) }));
        }
        return { added: added.length };
    });
}

/** The agent for a change by this person: the owner or a manager, nobody else and with no hint that it exists. */
async function agentToChange(client, person, id, businessContext) {
    const agent = await loadAgent(client, id, businessContext, { lock: 'FOR UPDATE OF agent' });
    if (!agent || !(isOwner(person, agent) || isManager(person))) throw notFound();
    return agent;
}

async function updateAgent(db, { user, businessContext, id, input = {} }) {
    const { person } = await requirePerson(db, user, businessContext);
    await inTransaction(db, async client => {
        const agent = await agentToChange(client, person, id, businessContext);
        if (agent.status === 'revoked') throw refuse('agent_revoked', 409, 'Від’єднаного агента вже не змінити. Створіть нового.');
        if (input.version !== undefined && Number(input.version) !== agent.version) throw refuse('changed', 409, 'Агента вже змінили. Оновіть сторінку.');
        const fields = readFields(input, agent);
        const ownerId = input.ownerUserId === undefined ? agent.owner_user_id : params.id(input.ownerUserId, { required: true, name: 'власник' });
        const newOwner = Number(ownerId) !== Number(agent.owner_user_id);
        if (newOwner && !isManager(person)) throw refuse('forbidden', 403, 'Передати агента іншій людині може лише керівник.');
        const owner = await loadPerson(client, ownerId, businessContext);
        if (!owner || !mayUse(owner, await loadSettings(client, businessContext))) throw refuse('bad_agent', 400, 'Ця людина не може бути власником агента.');
        // A new owner starts with what they may do themselves.
        const keys = input.grants === undefined
            ? agent.grants.filter(key => !newOwner || (registry.get(key) && !missingRight(owner, registry.get(key).requires)))
            : readGrants(owner, businessContext, input.grants);
        const narrowed = newOwner || agent.grants.some(key => !keys.includes(key)) || fields.executor !== agent.executor;
        await client.query(
            `UPDATE ai_agents SET ${FIELD_NAMES.map((name, index) => `${name} = $${index + 4}`).join(', ')}, owner_user_id = $2,
                    grant_version = grant_version + $3, version = version + 1, updated_at = NOW() WHERE id = $1`,
            [agent.id, ownerId, narrowed ? 1 : 0, ...FIELD_NAMES.map(name => fields[name])]);
        await saveGrants(client, agent.id, keys, person.id);
        await audit(client, { businessContext, kind: 'agent', decision: 'info', code: newOwner ? 'owner_changed' : narrowed ? 'rights_narrowed' : 'changed', agentId: agent.id, ownerUserId: ownerId, actorUserId: person.id });
        // Work begun with the wider rights may not go on with them.
        if (narrowed) await suspendAgentWork(client, agent.id, 'failed', 'grant_changed', person.id);
    });
    return viewAgent(person, await loadAgent(db, id, businessContext));
}

/** «Пауза», «Продовжити», «Від’єднати». After the answer the agent does nothing more: an action in hand is waited for, the next is refused. */
async function setAgentStatus(db, { user, businessContext, id, status }) {
    if (!['active', 'paused', 'revoked'].includes(status)) throw refuse('bad_agent', 400, 'Невідомий стан агента.');
    const { person } = await requirePerson(db, user, businessContext);
    await inTransaction(db, async client => {
        const agent = await agentToChange(client, person, id, businessContext);
        if (agent.status === status) return;
        if (agent.status === 'revoked') throw refuse('agent_revoked', 409, 'Від’єднаного агента не повернути. Створіть нового.');
        if (status === 'active') {
            const owner = await loadPerson(client, agent.owner_user_id, businessContext);
            if (!owner || !hasSection(owner)) throw refuse('owner_no_section', 409, 'У власника агента немає доступу до розділу «Агенти». Спершу передайте агента іншій людині.');
        }
        await changeStatus(client, agent, status, status === 'revoked' ? 'agent_revoked' : status === 'paused' ? 'agent_paused' : null, person.id);
    });
    return viewAgent(person, await loadAgent(db, id, businessContext));
}

async function changeStatus(client, agent, status, reason, personId = null) {
    await client.query(
        `UPDATE ai_agents SET status = $2, status_reason = $3, status_changed_at = NOW(), updated_at = NOW(), version = version + 1,
                grant_version = grant_version + $4 WHERE id = $1`, [agent.id, status, reason, status === 'revoked' ? 1 : 0]);
    await audit(client, { businessContext: agent.business_context, kind: 'agent', decision: 'info', code: status, agentId: agent.id, ownerUserId: agent.owner_user_id, actorUserId: personId });
    // A pause of a person keeps the work for later. When the owner has lost the section, somebody has to take it over now.
    if (status === 'paused') await suspendAgentWork(client, agent.id, reason === 'owner_no_section' ? 'failed' : 'paused', reason, personId);
    else if (status === 'active') await resumeAgentWork(client, agent.id, personId);
    else {
        await suspendAgentWork(client, agent.id, 'failed', reason, personId);
        const { rows } = await client.query(`SELECT ${WORK_COLUMNS} FROM ${WORK_TABLES} WHERE work.agent_id = $1 AND work.state NOT IN ('accepted', 'stopped')`, [agent.id]);
        for (const work of rows) await recordEvent(client, work, 'grant.revoked', personId);
    }
}

/** What has to happen to an agent because of its owner: they left the business (for good) or lost the section (until they get it back). */
async function ownerVerdict(db, agent) {
    const owner = await loadPerson(db, agent.owner_user_id, agent.business_context);
    if (!owner) return agent.status === 'revoked' ? null : ['revoked', 'owner_left'];
    return hasSection(owner) || agent.status !== 'active' ? null : ['paused', 'owner_no_section'];
}

/** A person has left or lost the section: their agents stop, reports and history stay, the rest waits for a person who can take it over. */
async function stopAgentsWithoutOwner(db) {
    const { rows } = await db.query("SELECT id, business_context, owner_user_id, status FROM ai_agents WHERE status <> 'revoked'");
    const stopped = [];
    for (const row of rows) {
        if (!await ownerVerdict(db, row)) continue;
        await inTransaction(db, async client => {
            const agent = await loadAgent(client, row.id, row.business_context, { lock: 'FOR UPDATE OF agent' });
            // Read again under the lock: the agent may have got a new owner a moment ago.
            const verdict = agent && await ownerVerdict(client, agent);
            if (!verdict) return;
            await changeStatus(client, agent, ...verdict);
            stopped.push(agent.id);
        });
    }
    return stopped;
}

module.exports = {
    MANAGE_RIGHT, addReadyAgents, agentCard, createAgent, eligibleAgents, grantOptions, hasAgentFor, isManager, isOwner, listAgents, loadAgent, mayDelegateTo, personName, readyAgents, requirePerson,
    setAgentStatus, stopAgentsWithoutOwner, updateAgent, viewAgent, whyUnavailable
};
