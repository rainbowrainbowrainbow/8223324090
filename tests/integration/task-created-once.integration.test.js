'use strict';

// One new task rings once: the socket event and the phone push leave from the same call,
// so the number of events a person gets is the number of pushes.
const test = require('node:test');
const assert = require('node:assert/strict');
const { WebSocket } = require('ws');

const enabled = process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER === 'true'
    && process.env.REQUIRE_ISOLATED_TEST_TARGET === 'true';
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

test('a task created on the task page notifies each person once', { skip: !enabled }, async t => {
    const { createParkWorkFixture } = require('../helpers/park-work-app-fixture');
    const f = await createParkWorkFixture(['waiter', 'instructor']);
    t.after(() => f.db.end());
    const [owner, helper] = f.actors;

    async function listen(person) {
        const events = [];
        const socket = new WebSocket(f.origin.replace(/^http/, 'ws') + '/ws');
        t.after(() => socket.terminate());
        socket.on('message', raw => events.push(JSON.parse(raw)));
        await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
        socket.send(JSON.stringify({ type: 'auth', token: person.token }));
        for (let i = 0; i < 100 && !events.some(event => event.type === 'auth:success'); i++) await pause(50);
        assert.ok(events.some(event => event.type === 'auth:success'), 'socket is signed in');
        return id => events.filter(event => event.type === 'task:assigned' && Number(event.payload.task.id) === Number(id)).length;
    }
    const heard = { owner: await listen(owner), helper: await listen(helper) };

    const cases = [
        { name: 'owner with a legacy assignee name', body: { assigned_to: owner.username }, helper: 0 },
        { name: 'owner only', body: {}, helper: 0 },
        { name: 'owner and a co-assignee', body: { assigned_to: owner.username, co_assignee_user_ids: [helper.id] }, helper: 1 }
    ];
    for (const [index, item] of cases.entries()) {
        const created = await f.api(f.root, 'POST', '/api/tasks', {
            title: `Synthetic single notice ${index} ${f.suffix}`, owner_user_id: owner.id, date: '2027-03-10', ...item.body
        });
        assert.equal(created.status, 200, JSON.stringify(created.data));
        await pause(700);
        assert.equal(heard.owner(created.data.task.id), 1, `${item.name}: owner`);
        assert.equal(heard.helper(created.data.task.id), item.helper, `${item.name}: co-assignee`);
    }
});
