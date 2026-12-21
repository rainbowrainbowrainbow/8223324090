'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const db = require.resolve('../db');
let active;
require.cache[db] = { id: db, filename: db, loaded: true, exports: { pool: { connect: async () => active } } };
const { recalculateMonthlyLeaderboard } = require('../services/gamification');

function fixture(fail = false) {
    const calls = [];
    active = {
        async query(sql, params) {
            calls.push({ sql, params });
            if (sql.includes('INSERT INTO') && fail && params.includes('tasks')) throw new Error('fixture failure');
            if (sql.includes('ORDER BY total')) {
                return { rows: [{ username: 'b', total: '36' }, { username: 'a', total: '36' }] };
            }
            if (sql.trimStart().startsWith('SELECT')) {
                assert.deepEqual(params, ['2026-12-01', '2027-01-01']);
                return { rows: [{ username: 'a', score: '5' }, { username: 'x', score: '0' },
                    { username: 'b', score: '5' }] };
            }
        },
        release() { calls.push({ sql: 'release' }); }
    };
    return calls;
}

test('monthly leaderboard batches each category, retaining tie order and ranks across reruns', async () => {
    for (let run = 0; run < 2; run++) {
        const calls = fixture();
        assert.equal(await recalculateMonthlyLeaderboard(2026, 12), 2);
        const inserts = calls.filter(c => c.sql.includes('INSERT INTO'));
        assert.equal(inserts.length, 5);
        for (const [i, category] of ['bookings', 'tasks', 'xp', 'coins', 'overall'].entries()) {
            assert.match(inserts[i].sql, /WITH ORDINALITY/);
            assert.deepEqual(inserts[i].params, [2026, 12, category,
                i === 4 ? ['b', 'a'] : ['a', 'b'], i === 4 ? [36, 36] : [5, 5]]);
        }
        assert.deepEqual(calls.slice(-2).map(c => c.sql), ['COMMIT', 'release']);
    }
});

test('monthly leaderboard rolls back the whole period on a failed batch', async () => {
    const calls = fixture(true);
    await assert.rejects(recalculateMonthlyLeaderboard(2026, 12), /fixture failure/);
    assert.deepEqual(calls.slice(-2).map(c => c.sql), ['ROLLBACK', 'release']);
    assert.ok(!calls.some(c => c.sql === 'COMMIT'));
});
