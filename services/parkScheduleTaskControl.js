'use strict';

const { normalizeUserId } = require('./taskPolicy');

function buildParkScheduleSupervisorMatch(user, params, alias = 't') {
    const userId = normalizeUserId(user);
    if (!userId || user.role === 'guest' || user.is_active === false || user.isActive === false) return 'FALSE';
    if (!/^[a-z_][a-z0-9_]*$/i.test(alias)) throw new Error('Invalid task SQL alias');
    const actor = '$' + params.push(userId);
    return `EXISTS (
        SELECT 1 FROM park_schedule_task_supervisors(${alias}) supervisor
        WHERE supervisor.user_id = ${actor}
    )`;
}

module.exports = { buildParkScheduleSupervisorMatch };
