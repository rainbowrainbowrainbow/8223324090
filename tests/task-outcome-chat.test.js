'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { outcomeText, publishTaskOutcome } = require('../services/taskOutcomeChat');
const ui = require('../js/chat-task-outcomes');

const task = extra => ({ id: 7, version: 3, title: 'Fixture', owner_user_id: 11, visibility: 'team', business_context: 'event_genix', ...extra });
function fixture(channelIds, sendBotMessage) {
    const sent = [];
    const broadcasts = [];
    const queries = [];
    return {
        sent, broadcasts, queries,
        deps: {
            db: { async query(sql, params) {
                queries.push(params);
                return { rows: sql.includes('chat_channels') ? channelIds.map(id => ({ id })) : [{ id: 11, name: 'Worker' }, { id: 12, name: 'Manager' }] };
            } },
            sendBotMessage: sendBotMessage || (async (channelId, text, options) => { sent.push({ channelId, text, options }); return { id: 1 }; }),
            broadcast: async channelId => { broadcasts.push(channelId); }
        }
    };
}

test('without a switched-on chat nothing is sent', async () => {
    const run = fixture([]);
    assert.deepEqual(await publishTaskOutcome({ event: 'missed', task: task() }, run.deps), []);
    assert.equal(run.sent.length, 0);
});

test('a decision goes to the switched-on chats once, with a link to the task', async () => {
    const run = fixture([5, 6]);
    await publishTaskOutcome({ event: 'rejected', task: task({ excuse_reason: 'no light' }), reason: 'not enough', actorId: 12 }, run.deps);
    assert.deepEqual(run.sent.map(item => item.channelId), [5, 6]);
    assert.equal(run.sent[0].text, 'Причину не прийнято: «Fixture»\nВиконавець: Worker\nПричина: no light\nКоментар: not enough\nРішення: Manager');
    assert.equal(run.sent[0].options.clientMessageId, 'task-outcome:7:3');
    assert.match(run.sent[0].options.metadata.taskReminder.url, /^\/profile\?.*pushTask=7/);
    assert.deepEqual(run.broadcasts, [5, 6]);

    const repeated = fixture([5], async () => ({ id: 1, duplicate: true }));
    assert.deepEqual(await publishTaskOutcome({ event: 'missed', task: task() }, repeated.deps), []);
    assert.deepEqual(repeated.broadcasts, []);
});

test('private tasks stay private and a chat failure never reaches the decision', async () => {
    const run = fixture([5]);
    await publishTaskOutcome({ event: 'missed', task: task({ visibility: 'private' }) }, run.deps);
    assert.equal(run.queries.length, 0);

    const reached = [];
    const broken = fixture([5, 6], async id => { if (id === 5) throw new Error('down'); reached.push(id); return { id: 1 }; });
    assert.deepEqual(await publishTaskOutcome({ event: 'missed', task: task() }, broken.deps), [6]);
    assert.deepEqual(reached, [6]);
});

test('the reason of the assignee is named once in a request', () => {
    const text = outcomeText({ event: 'requested', task: task({ excuse_reason: 'no light' }), reason: 'no light', ownerName: 'Worker', actorName: 'Worker' });
    assert.equal(text, 'Є причина, чекає рішення: «Fixture»\nВиконавець: Worker\nПричина: no light');
});

test('the switch is shown only to whoever manages the chat and goes back after a failed save', async () => {
    assert.equal(ui.rowHtml({ id: 5, canManage: false }), '');
    assert.equal(ui.rowHtml({ id: 5, canManage: true, isDm: true }), '');
    assert.doesNotMatch(ui.rowHtml({ id: 5, canManage: true }), / checked/);
    assert.match(ui.rowHtml({ id: 5, canManage: true, taskOutcomesEnabled: true }), / checked/);

    let change;
    const input = { checked: true, disabled: false, addEventListener: (_type, handler) => { change = handler; } };
    const channel = { id: 5, taskOutcomesEnabled: false };
    const calls = [];
    let fails = true;
    ui.bind({ querySelector: () => input }, channel, {
        api: async (...args) => { calls.push(args); if (fails) throw new Error('offline'); },
        notify: () => {}
    });
    await change();
    assert.deepEqual([input.checked, input.disabled, channel.taskOutcomesEnabled], [false, false, false]);
    fails = false;
    input.checked = true;
    await change();
    assert.deepEqual(calls.at(-1), ['PATCH', '/channels/5', { taskOutcomesEnabled: true }]);
    assert.equal(channel.taskOutcomesEnabled, true);
});

test('the chat page loads the switch before the page script', () => {
    const html = fs.readFileSync(path.join(__dirname, '../chat.html'), 'utf8');
    assert.ok(html.indexOf('js/chat-task-outcomes.js') > 0);
    assert.ok(html.indexOf('js/chat-task-outcomes.js') < html.indexOf('js/chat-page.js'));
});
