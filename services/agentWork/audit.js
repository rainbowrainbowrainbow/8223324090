'use strict';

/**
 * Two journals. ai_agent_audit is the protected one: every request, refusal and decision, numbers and codes only,
 * never a text, a name or a sum. ai_agent_events is the course of one piece of work that people see.
 */
const COLUMNS = Object.freeze({
    businessContext: 'business_context', kind: 'kind', decision: 'decision', code: 'code', agentId: 'agent_id', ownerUserId: 'owner_user_id',
    initiatorUserId: 'initiator_user_id', actorUserId: 'actor_user_id', delegationId: 'delegation_id', runId: 'run_id', taskId: 'task_id',
    actionKey: 'action_key', resourceType: 'resource_type', resourceId: 'resource_id', approvalId: 'approval_id', payloadHash: 'payload_hash'
});
const LENGTHS = { kind: 24, code: 48, actionKey: 64, resourceType: 40, resourceId: 80 };

async function audit(db, entry) {
    const names = Object.keys(COLUMNS).filter(name => entry[name] !== undefined && entry[name] !== null);
    const values = names.map(name => (LENGTHS[name] ? String(entry[name]).slice(0, LENGTHS[name]) : entry[name]));
    await db.query(`INSERT INTO ai_agent_audit (${names.map(name => COLUMNS[name]).join(', ')}) VALUES (${names.map((_, index) => `$${index + 1}`).join(', ')})`, values);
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

module.exports = { EVENT_LABELS, audit, recordEvent };
