'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Client } = require('pg');
const { assertSafeTestDatabaseUrl } = require('../../scripts/test-db-safety');

const databaseUrl = process.env.TASK_QUERY_TEST_DATABASE_URL
    || process.env.BUSINESS_MEMBERSHIP_TEST_DATABASE_URL
    || process.env.TEST_DATABASE_URL;

// Needs a database with the full CRM schema. Rows live only in session temp tables.
test('menu counters equal the cabinet numbers on PostgreSQL', { skip: !databaseUrl }, async () => {
    const target = assertSafeTestDatabaseUrl(databaseUrl, { ...process.env, DATABASE_URL: '' });
    assert.equal(target.isLocal, true, 'This fixture requires loopback PostgreSQL');
    const { buildTaskCabinetProjection, buildTaskCounters } = require('../../services/taskCabinetProjection');
    const client = new Client({ connectionString: target.url.toString(), ssl: false, connectionTimeoutMillis: 5000 });
    await client.connect();
    try {
        await client.query(`CREATE TEMP TABLE tasks (LIKE public.tasks INCLUDING DEFAULTS);
            CREATE TEMP TABLE task_co_assignees (LIKE public.task_co_assignees INCLUDING DEFAULTS)`);
        const { rows: [{ today }] } = await client.query("SELECT (NOW() AT TIME ZONE 'Europe/Kyiv')::date::text AS today");
        const day = offset => {
            const date = new Date(`${today}T12:00:00Z`);
            date.setUTCDate(date.getUTCDate() + offset);
            return date.toISOString().slice(0, 10);
        };
        const mine = { owner_user_id: 7, status: 'todo', business_context: 'event_genix', visibility: 'team', task_mode: 'work' };
        const rows = [
            { date: day(0) },
            { date: day(-2) },
            { date: null, deadline: `${day(-1)} 10:00` },
            { date: null },
            { date: day(-3), snoozed_until: `${day(2)} 10:00` },
            { date: day(-3), snoozed_until: `${day(-1)} 10:00` },
            { date: day(-3), active_until: day(1) },
            { date: day(-3), status: 'in_progress', visibility: 'private', task_mode: 'private' },
            { date: day(-3), status: 'done', completed_at: `${day(-1)} 10:00` },
            { date: day(-3), status: 'archived' },
            { date: day(-3), status: 'cancelled' },
            { date: day(-3), business_context: 'dar' },
            { date: day(-3), owner_user_id: 8 },
            { date: day(-3), owner_user_id: 8, co: 7 }
        ];
        for (const [index, { co, ...row }] of rows.entries()) {
            const task = { id: index + 1, title: `Counter fixture ${index + 1}`, ...mine, ...row };
            const columns = Object.keys(task);
            const placeholders = columns.map((_, position) => '$' + (position + 1));
            await client.query(
                `INSERT INTO tasks (${columns.join(',')}) VALUES (${placeholders.join(',')})`,
                Object.values(task)
            );
            if (co) await client.query('INSERT INTO task_co_assignees (task_id, user_id, added_by) VALUES ($1, $2, $2)', [task.id, co]);
        }
        for (const role of ['creator', 'instructor']) {
            const user = { id: 7, username: 'counter-fixture-7', role, business_contexts: ['event_genix'] };
            const businessScope = { businessContext: 'event_genix' };
            const counters = await buildTaskCounters({ pool: client, user, businessScope });
            const { stats } = await buildTaskCabinetProjection({ pool: client, user, businessScope, ensurePreferences: false });
            assert.deepEqual(counters, { open: stats.openTaskCount, overdue: stats.overdueCount }, role);
            assert.deepEqual(counters, { open: 9, overdue: 5 }, role);
        }
    } finally {
        await client.end();
    }
});
