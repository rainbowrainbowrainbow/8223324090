'use strict';

// A breakage exactly as a person records one: a checklist, then «Поломка» in one of its points, both through the API
// with the fields js/profile-page.js sends. Only the time it was recorded is moved, for tests that live on another day.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { kyivClock } = require('../../services/dashboardPeople');

async function recordBreakage({ db, origin, root }, { title, owner, recordedAt = null }) {
    const post = async body => {
        const response = await fetch(origin + '/api/tasks', { method: 'POST', body: JSON.stringify(body), headers: {
            'content-type': 'application/json', authorization: 'Bearer ' + root.token, 'x-business-context': 'event_genix', 'idempotency-key': crypto.randomUUID()
        } });
        const data = await response.json();
        assert.ok(response.ok, JSON.stringify(data));
        return data.task?.id || data.id;
    };
    const common = { date: kyivClock().today, task_mode: 'work', visibility: 'team', category: 'admin', ownerUserId: owner.id };
    // The checklist itself is not what these tests count, so it is closed at once.
    const taskId = await post({ ...common, title: 'Synthetic checklist ' + title, checklistItems: ['Synthetic point', 'Synthetic other'], inspectionPilot: true });
    const { rows: [item] } = await db.query('SELECT id FROM task_subtasks WHERE task_id = $1 ORDER BY id LIMIT 1', [taskId]);
    const id = await post({
        ...common, title, task_kind: 'action', source_module: 'task_checklist_repair',
        inspectionIssue: { taskId, itemId: Number(item.id), note: 'Synthetic note', stepsTaken: 'Synthetic steps', nextSteps: 'Synthetic next' }
    });
    await db.query("UPDATE tasks SET status = 'cancelled' WHERE id = $1", [taskId]);
    if (recordedAt) await db.query("UPDATE tasks SET created_at = $2::timestamptz AT TIME ZONE 'UTC' WHERE id = $1", [id, recordedAt.toISOString()]);
    const { rows: [saved] } = await db.query('SELECT source_type, source_module FROM tasks WHERE id = $1', [id]);
    assert.deepEqual(saved, { source_type: 'checklist_repair', source_module: 'task_checklist_repair' });
    return id;
}

module.exports = { recordBreakage };
