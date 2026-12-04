'use strict';

const { createHash } = require('node:crypto');

// Preserve legacy DDL and workflow configuration without copying account or employee seeds.
const reviewed = new Map([
    ['034_guardian', ['79215c71136f911e1ba01140fa875d48b4b993cf2e23adb624af03008aa6e597', '-- Mute tracking table', 'after']],
    ['098_chat_system_events', ['4773d37538f16674588c20fe0d9a2eb780a7640911642499f46f31b175bef871', '-- Auto-publish rules', 'after']],
    ['132_staff_accounts_linking', ['b05f843f8df7780d29ae6fd6fe755a27ef42a40daba6f57c618b6528378fa08f', '-- 6. Deactivate all test staff', 'before']],
    ['133_fix_freelance_duplicates', ['080217d64de67c68a28b23ff0b2acd5385e139664926960021677c8f87ced86f']],
    ['140_create_user_kateryna', ['409b289bc7bc4da717de02467f0ec94bdc3265f8d6948ca8aea2047cbb696714']]
]);

function frontlinePilotMigrationSql(version, sql) {
    const rule = reviewed.get(version);
    if (!rule) return sql;
    const [expectedHash, boundary, keep] = rule;
    const normalized = sql.replace(/\r\n/g, '\n');
    const actual = createHash('sha256').update(normalized).digest('hex');
    if (actual !== expectedHash) throw new Error('Reviewed frontline pilot legacy migration changed: ' + version);
    if (!boundary) return null;
    const index = normalized.indexOf(boundary);
    if (index <= 0) throw new Error('Frontline pilot legacy migration boundary missing: ' + version);
    return keep === 'before' ? normalized.slice(0, index) : normalized.slice(index);
}

module.exports = { frontlinePilotMigrationSql };
