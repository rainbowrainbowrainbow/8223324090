'use strict';

/**
 * Personal card «Агент чекає на вас»: a question, an approval, a finished report, a stop of the agent or of its schedule, for the person who decides.
 * The words come from the work itself when its owner opens the card, so they are never in the message, the push or an event.
 * Agents work at any hour, people do not: outside 09:00-20:00 only signs of danger are sent. Off together with the section «Агенти».
 */
const { DEFAULT_BUSINESS_CONTEXT } = require('../businessContext');

const DAY_STARTS = 9;
const DAY_ENDS = 20;
const LOOKBACK_HOURS = 72;
const TITLES = Object.freeze({ question: 'Агент питає', approval: 'Потрібне ваше погодження', report: 'Готово до перевірки', failed: 'Агентові потрібна допомога', schedule: 'Розклад агента спинився' });

const kyivHour = moment => Number(new Date(moment).toLocaleString('en-GB', { hour: '2-digit', hour12: false, timeZone: 'Europe/Kyiv' })) % 24;
const inWorkingHours = moment => kyivHour(moment) >= DAY_STARTS && kyivHour(moment) < DAY_ENDS;

/** What is waiting now, with the key of its card. Another question, another round and another failure are other cards. */
const WAITING = `
    SELECT 'question:' || question.id AS subject, work.id AS work_id, work.state_reason = 'risk' AS risk, NULL::int AS approval_id
      FROM ai_agent_questions question JOIN ai_agent_delegations work ON work.id = question.delegation_id
     WHERE question.state = 'open' AND work.state = 'needs_input' AND question.round = work.round AND work.business_context = $1 AND work.updated_at > NOW() - make_interval(hours => $2)
    UNION ALL SELECT 'report:' || work.id || ':' || work.round, work.id, report.body->>'risk' = 'true', NULL
      FROM ai_agent_delegations work JOIN ai_agent_reports report ON report.delegation_id = work.id AND report.round = work.round
     WHERE work.state = 'ready_for_review' AND work.parent_id IS NULL AND work.business_context = $1 AND work.updated_at > NOW() - make_interval(hours => $2)
    UNION ALL SELECT 'failed:' || work.id || ':' || work.version, work.id, FALSE, NULL
      FROM ai_agent_delegations work WHERE work.state = 'failed' AND work.business_context = $1 AND work.updated_at > NOW() - make_interval(hours => $2)
    UNION ALL SELECT 'approval:' || approval.id, approval.delegation_id, FALSE, approval.id
      FROM action_approvals approval WHERE approval.state = 'open' AND approval.expires_at > NOW() AND approval.delegation_id IS NOT NULL AND approval.business_context = $1`;

async function collect(client, { participants, now = Date.now(), add }) {
    const settings = await require('../agentWork/settings').loadSettings(client, DEFAULT_BUSINESS_CONTEXT);
    if (settings.mode === 'off') return;
    const { rows } = await client.query(
        `SELECT waiting.* FROM (${WAITING}) waiting WHERE NOT EXISTS (SELECT 1 FROM chat_personal_cards card WHERE card.kind = 'agent_work' AND card.subject_key = waiting.subject)
          ORDER BY waiting.risk DESC NULLS LAST, waiting.work_id LIMIT 100`, [DEFAULT_BUSINESS_CONTEXT, LOOKBACK_HOURS]);
    const views = require('../agentWork/views');
    const { mayUse } = require('../agentWork/settings');
    const { isManager } = require('../agentWork/agents');
    const readers = new Map();
    for (const row of rows) {
        if (!row.risk && !inWorkingHours(now)) continue;
        const work = await views.loadWork(client, row.work_id, DEFAULT_BUSINESS_CONTEXT);
        if (!work) continue;
        const people = [...participants.values()].filter(person => mayUse(person, settings));
        let chosen;
        if (row.approval_id) {
            const { rows: [approval] } = await client.query('SELECT * FROM action_approvals WHERE id = $1', [row.approval_id]);
            chosen = people.filter(person => require('../agentWork/approvals').mayDecide(person, approval));
        } else {
            const decides = await views.whoDecides(client, work, await views.loadUsedActions(client, [work.root_task_id]), readers);
            chosen = decides ? people.filter(person => Number(person.id) === Number(decides.id)) : people.filter(isManager);
        }
        if (chosen.length) await add(row.subject, chosen.map(person => Number(person.id)));
    }
    if (inWorkingHours(now)) await collectStopped(client, { participants, settings, add });
}

/** Work that should begin by itself does not begin any more. Nobody would notice that, so the person it works for is told. */
async function collectStopped(client, { participants, settings, add }) {
    const { rows } = await client.query(
        `SELECT 'schedule:' || rule.id || ':' || rule.version AS subject FROM ai_agent_schedules rule WHERE rule.status = 'paused' AND rule.status_reason IS NOT NULL AND rule.business_context = $1
            AND rule.updated_at > NOW() - make_interval(hours => $2) AND NOT EXISTS (SELECT 1 FROM chat_personal_cards card WHERE card.kind = 'agent_work' AND card.subject_key = 'schedule:' || rule.id || ':' || rule.version)`,
        [DEFAULT_BUSINESS_CONTEXT, LOOKBACK_HOURS]);
    if (!rows.length) return;
    const { mayUse } = require('../agentWork/settings');
    const { stoppedSchedules } = require('../agentWork/schedules');
    const chosen = new Map(rows.map(row => [row.subject, []]));
    for (const person of participants.values()) {
        if (!mayUse(person, settings)) continue;
        for (const rule of await stoppedSchedules(client, person, settings, DEFAULT_BUSINESS_CONTEXT)) chosen.get(`schedule:${rule.id}:${rule.version}`)?.push(Number(person.id));
    }
    for (const [subject, people] of chosen) if (people.length) await add(subject, people);
}

// One opened chat asks about many cards of the same person at once: they share one answer.
const SHARED_MS = 1000;
const shared = new WeakMap();
function waitingFor(db, user) {
    const last = shared.get(user);
    if (last && Date.now() - last.at < SHARED_MS) return last.answer;
    const answer = require('../agentWork/views').attention(db, { user, businessContext: DEFAULT_BUSINESS_CONTEXT });
    shared.set(user, { at: Date.now(), answer });
    return answer;
}

/** What the card says now. When somebody has already decided, it only says that. */
async function view(db, user, card) {
    const [type, id, version] = card.subject_key.split(':');
    const settings = await require('../agentWork/settings').loadSettings(db, DEFAULT_BUSINESS_CONTEXT);
    if (!require('../agentWork/settings').mayUse(user, settings)) return { state: 'closed' };
    const item = (await waitingFor(db, user)).items.find(one => ({
        question: one.type === 'question' && String(one.question.id) === id,
        approval: one.type === 'approval' && String(one.approval.id) === id,
        report: one.type === 'review' && String(one.id) === id && String(one.round) === version,
        failed: one.type === 'failed' && String(one.id) === id && String(one.version) === version,
        schedule: one.type === 'schedule' && String(one.scheduleId) === id && String(one.version) === version
    })[type]);
    if (!item) return { state: 'over', title: TITLES[type] || '' };
    return {
        state: 'open', type, title: TITLES[type], agentName: item.agent.name, risk: item.risk === true,
        task: item.task ? { id: item.task.id, title: item.task.title } : item.title ? { id: null, title: item.title } : null, text: item.question?.text || item.approval?.title || item.summary || '',
        url: type === 'schedule' ? `/agents?schedule=${id}` : `/agents?work=${item.id}`
    };
}

module.exports = { text: 'Агент чекає на вас', collect, inWorkingHours, view };
