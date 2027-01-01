'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
    runTaskKpiReminders,
    buildReminderText,
    buildGeneralChatText,
    reminderUrl,
    normalizeChannelMode,
    defaultDeliverers,
    LEAD_MINUTES
} = require('../services/taskKpiReminder');

const MIN = 60 * 1000;
const NOW = new Date('2026-12-17T07:00:00Z'); // 09:00 Kyiv

function makeDb({ tasks, users, setting = null }) {
    const reminders = new Map();
    const tick = () => new Promise((resolve) => setImmediate(resolve));
    const keyOf = (taskId, dueAt, userId, kind, channel) => [taskId, new Date(dueAt).toISOString(), userId, kind, channel].join('|');
    const db = {
        reminders,
        tasks,
        async query(sql, params = []) {
            await tick();
            if (/FROM settings/.test(sql)) return { rows: setting ? [{ value: setting }] : [] };
            if (/FROM tasks t\s+JOIN users ou/.test(sql)) {
                const now = new Date(params[0]).getTime();
                const lead = Number(params[1]) * MIN;
                const rows = tasks
                    .filter((t) => !['done', 'archived', 'cancelled'].includes(t.status || 'todo'))
                    .filter((t) => t.deadline && (t.task_kind === 'checklist' || t.checklist_template_key))
                    .filter((t) => t.deadline.getTime() > now && t.deadline.getTime() <= now + lead)
                    .filter((t) => t.created_at.getTime() <= t.deadline.getTime() - lead)
                    .map((t) => {
                        const owner = users[t.owner_user_id];
                        const manager = t.created_by_user_id !== t.owner_user_id ? users[t.created_by_user_id] : null;
                        return {
                            ...t,
                            owner_username: owner.username, owner_name: owner.name,
                            owner_telegram_chat_id: owner.telegram_chat_id || null,
                            manager_user_id: manager ? t.created_by_user_id : null,
                            manager_username: manager?.username || null, manager_name: manager?.name || null,
                            manager_telegram_chat_id: manager?.telegram_chat_id || null
                        };
                    });
                return { rows };
            }
            if (/INSERT INTO task_kpi_reminders/.test(sql)) {
                const key = keyOf(params[0], params[1], params[2], params[3], params[4]);
                if (reminders.has(key)) return { rows: [] };
                reminders.set(key, { status: 'claimed' });
                return { rows: [{ task_id: params[0] }] };
            }
            if (/UPDATE task_kpi_reminders/.test(sql)) {
                const key = keyOf(params[0], params[1], params[2], params[3], params[4]);
                reminders.get(key).status = params[5];
                return { rows: [] };
            }
            if (/SELECT 1 FROM tasks t WHERE t\.id/.test(sql)) {
                const task = tasks.find((t) => t.id === params[0]);
                const open = task && !['done', 'archived', 'cancelled'].includes(task.status || 'todo');
                const same = task && task.deadline.getTime() === new Date(params[1]).getTime();
                return { rows: open && same ? [{ '?column?': 1 }] : [] };
            }
            throw new Error(`unexpected SQL: ${sql.slice(0, 80)}`);
        }
    };
    return db;
}

function fixture(overrides = {}) {
    const users = {
        1: { username: 'test.animator', name: 'Аніматор', telegram_chat_id: 111 },
        2: { username: 'test.manager', name: 'Менеджер', telegram_chat_id: 222 },
        3: { username: 'real.person', name: 'Реальна людина', telegram_chat_id: 333 }
    };
    const task = {
        id: 10, title: 'Ранковий чек-лист', status: 'todo', task_kind: 'checklist', category: 'bar',
        subcategory: 'Бар', business_context: 'event_genix',
        owner_user_id: 1, created_by_user_id: 2,
        deadline: new Date(NOW.getTime() + 45 * MIN),
        created_at: new Date(NOW.getTime() - 600 * MIN),
        ...overrides
    };
    return { users, tasks: [task], task };
}

function recorder() {
    const sent = [];
    return {
        sent,
        deliverers: {
            async crm(args) { sent.push({ channel: 'crm', ...args }); return sent.length; },
            async telegram(args) { sent.push({ channel: 'telegram', ...args }); return null; },
            async general(args) { sent.push({ channel: 'general', ...args }); return 900 + sent.length; }
        }
    };
}

test('sends one reminder to the owner and one manager copy inside the last hour', async () => {
    const { users, tasks } = fixture();
    const db = makeDb({ tasks, users });
    const rec = recorder();
    const stats = await runTaskKpiReminders(db, { now: NOW, deliverers: rec.deliverers });
    assert.equal(stats.sent, 2);
    const owner = rec.sent.find((s) => s.userId === 1);
    const manager = rec.sent.find((s) => s.userId === 2);
    assert.match(owner.text, /^Бар · Ранковий чек-лист · до 09:45$/);
    assert.match(manager.text, /^Аніматор: Бар · Ранковий чек-лист · до 09:45$/);
    assert.equal(owner.metadata.taskReminder.taskId, 10);
    assert.equal(owner.metadata.taskReminder.url, '/profile?tab=myday&pushTask=10&businessContext=event_genix');
});

test('a second tick and a parallel tick do not send again', async () => {
    const { users, tasks } = fixture();
    const db = makeDb({ tasks, users });
    const rec = recorder();
    await Promise.all([
        runTaskKpiReminders(db, { now: NOW, deliverers: rec.deliverers }),
        runTaskKpiReminders(db, { now: NOW, deliverers: rec.deliverers }),
        runTaskKpiReminders(db, { now: NOW, deliverers: rec.deliverers })
    ]);
    await runTaskKpiReminders(db, { now: new Date(NOW.getTime() + MIN), deliverers: rec.deliverers });
    assert.equal(rec.sent.length, 2, 'one for the owner and one manager copy, never more');
});

test('outside the one-hour window nothing is sent', async () => {
    const { users, tasks } = fixture({ deadline: new Date(NOW.getTime() + 61 * MIN), created_at: new Date(NOW.getTime() - 900 * MIN) });
    const db = makeDb({ tasks, users });
    const rec = recorder();
    assert.equal((await runTaskKpiReminders(db, { now: NOW, deliverers: rec.deliverers })).sent, 0);
    const later = await runTaskKpiReminders(db, { now: new Date(NOW.getTime() + 2 * MIN), deliverers: rec.deliverers });
    assert.equal(later.sent, 2);
});

test('a moved deadline cancels the old trigger and makes a new one', async () => {
    const { users, tasks, task } = fixture({ deadline: new Date(NOW.getTime() + 120 * MIN) });
    const db = makeDb({ tasks, users });
    const rec = recorder();
    // Old deadline is 2 hours away: nothing yet. Move it into the window: the new trigger fires once.
    assert.equal((await runTaskKpiReminders(db, { now: NOW, deliverers: rec.deliverers })).sent, 0);
    task.deadline = new Date(NOW.getTime() + 30 * MIN);
    assert.equal((await runTaskKpiReminders(db, { now: NOW, deliverers: rec.deliverers })).sent, 2);
    // Move it again after it was reminded: a new deadline is a new trigger, the old one is not repeated.
    task.deadline = new Date(NOW.getTime() + 50 * MIN);
    assert.equal((await runTaskKpiReminders(db, { now: NOW, deliverers: rec.deliverers })).sent, 2);
    // Moved far away again: no trigger at all.
    task.deadline = new Date(NOW.getTime() + 5 * 60 * MIN);
    assert.equal((await runTaskKpiReminders(db, { now: new Date(NOW.getTime() + MIN), deliverers: rec.deliverers })).sent, 0);
});

test('a task closed or moved between the claim and the send is skipped', async () => {
    const { users, tasks, task } = fixture();
    const db = makeDb({ tasks, users });
    const rec = recorder();
    const closing = {
        async crm() { throw new Error('must not be called'); },
        async telegram() { throw new Error('must not be called'); }
    };
    const realQuery = db.query.bind(db);
    db.query = async (sql, params) => {
        const result = await realQuery(sql, params);
        if (/INSERT INTO task_kpi_reminders/.test(sql) && result.rows.length) task.status = 'done';
        return result;
    };
    const stats = await runTaskKpiReminders(db, { now: NOW, deliverers: closing });
    assert.equal(stats.sent, 0);
    assert.equal(stats.skipped, 2);
    assert.equal(rec.sent.length, 0);
    assert.ok([...db.reminders.values()].every((r) => r.status === 'skipped'));
});

test('a finished task gets no reminder', async () => {
    const { users, tasks } = fixture({ status: 'done' });
    const rec = recorder();
    assert.equal((await runTaskKpiReminders(makeDb({ tasks, users }), { now: NOW, deliverers: rec.deliverers })).sent, 0);
});

test('a task created inside the last hour is not reminded', async () => {
    const { users, tasks } = fixture({ created_at: new Date(NOW.getTime() - 5 * MIN) });
    const rec = recorder();
    assert.equal((await runTaskKpiReminders(makeDb({ tasks, users }), { now: NOW, deliverers: rec.deliverers })).sent, 0);
});

test('the owner who set the task gets one reminder, no manager copy', async () => {
    const { users, tasks } = fixture({ created_by_user_id: 1 });
    const rec = recorder();
    const stats = await runTaskKpiReminders(makeDb({ tasks, users }), { now: NOW, deliverers: rec.deliverers });
    assert.equal(stats.sent, 1);
    assert.equal(rec.sent[0].userId, 1);
});

test('every person the task concerns gets the reminder, no pilot list', async () => {
    const { users, tasks } = fixture({ owner_user_id: 3, created_by_user_id: 3 });
    const rec = recorder();
    const stats = await runTaskKpiReminders(makeDb({ tasks, users }), { now: NOW, channelMode: 'both', deliverers: rec.deliverers });
    assert.equal(stats.sent, 2);
    assert.deepEqual(rec.sent.map((s) => s.channel).sort(), ['crm', 'telegram']);
});

test('the business setting picks CRM, Telegram or both', async () => {
    for (const [mode, expected] of [['crm', ['crm', 'crm']], ['telegram', ['telegram', 'telegram']], ['both', ['crm', 'crm', 'telegram', 'telegram']]]) {
        const { users, tasks } = fixture();
        const rec = recorder();
        await runTaskKpiReminders(makeDb({ tasks, users }), { now: NOW, channelMode: mode, deliverers: rec.deliverers });
        assert.deepEqual(rec.sent.map((s) => s.channel).sort(), expected, mode);
    }
    // Read from the settings table when not passed in; unknown values fall back to CRM.
    const { users, tasks } = fixture();
    const rec = recorder();
    await runTaskKpiReminders(makeDb({ tasks, users, setting: 'telegram' }), { now: NOW, deliverers: rec.deliverers });
    assert.deepEqual([...new Set(rec.sent.map((s) => s.channel))], ['telegram']);
    assert.equal(normalizeChannelMode('nonsense'), 'crm');
});

test('a failed delivery is not retried and does not stop the other recipient', async () => {
    const { users, tasks } = fixture();
    const db = makeDb({ tasks, users });
    const sent = [];
    const deliverers = {
        async crm({ userId }) {
            if (userId === 1) throw new Error('boom');
            sent.push(userId);
            return 1;
        }
    };
    const first = await runTaskKpiReminders(db, { now: NOW, deliverers });
    assert.equal(first.failed, 1);
    assert.equal(first.sent, 1);
    await runTaskKpiReminders(db, { now: new Date(NOW.getTime() + MIN), deliverers });
    assert.deepEqual(sent, [2]);
});

test('text helpers and migration headers', () => {
    assert.equal(LEAD_MINUTES, 60);
    assert.equal(buildReminderText({ title: 'Чек-лист', deadline: new Date('2026-12-17T08:00:00Z') }), 'Чек-лист · до 10:00');
    assert.equal(reminderUrl(5), '/profile?tab=myday&pushTask=5');
    const sql = fs.readFileSync(path.join(__dirname, '..', 'db', 'migrations', '479_task_kpi_reminders.sql'), 'utf8');
    for (const header of ['-- MIGRATION_KIND:', '-- SAFETY:', '-- ROLLBACK:']) assert.ok(sql.includes(header), header);
    assert.match(sql, /PRIMARY KEY \(task_id, due_at, recipient_user_id, kind, channel\)/);
});

const generalOn = { enabled: true, slug: 'team-chat' };

test('general chat is off by default: nothing is posted there', async () => {
    const { users, tasks } = fixture();
    const rec = recorder();
    const stats = await runTaskKpiReminders(makeDb({ tasks, users }), { now: NOW, deliverers: rec.deliverers });
    assert.equal(stats.sent, 2);
    assert.equal(rec.sent.filter((s) => s.channel === 'general').length, 0);
    assert.equal(require('../config/taskKpiReminder').GENERAL_CHAT_ENABLED, false);
});

test('general chat gets only the checklist name, personal chats keep the full text', async () => {
    const { users, tasks } = fixture();
    const db = makeDb({ tasks, users });
    const rec = recorder();
    const stats = await runTaskKpiReminders(db, { now: NOW, deliverers: rec.deliverers, generalChat: generalOn });
    assert.equal(stats.sent, 3);
    const general = rec.sent.filter((s) => s.channel === 'general');
    assert.equal(general.length, 1);
    assert.equal(general[0].slug, 'team-chat');
    assert.equal(general[0].text, buildGeneralChatText({ title: 'Ранковий чек-лист' }));
    assert.doesNotMatch(general[0].text, /09:45|Бар|Аніматор/);
    assert.match(general[0].text, /Ранковий чек-лист/);
    assert.deepEqual(Object.keys(general[0].metadata), ['taskReminderGeneral']);
    assert.match(rec.sent.find((s) => s.userId === 1).text, /^Бар · Ранковий чек-лист · до 09:45$/);
    assert.ok(db.reminders.has('10|' + new Date(NOW.getTime() + 45 * MIN).toISOString() + '|0|owner|crm'));
});

test('general chat reminder is claimed once per task and deadline, also across parallel ticks', async () => {
    const { users, tasks } = fixture();
    const db = makeDb({ tasks, users });
    const rec = recorder();
    await Promise.all([1, 2, 3].map(() => runTaskKpiReminders(db, { now: NOW, deliverers: rec.deliverers, generalChat: generalOn })));
    await runTaskKpiReminders(db, { now: new Date(NOW.getTime() + MIN), deliverers: rec.deliverers, generalChat: generalOn });
    assert.equal(rec.sent.filter((s) => s.channel === 'general').length, 1);
});

test('general chat follows the CRM channel setting and a failure there does not touch personal sends', async () => {
    const { users, tasks } = fixture();
    const rec = recorder();
    await runTaskKpiReminders(makeDb({ tasks, users }), { now: NOW, channelMode: 'telegram', deliverers: rec.deliverers, generalChat: generalOn });
    assert.equal(rec.sent.filter((s) => s.channel === 'general').length, 0, 'telegram-only mode never posts in the CRM chat');

    const failing = recorder();
    failing.deliverers.general = async () => { throw new Error('no channel'); };
    const stats = await runTaskKpiReminders(makeDb({ tasks, users }), { now: NOW, deliverers: failing.deliverers, generalChat: generalOn });
    assert.equal(stats.failed, 1);
    assert.equal(stats.sent, 2);
});

test('a title typed by a person reaches Telegram as plain text', async (t) => {
    const telegram = require('../services/telegram');
    const send = t.mock.method(telegram, 'sendTelegramMessage', async () => ({ ok: true }));
    await defaultDeliverers().telegram({ chatId: 111, text: 'Лампа <a href="https://example.com">тут</a>', company: 'event_genix' });
    assert.deepEqual(send.mock.calls[0].arguments, [111, 'Лампа <a href="https://example.com">тут</a>', { company: 'event_genix', plainText: true }]);
});
