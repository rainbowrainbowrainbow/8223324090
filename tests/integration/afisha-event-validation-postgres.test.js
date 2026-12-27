'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createFixture } = require('../helpers/timeline-marketing-fixture');

test('AF-RARE-02: event writes validate the same fields before storing or moving a session', {
    skip: !process.env.TIMELINE_MARKETING_TEST_DATABASE_URL, timeout: 120000
}, async t => {
    const { pool, request, close } = await createFixture();
    t.after(close);
    const path = '/api/afisha';
    const base = { date: '2026-12-02', time: '14:00', title: 'QA Alpha', type: 'event', duration: 60 };
    const create = await request('POST', path, base);
    assert.equal(create.status, 200);
    const id = create.body.item.id;
    const read = async () => (await pool.query(
        'SELECT title, type, time, duration FROM afisha WHERE date=$1 ORDER BY id', [base.date]
    )).rows;

    await t.test('bad POST, PUT and timeline requests return 400 without changing events or history', async () => {
        const before = await read();
        const history = async () => (await pool.query('SELECT count(*) FROM history')).rows[0].count;
        const initialCount = await history();
        const failures = [];
        for (const [method, url] of [['POST', path], ['PUT', path + '/' + id], ['POST', path + '/timeline']]) {
            for (const change of [
                { duration: -15 }, { duration: -5 }, { duration: 0 }, { duration: null }, { duration: 2.5 },
                { duration: '0' }, { duration: true }, { title: '   ' }, { title: '' }, { title: 12 },
                { title: 'a'.repeat(181) }, { type: 'bogus' }, { type: '' }, { type: null },
                { time: '24:00' }, { time: '09:60' }, { time: '23:01' }, { date: '2026-02-30' }
            ]) {
                const { status } = await request(method, url, { ...base, ...change });
                if (status !== 400) failures.push({ method, url, change, status });
            }
        }
        assert.deepEqual(failures, []);
        assert.deepEqual(await read(), before);
        assert.equal(await history(), initialCount);
    });

    await t.test('trim names, keep omitted type and accept a valid interval ending at midnight', async () => {
        const result = await request('POST', path, { ...base, title: '  QA Beta  ', type: 'regular', duration: 20 });
        assert.equal(result.status, 200);
        assert.equal(result.body.item.title, 'QA Beta');
        assert.equal((await request('PUT', path + '/' + result.body.item.id, {
            date: base.date, time: '23:40', title: '  QA Updated  ', duration: 20
        })).status, 200);
        assert.deepEqual((await read()).at(-1), { title: 'QA Updated', type: 'regular', time: '23:40', duration: 20 });
        const defaults = await request('POST', path, { date: base.date, time: '13:00', title: 'QA Defaults' });
        assert.equal(defaults.body.item.type, 'event');
        assert.equal(defaults.body.item.duration, 60);
    });

    await t.test('timeline keeps its own step and rejects moves crossing midnight', async () => {
        assert.equal((await request('POST', path + '/timeline', { ...base, duration: 20 })).status, 400);
        const result = await request('POST', path + '/timeline', { ...base, time: '23:00' });
        assert.equal(result.status, 201);
        const target = path + '/' + result.body.item.id;
        const move = { time: '23:05', date: base.date, expectedDate: base.date, expectedTime: '23:00' };
        assert.equal((await request('PATCH', target + '/schedule', move)).status, 400);
        assert.equal((await request('PATCH', target + '/time', { time: move.time })).status, 400);
        assert.equal((await read()).at(-1).time, '23:00');
    });

    await t.test('greetings keep a 15-minute slot and may only be rescheduled via the timeline', async () => {
        const greeting = { ...base, type: 'greeting', duration: 15 };
        const saved = await request('POST', path, greeting);
        assert.equal(saved.status, 200);
        assert.equal(saved.body.item.duration, 15);
        const target = path + '/' + saved.body.item.id;
        assert.equal((await request('PUT', target, { ...greeting, title: 'QA Greeting' })).status, 200);
        assert.equal((await request('PUT', target, { ...greeting, duration: 30 })).status, 400);
        assert.equal((await request('PUT', target, { ...greeting, time: '15:00' })).status, 400);
        const legacy = await request('POST', path, { ...base, type: 'birthday', duration: 90 });
        assert.equal(legacy.body.item.duration, 15);
    });
});
