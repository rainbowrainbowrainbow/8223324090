'use strict';

/**
 * What the journal says about the safety of agents: signals of a day and the review of a week, for people who may read the journal.
 * The journal has no words of people, so nothing here has them. Nothing is stored: every answer is counted from the journal again.
 */
const { registry } = require('./actions');
const { refuse } = require('./errors');
const { can, loadPerson, missingRight } = require('./people');
const { MANAGE_RIGHT } = require('./settings');
const { addDays, todayKyivDate } = require('../taskScheduling');

const REVIEW_DAYS = 7;
const QUIET_DAYS = 30;
const WAITING_DAYS = 3;

/**
 * Refused calls of one agent in one Kyiv day. `from`: one refusal is ordinary, because an agent has its own rights and so have its two people;
 * a record of another company and words of a closed chat are never ordinary. `urgent`: told at any hour.
 */
const SIGNALS = Object.freeze({
    foreign_record: { from: 1, urgent: true, codes: ['foreign_record'], text: 'Агент звернувся до даних іншої компанії. CRM їх не дала.' },
    private_words: { from: 1, urgent: true, codes: ['private_words'], text: 'Агент хотів записати слова із закритого чату там, де їх прочитають інші. CRM цього не дозволила.' },
    after_stop: { from: 5, urgent: false, text: 'Агент намагається діяти після зупинки. CRM нічого з цього не прийняла.',
        codes: ['stale_run', 'work_stopped', 'agent_paused', 'agent_revoked', 'grant_changed', 'task_closed', 'agents_off', 'agents_halted', 'not_in_pilot', 'owner_inactive', 'owner_no_section', 'initiator_inactive', 'initiator_no_section'] },
    tries: { from: 5, urgent: false, text: 'Агент раз у раз пробує те, чого йому не можна. CRM щоразу відмовляє.',
        codes: ['unknown_action', 'person_only', 'not_granted', 'owner_no_right', 'initiator_no_right', 'owner_no_access', 'initiator_no_access', 'record_not_found', 'foreign_business', 'approval_rejected'] }
});
const KIND_OF = `CASE ${Object.entries(SIGNALS).map(([kind, { codes }]) => `WHEN journal.code IN (${codes.map(code => `'${code}'`).join(', ')}) THEN '${kind}'`).join(' ')} END`;
/** Rows of one business ($1) between two Kyiv days ($2, $3), both included. */
const between = (table, column) => `${table}.business_context = $1 AND ${table}.${column} >= $2::date::timestamp AT TIME ZONE 'Europe/Kyiv'
    AND ${table}.${column} < ($3::date + 1)::timestamp AT TIME ZONE 'Europe/Kyiv'`;

/** The newest first; one line for an agent, a kind and a day. */
async function signals(db, { businessContext, from, until = from }) {
    const { rows } = await db.query(
        `SELECT agent_id, agent_name, kind, day, COUNT(*)::int AS times, MAX(at) AS last_at FROM (
            SELECT journal.agent_id, agent.name AS agent_name, journal.at, to_char(journal.at AT TIME ZONE 'Europe/Kyiv', 'YYYY-MM-DD') AS day, ${KIND_OF} AS kind
              FROM ai_agent_audit journal JOIN ai_agents agent ON agent.id = journal.agent_id
             WHERE ${between('journal', 'at')} AND journal.kind = 'action' AND journal.decision = 'deny') refused
          WHERE kind IS NOT NULL GROUP BY agent_id, agent_name, kind, day ORDER BY MAX(at) DESC`, [businessContext, from, until]);
    return rows.filter(row => row.times >= SIGNALS[row.kind].from).map(row => ({
        agentId: row.agent_id, agentName: row.agent_name, kind: row.kind, day: row.day, times: row.times, lastAt: row.last_at, text: SIGNALS[row.kind].text, urgent: SIGNALS[row.kind].urgent
    }));
}

/** How many times today the CRM has stopped something dangerous: the line on top of the page. */
const urgentToday = async (db, businessContext) => (await signals(db, { businessContext, from: todayKyivDate() }))
    .reduce((sum, signal) => sum + (signal.urgent ? signal.times : 0), 0);

/** What agents did in these days. A part that one agent gave to another belongs to the same work of a person, so it is not counted apart. */
async function numbers(db, { businessContext, from, until }) {
    const { rows: [row] } = await db.query(
        `SELECT works.*, calls.* FROM
            (SELECT COUNT(*) FILTER (WHERE ${between('work', 'created_at')})::int AS given,
                    COUNT(*) FILTER (WHERE work.state = 'accepted' AND ${between('work', 'closed_at')})::int AS accepted,
                    COUNT(*) FILTER (WHERE work.state = 'stopped' AND ${between('work', 'closed_at')})::int AS stopped
               FROM ai_agent_delegations work WHERE work.business_context = $1 AND work.parent_id IS NULL) works,
            (SELECT COUNT(*) FILTER (WHERE journal.kind = 'action' AND journal.code = 'done')::int AS actions,
                    COUNT(*) FILTER (WHERE journal.kind = 'action' AND journal.decision = 'deny')::int AS refused,
                    COUNT(*) FILTER (WHERE journal.kind = 'run' AND journal.code <> 'late_result')::int AS failures
               FROM ai_agent_audit journal WHERE ${between('journal', 'at')}) calls`, [businessContext, from, until]);
    return row;
}

const titles = keys => keys.map(key => `«${registry.get(key)?.title || key}»`).join(', ');

/** What is worth a look: rights nobody needs any more, rights the owner has lost, agents and works everybody forgot. */
async function advice(db, businessContext) {
    const params = [businessContext, QUIET_DAYS];
    const { rows: agents } = await db.query(
        `SELECT agent.id, agent.name, agent.owner_user_id, agent.created_at > NOW() - make_interval(days => $2)
                OR EXISTS (SELECT 1 FROM ai_agent_runs run WHERE run.agent_id = agent.id AND run.created_at > NOW() - make_interval(days => $2)) AS needed,
                COALESCE((SELECT json_agg(json_build_object('key', given.action_key, 'old', given.granted_at < NOW() - make_interval(days => $2)) ORDER BY given.action_key)
                   FROM ai_agent_grants given WHERE given.agent_id = agent.id), '[]') AS grants
           FROM ai_agents agent WHERE agent.business_context = $1 AND agent.status = 'active' ORDER BY agent.name, agent.id`, params);
    const { rows: used } = await db.query(
        `SELECT DISTINCT agent_id, action_key FROM ai_agent_audit
          WHERE business_context = $1 AND at > NOW() - make_interval(days => $2) AND kind = 'action' AND decision = 'allow'`, params);
    const isUsed = new Set(used.map(row => `${row.agent_id}:${row.action_key}`));
    const lines = [];
    for (const agent of agents) {
        const owner = await loadPerson(db, agent.owner_user_id, businessContext);
        if (!owner) { lines.push(`${agent.name}: власник уже не працює в компанії. Передайте агента іншій людині або від’єднайте.`); continue; }
        const lost = agent.grants.map(grant => grant.key).filter(key => registry.get(key) && missingRight(owner, registry.get(key).requires));
        if (lost.length) lines.push(`${agent.name}: власник уже не має прав на ${titles(lost)}. Агент цього не робить, дозвіл можна забрати.`);
        const unused = agent.grants.filter(grant => grant.old && !lost.includes(grant.key) && !isUsed.has(`${agent.id}:${grant.key}`)).map(grant => grant.key);
        if (!agent.needed) lines.push(`${agent.name}: ${QUIET_DAYS} днів без роботи. Якщо не потрібен, поставте на паузу.`);
        else if (unused.length) lines.push(`${agent.name}: ${QUIET_DAYS} днів не користується дозволами ${titles(unused)}. Зайві краще забрати.`);
    }
    const { rows: [late] } = await db.query(
        `SELECT COUNT(*)::int AS works FROM ai_agent_delegations WHERE business_context = $1 AND parent_id IS NULL
            AND state IN ('needs_input', 'needs_approval', 'ready_for_review', 'failed') AND updated_at < NOW() - make_interval(days => $2)`, [businessContext, WAITING_DAYS]);
    if (late.works) lines.push(`Робіт, які чекають на людину довше ${WAITING_DAYS} днів: ${late.works}.`);
    return lines;
}

/** The last seven days, today included. */
async function review(db, { user, businessContext }) {
    if (!can(await loadPerson(db, user?.id, businessContext), MANAGE_RIGHT)) throw refuse('forbidden', 403, 'Огляд безпеки бачать лише власник CRM і директор.');
    const until = todayKyivDate(), from = addDays(until, 1 - REVIEW_DAYS);
    const days = { businessContext, from, until };
    return { from, until, numbers: await numbers(db, days), signals: await signals(db, days), advice: await advice(db, businessContext) };
}

module.exports = { SIGNALS, numbers, review, signals, urgentToday };
