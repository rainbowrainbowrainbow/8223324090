'use strict';

/**
 * routes/agent-work.js - AI agents: the section «Агенти», «Доручити агенту» and the decisions of people.
 * Everything here is done by a signed-in person. An agent has no address and no token: it works inside the server through
 * services/agentWork/gateway.js. While agents are off in this business every address answers 404, but /status and what turns them on.
 * Rights: config/permissionRegistry.js, docs/access-decisions/ACCESS-2026-12-30-ai-agents.md. Spec: docs/specs/agent-work.md
 */
const router = require('express').Router();
const { pool } = require('../db');
const { authenticateToken, requireAction } = require('../middleware/auth');
const { registry } = require('../services/agentWork/actions');
const agents = require('../services/agentWork/agents');
const { journalWords } = require('../services/agentWork/audit');
const { AVATARS, EXECUTORS, ROLES } = require('../services/agentWork/constants');
const decisions = require('../services/agentWork/decisions');
const delegations = require('../services/agentWork/delegations');
const { AgentWorkError, refuse } = require('../services/agentWork/errors');
const { can, loadPerson } = require('../services/agentWork/people');
const safety = require('../services/agentWork/safety');
const schedules = require('../services/agentWork/schedules');
const settings = require('../services/agentWork/settings');
const views = require('../services/agentWork/views');
const { requireWritableBusinessScope, resolveBusinessScope } = require('../services/businessContext');
const { createLogger } = require('../utils/logger');

const log = createLogger('AgentWorkRoutes');

router.use(authenticateToken);
router.use((_req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });

/** One business at a time: an agent belongs to one company and never looks into another. */
const handle = (work, status = 200) => async (req, res) => {
    const scope = resolveBusinessScope(req);
    if (!requireWritableBusinessScope(req, res, scope)) return;
    try {
        res.status(status).json(await work({ user: req.user, businessContext: scope.activeContext }, req));
    } catch (error) {
        if (error instanceof AgentWorkError) return res.status(error.statusCode).json({ error: error.message, code: error.code, ...(error.details ? { details: error.details } : {}) });
        const known = Number(error?.statusCode) >= 400 && Number(error.statusCode) < 500;
        if (!known) log.error(`${req.method} ${req.path}: ${error.message}`);
        // A refusal of a CRM service (a closed task, somebody who cannot get tasks) keeps its status; its words are shown only when they are for people.
        res.status(known ? error.statusCode : 500).json({
            error: known && /[а-яіїє]/i.test(error.message) ? error.message : known ? 'CRM відмовила в цій дії. Оновіть сторінку.' : 'Не вдалося. Спробуйте ще раз.', code: known ? String(error.code || 'refused').toLowerCase() : 'crm_error'
        });
    }
};
const opened = async (who, id) => ({ work: await views.openWork(pool, { ...who, id }) });

/** Asked by every page that has a button «Доручити агенту», so it never fails: off is an ordinary answer. */
router.get('/status', handle(async ({ user, businessContext }) => {
    const [state, person] = [await settings.loadSettings(pool, businessContext), await loadPerson(pool, user.id, businessContext)];
    const enabled = settings.mayUse(person, state), canSwitch = can(person, settings.MANAGE_RIGHT);
    // Who turns agents on may be outside the pilot list; what the CRM has stopped today is told to them all the same.
    return { enabled, canSwitch, halted: enabled && state.halted, hasAgents: enabled && await agents.hasAgentFor(pool, person, businessContext), ...(canSwitch ? { mode: state.mode, signals: await safety.urgentToday(pool, businessContext) } : {}) };
}));

const settingsView = async ({ businessContext }) => {
    const state = await settings.loadSettings(pool, businessContext);
    const { rows } = await pool.query("SELECT id, COALESCE(NULLIF(name, ''), username) AS name FROM users WHERE id = ANY($1::int[]) ORDER BY 2", [state.pilotUserIds]);
    return { settings: { mode: state.mode, halted: state.halted, pilot: rows } };
};
router.get('/settings', requireAction('agents.settings.manage'), handle(settingsView));
router.put('/settings', requireAction('agents.settings.manage'), handle(async (who, req) => {
    await settings.saveSettings(pool, { ...who, mode: req.body?.mode, pilotUserIds: req.body?.pilotUserIds, halted: req.body?.halted });
    require('../services/agentWork/dispatcher').kick();
    return settingsView(who);
}));
/** People who can take part: for the pilot list and for a new owner of an agent. */
router.get('/people', handle(async ({ user, businessContext }) => {
    const person = await loadPerson(pool, user.id, businessContext);
    if (!can(person, settings.MANAGE_RIGHT) && !agents.isManager(person)) throw refuse('forbidden', 403, 'Недостатньо прав.');
    const { rows } = await pool.query("SELECT id, COALESCE(NULLIF(name, ''), username) AS name FROM users WHERE is_active IS NOT FALSE ORDER BY 2, id LIMIT 500");
    const people = [];
    for (const row of rows) {
        const other = await loadPerson(pool, row.id, businessContext);
        if (can(other, 'agents.use')) people.push({ id: row.id, name: row.name });
    }
    return { people };
}));
router.get('/audit', requireAction('agents.settings.manage'), handle(async ({ businessContext }, req) => {
    const { rows } = await pool.query(
        `SELECT journal.id, journal.at, journal.kind, journal.decision, journal.code, journal.action_key, journal.agent_id, agent.name AS agent_name, journal.task_id, journal.delegation_id, journal.actor_user_id, journal.initiator_user_id,
                COALESCE(NULLIF(actor.name, ''), actor.username) AS actor_name, COALESCE(NULLIF(initiator.name, ''), initiator.username) AS initiator_name
           FROM ai_agent_audit journal LEFT JOIN ai_agents agent ON agent.id = journal.agent_id LEFT JOIN users actor ON actor.id = journal.actor_user_id LEFT JOIN users initiator ON initiator.id = journal.initiator_user_id
          WHERE journal.business_context = $1 AND ($2::bigint IS NULL OR journal.id < $2) AND ($3 = FALSE OR journal.decision = 'deny') ORDER BY journal.id DESC LIMIT 100`,
        [businessContext, /^\d{1,18}$/.test(req.query.before || '') ? req.query.before : null, req.query.only === 'deny']);
    return { items: rows.map(row => ({ ...row, ...journalWords(row, registry.get(row.action_key)?.title) })) };
}));
router.get('/safety', requireAction('agents.settings.manage'), handle(who => safety.review(pool, who)));

// From here on the section must be on for this person.
router.use(requireAction('agents.use'));

router.get('/overview', handle(who => views.overview(pool, who)));
router.get('/attention', handle(who => views.attention(pool, who)));

router.get('/agents', handle(async who => ({ agents: await agents.listAgents(pool, who) })));
router.get('/agents/eligible', handle(async (who, req) => ({ agents: await agents.eligibleAgents(pool, { ...who, roleKey: req.query.roleKey || null }) })));
router.get('/agents/options', handle(async who => {
    const { person } = await agents.requirePerson(pool, who.user, who.businessContext);
    return {
        roles: Object.entries(ROLES).map(([key, role]) => ({ key, label: role.label, avatar: role.avatar, purpose: role.purpose, actions: role.actions })), avatars: AVATARS,
        executors: Object.entries(EXECUTORS).map(([key, executor]) => ({ key, ...executor })), actions: agents.grantOptions(person, who.businessContext)
    };
}));
router.post('/agents', handle(async (who, req) => ({ agent: await agents.createAgent(pool, { ...who, input: req.body || {} }) }), 201));
/** The ready agents of the roles nobody has yet; without `roleKey` all of them. */
router.post('/agents/ready', handle((who, req) => agents.addReadyAgents(pool, { ...who, roleKey: req.body?.roleKey ?? null }), 201));
router.get('/agents/:id', handle((who, req) => agents.agentCard(pool, { ...who, id: req.params.id })));
router.patch('/agents/:id', handle(async (who, req) => ({ agent: await agents.updateAgent(pool, { ...who, id: req.params.id, input: req.body || {} }) })));
router.post('/agents/:id/status', handle(async (who, req) => {
    const agent = await agents.setAgentStatus(pool, { ...who, id: req.params.id, status: req.body?.status });
    require('../services/agentWork/dispatcher').kick();
    return { agent };
}));

router.post('/delegations/preview', handle((who, req) => delegations.preview(pool, { ...who, source: req.body?.source, title: req.body?.title || null, roleKey: req.body?.roleKey || null })));
router.post('/delegations', handle((who, req) => {
    // Only these fields: the person comes from the session and can never be named in the request.
    const { agentId, source, task, goal, criterion, flexibility, latestDue, input, idempotencyKey } = req.body || {};
    return delegations.delegate(pool, { ...who, agentId, source, task, goal, criterion, flexibility, latestDue, input, idempotencyKey });
}, 202));
router.get('/delegations', handle(async (who, req) => {
    if (req.query.taskIds) return { items: await delegations.statesForSource(pool, { ...who, kind: 'task', ids: String(req.query.taskIds).split(',') }) };
    return views.listWork(pool, { ...who, state: req.query.state === 'closed' ? 'closed' : 'open', agentId: req.query.agentId, before: req.query.before });
}));
router.get('/delegations/:id', handle((who, req) => opened(who, req.params.id)));
router.post('/delegations/:id/decision', handle(async (who, req) => opened(who, await decisions.decideWork(pool, { ...who, id: req.params.id, decision: req.body?.decision, comment: req.body?.comment, version: req.body?.version }))));
router.post('/delegations/:id/stop', handle(async (who, req) => opened(who, await decisions.stopWork(pool, { ...who, id: req.params.id }))));
router.post('/delegations/:id/retry', handle(async (who, req) => opened(who, await decisions.retryWork(pool, { ...who, id: req.params.id }))));
router.post('/questions/:id/answer', handle(async (who, req) => opened(who, await decisions.answerQuestion(pool, { ...who, questionId: req.params.id, answer: req.body?.answer }))));
router.post('/approvals/:id/decision', handle(async (who, req) => {
    const approval = await decisions.decideApproval(pool, { ...who, approvalId: req.params.id, factsHash: req.body?.factsHash, decision: req.body?.decision, comment: req.body?.comment });
    return { approval: { id: approval.id, state: approval.state, stateLabel: views.APPROVAL_LABELS[approval.state] } };
}));

// «За розкладом». The list comes with /overview; whose schedule it is comes from the session, as everywhere.
router.post('/schedules', handle(async (who, req) => ({ schedule: await schedules.createSchedule(pool, { ...who, input: req.body || {} }) }), 201));
router.patch('/schedules/:id', handle(async (who, req) => ({ schedule: await schedules.updateSchedule(pool, { ...who, id: req.params.id, input: req.body || {} }) })));
router.post('/schedules/:id/status', handle(async (who, req) => ({ schedule: await schedules.setScheduleStatus(pool, { ...who, id: req.params.id, status: req.body?.status }) })));

module.exports = router;
