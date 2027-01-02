'use strict';

/**
 * Two journals. ai_agent_audit is the protected one: every request, refusal and decision, numbers and codes only,
 * never a text, a name or a sum. ai_agent_events is the course of one piece of work that people see.
 */
const { DENIAL_LABELS, JOURNAL_LABELS, REASON_LABELS, ROLES, SCHEDULE_REASONS } = require('./constants');

const COLUMNS = Object.freeze({
    businessContext: 'business_context', kind: 'kind', decision: 'decision', code: 'code', agentId: 'agent_id', ownerUserId: 'owner_user_id',
    initiatorUserId: 'initiator_user_id', actorUserId: 'actor_user_id', delegationId: 'delegation_id', runId: 'run_id', taskId: 'task_id',
    actionKey: 'action_key', resourceType: 'resource_type', resourceId: 'resource_id', approvalId: 'approval_id', payloadHash: 'payload_hash'
});
// Nobody can erase a line of this journal, so it takes only what the CRM itself has named. Anything else is written as «unknown».
const matches = pattern => value => (pattern.test(value) ? value : 'unknown');
const LISTS = new Set(['search', 'open', ...Object.keys(ROLES)]);
const NUMBER = /^(\d{1,19}|[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12})$/;
const CHECKS = {
    kind: matches(/^[a-z_]{1,24}$/), code: matches(/^[a-z][a-z0-9_]{0,47}$/), actionKey: matches(/^[a-z][a-z_]*(\.[a-z][a-z_]*)?$/), resourceType: matches(/^[a-z][a-z_]{0,39}$/),
    resourceId: value => (NUMBER.test(value) || LISTS.has(value) ? value : 'unknown'), payloadHash: matches(/^[0-9a-f]{64}$/)
};

async function audit(db, entry) {
    const names = Object.keys(COLUMNS).filter(name => entry[name] !== undefined && entry[name] !== null);
    const values = names.map(name => (CHECKS[name] ? CHECKS[name](String(entry[name])) : entry[name]));
    await db.query(`INSERT INTO ai_agent_audit (${names.map(name => COLUMNS[name]).join(', ')}) VALUES (${names.map((_, index) => `$${index + 1}`).join(', ')})`, values);
}

/** One line of the protected journal in words: what it is about and, when the CRM has refused or stopped something, why. `title`: the name of the action. */
function journalWords({ kind, code, decision }, title) {
    if (kind === 'action') return { label: title || 'Невідома дія', reason: decision === 'deny' ? DENIAL_LABELS[code] || REASON_LABELS[code] || code : null };
    const label = JOURNAL_LABELS[kind]?.[code];
    if (label) return { label, reason: null };
    if (kind === 'schedule') return { label: 'Розклад спинився', reason: SCHEDULE_REASONS[code] || code };
    return kind === 'run' ? { label: 'Агент не закінчив роботу', reason: REASON_LABELS[code] || code } : { label: code, reason: null };
}

const EVENT_LABELS = Object.freeze({
    'work.assigned': 'Доручено', 'work.claimed': 'Агент почав', 'work.needs_input': 'Агент поставив запитання', 'work.answered': 'Є відповідь',
    'approval.requested': 'Потрібне погодження', 'approval.decided': 'Погодження вирішено', 'work.waiting_agents': 'Передав частину іншому агентові',
    'report.submitted': 'Готово до перевірки', 'review.accepted': 'Прийнято', 'review.returned': 'Повернуто на доопрацювання',
    'work.stopped': 'Спинено', 'work.paused': 'Пауза', 'work.resumed': 'Продовжено', 'work.retried': 'Запущено ще раз', 'work.failed': 'Потрібна допомога',
    'grant.revoked': 'Агента від’єднано'
});

/** The caller holds the lock of the delegation, so the sequence has no gaps and no twins. */
async function recordEvent(client, delegation, name, actorUserId = null) {
    if (!EVENT_LABELS[name]) throw new Error(`Unknown agent work event: ${name}`);
    await client.query(
        `INSERT INTO ai_agent_events (business_context, name, correlation_id, task_id, delegation_id, agent_id, actor_user_id, sequence)
         SELECT $1, $2, $3, $4, $5, $6, $7, COALESCE(MAX(sequence), 0) + 1 FROM ai_agent_events WHERE delegation_id = $5`,
        [delegation.business_context, name, delegation.correlation_id, delegation.task_id, delegation.id, delegation.agent_id, actorUserId]);
}

module.exports = { EVENT_LABELS, audit, journalWords, recordEvent };
