'use strict';

// Real database and the real bot webhook with a stubbed Telegram. Who may use which command, and why:
// docs/access-decisions/ACCESS-2026-12-29-telegram-bot.md

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const { createParkWorkFixture } = require('../helpers/park-work-app-fixture');
const { placeActors } = require('../helpers/two-companies');

const PARK_GROUP = -100700001;
const OTHER_GROUP = -100700002;
// More groups of Park: of the animators and one with a topic from the directory of the settings.
const SECOND_GROUPS = [-100700003, -100700004];
const STRANGER = { id: 990099, username: 'synthetic_guest', first_name: 'Guest' };
const REFUSED = /^🔒/;
const COMMANDS = ['/today', '/tomorrow', '/programs', '/find Synthetic', '/price SYNTHBOT 777', '/stats', '/tasks', '/done 1', '/alltasks', '/streak'];

let f, server, origin, telegram, original, people, sent, taskIds, productId;

const kyivToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Kyiv' }).format(new Date());

async function update(payload) {
    sent.length = 0;
    const response = await fetch(`${origin}/api/telegram/webhook`, { method: 'POST', body: JSON.stringify({ update_id: 1, ...payload }),
        headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': telegram.WEBHOOK_SECRET } });
    assert.equal(response.status, 200);
    return [...sent];
}
const chatOf = (from, group) => group ? { id: group, type: 'supergroup', title: 'Synthetic group' } : { id: from.id, type: 'private' };
async function ask(from, text, group = null) {
    const calls = await update({ message: { message_id: 1, text, from, chat: chatOf(from, group) } });
    return calls.map(call => call.text).join('\n');
}
async function press(from, data, group = null) {
    const calls = await update({ callback_query: { id: 'press', data, from, message: { message_id: 2, text: 'Synthetic', chat: chatOf(from, group) } } });
    return calls.filter(call => call.method === 'answerCallbackQuery').map(call => call.text).join('\n');
}
const price = async () => Number((await f.db.query('SELECT price FROM products WHERE id = $1', [productId])).rows[0].price);
const taskStatus = async id => (await f.db.query('SELECT status FROM tasks WHERE id = $1', [id])).rows[0].status;

test.before(async () => {
    f = await createParkWorkFixture(['director', 'manager', 'animator', 'director', 'accountant', 'manager']);
    const [director, manager, animator, foreign, accountant, closed] = f.actors;
    await placeActors(f, { foreign: [foreign] });
    people = {};
    for (const [index, [name, actor]] of Object.entries({ director, manager, animator, foreign, accountant, closed }).entries()) {
        people[name] = { ...actor, tg: { id: 880001 + index, username: `synthetic_${name}`, first_name: name } };
        await f.db.query('UPDATE users SET telegram_chat_id = $1 WHERE id = $2', [people[name].tg.id, actor.id]);
    }
    await f.db.query('UPDATE users SET is_active = false WHERE id = $1', [closed.id]);
    await f.db.query("INSERT INTO settings (key, value) VALUES ('telegram_chat_id', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [String(PARK_GROUP)]);

    for (const [key, value] of [['telegram_animator_chat_id', String(SECOND_GROUPS[0])], ['telegram_directory_approval', `${SECOND_GROUPS[1]}:7`]]) {
        await f.db.query('INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value', [key, value]);
    }

    productId = 'synthetic-bot-product';
    for (const [id, code, context] of [[productId, 'SYNTHBOT', 'event_genix'], ['synthetic-bot-foreign', 'SYNTHDAR', 'dar']]) {
        await f.db.query(`INSERT INTO products (id, code, timeline_code, label, name, category, duration, price, is_active, business_context)
            VALUES ($1, $2, $3, $2, $4, 'quest', 60, 100, true, $5)`, [id, code, code.slice(-6), `Synthetic ${code}`, context]);
    }
    const task = async (title, owner, context = 'event_genix', visibility = 'team') => (await f.db.query(
        `INSERT INTO tasks (title, status, date, assigned_to, owner_user_id, business_context, visibility, task_mode)
         VALUES ($1, 'todo', $2, $3, $4, $5, $6, 'work') RETURNING id`,
        [title, kyivToday(), owner.username, owner.id, context, visibility])).rows[0].id;
    taskIds = {
        manager: await task('SYNTHTASK manager', manager), director: await task('SYNTHTASK director', director),
        animator: await task('SYNTHTASK animator', animator), hidden: await task('SYNTHTASK hidden', animator, 'event_genix', 'private'),
        foreign: await task('SYNTHTASK foreign', foreign, 'dar')
    };
    await f.db.query(`INSERT INTO bookings (id, date, time, status, room, room_resource_id, duration, program_name, program_code, label, price, business_context, line_id)
        VALUES ('BK-SYNTHBOT', $1, '12:00', 'confirmed', 'Synthetic room', 'synthetic-room', 60, 'Synthetic', 'SB', 'SYNTHBOOKING', 4321, 'event_genix', 'synthetic-line')`, [kyivToday()]);

    telegram = require('../../services/telegram');
    original = { ...telegram };
    sent = [];
    Object.assign(telegram, {
        sendTelegramMessage: async (chat, text) => { sent.push({ method: 'sendMessage', chat: String(chat), text }); return { ok: true }; },
        telegramRequest: async (method, body) => { sent.push({ method, chat: String(body.chat_id), text: body.text || '' }); return { ok: true, result: {} }; }
    });
    const app = express();
    app.use(express.json());
    app.use('/api/telegram', require('../../routes/telegram'));
    server = http.createServer(app);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    origin = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
    if (server) await new Promise(resolve => server.close(resolve));
    if (original) Object.assign(telegram, original);
    await require('../../db').pool.end();
    await f?.db.end();
});

test('people without a valid account get a short refusal and nothing else', async t => {
    for (const [name, from] of Object.entries({ guest: STRANGER, closed: people.closed.tg, 'guest without a name': { id: 990100 } })) {
        for (const command of COMMANDS) {
            await t.test(`${name}: ${command}`, async () => {
                const answer = await ask(from, command);
                assert.match(answer, REFUSED);
                assert.doesNotMatch(answer, /SYNTH|₴|\d/);
            });
        }
    }
    assert.equal(await price(), 100);
    assert.equal(await taskStatus(taskIds.manager), 'todo');
});

test('a group that is not the group of Park gets no records, whoever asks', async () => {
    for (const from of [STRANGER, people.director.tg]) {
        for (const command of COMMANDS) assert.match(await ask(from, command, OTHER_GROUP), REFUSED, command);
    }
});

test('a person of the other company keeps only the own tasks', async () => {
    for (const command of COMMANDS.filter(command => !['/tasks', '/streak'].includes(command))) {
        assert.match(await ask(people.foreign.tg, command), REFUSED, command);
    }
    const own = await ask(people.foreign.tg, '/tasks');
    assert.match(own, /SYNTHTASK foreign/);
    assert.doesNotMatch(own, /manager|director|animator/);
});

test('people of Park have the rights of the CRM', async t => {
    const { canUseAction } = require('../../middleware/auth');
    for (const name of ['director', 'manager', 'animator', 'accountant']) {
        await t.test(name, async () => {
            const { tg, user } = people[name];
            const revenue = canUseAction(user, 'view_revenue');
            for (const command of ['/programs', '/find Synthetic']) {
                const answer = await ask(tg, command);
                assert.match(answer, /SYNTHBOT/);
                assert.doesNotMatch(answer, /SYNTHDAR/);
            }
            assert.equal(REFUSED.test(await ask(tg, '/stats')), !revenue);
            const day = await ask(tg, '/today');
            assert.doesNotMatch(day, REFUSED);
            assert.equal(/SYNTHBOOKING/.test(day), canUseAction(user, 'view_all'));
            assert.equal(/4\s?321/.test(day), revenue && canUseAction(user, 'view_all'));
            const before = await price();
            const answer = await ask(tg, `/price SYNTHBOT ${before + 1}`);
            const allowed = canUseAction(user, 'products.manage');
            assert.equal(REFUSED.test(answer), !allowed);
            assert.equal(await price(), before + (allowed ? 1 : 0));
        });
    }
    assert.equal(canUseAction(people.director.user, 'view_revenue') && canUseAction(people.director.user, 'products.manage'), true);
    assert.equal(canUseAction(people.animator.user, 'view_revenue') || canUseAction(people.animator.user, 'products.manage'), false);
    await ask(people.director.tg, '/price SYNTHDAR 5');
    assert.equal(Number((await f.db.query("SELECT price FROM products WHERE code = 'SYNTHDAR'")).rows[0].price), 100);
});

test('tasks follow the rules of the task list', async () => {
    assert.match(await ask(people.animator.tg, '/tasks'), /SYNTHTASK hidden/);
    const team = await ask(people.director.tg, '/alltasks');
    assert.match(team, /SYNTHTASK manager/);
    assert.doesNotMatch(team, /SYNTHTASK (hidden|foreign)/);
    assert.doesNotMatch(await ask(people.animator.tg, '/alltasks'), /SYNTHTASK (manager|director)/);

    await ask(people.animator.tg, `/done ${taskIds.director}`);
    assert.equal(await taskStatus(taskIds.director), 'todo');
    await ask(people.director.tg, `/done ${taskIds.foreign}`);
    assert.equal(await taskStatus(taskIds.foreign), 'todo');
    assert.match(await ask(people.animator.tg, `/done ${taskIds.animator}`), /завершено/);
    assert.equal(await taskStatus(taskIds.animator), 'done');
});

test('the group of Park keeps the shared lists; money and changes need the right of the person', async () => {
    for (const command of ['/programs', '/find Synthetic']) assert.match(await ask(STRANGER, command, PARK_GROUP), /SYNTHBOT/);
    const tasks = await ask(STRANGER, '/alltasks', PARK_GROUP);
    assert.match(tasks, /SYNTHTASK manager/);
    assert.doesNotMatch(tasks, /SYNTHTASK (hidden|foreign)/);
    assert.doesNotMatch(await ask(people.animator.tg, '/tasks', PARK_GROUP), /SYNTHTASK hidden/);
    assert.doesNotMatch(await ask(people.foreign.tg, '/tasks', PARK_GROUP), /SYNTHTASK/);
    assert.doesNotMatch(await ask(STRANGER, '/today', PARK_GROUP), REFUSED);
    for (const command of ['/stats', '/price SYNTHBOT 5', `/done ${taskIds.manager}`]) {
        assert.match(await ask(STRANGER, command, PARK_GROUP), REFUSED, command);
        assert.match(await ask(people.closed.tg, command, PARK_GROUP), REFUSED, command);
    }
    assert.notEqual(await price(), 5);
    assert.equal(await taskStatus(taskIds.manager), 'todo');
    assert.match(await ask(people.director.tg, '/stats', PARK_GROUP), /Дохід/);
});

test('every group of Park from the settings works like the main one', async t => {
    for (const group of SECOND_GROUPS) {
        await t.test(String(group), async () => {
            assert.match(await ask(people.director.tg, '/stats', group), /Дохід/);
            assert.match(await ask(people.director.tg, '/alltasks', group), /SYNTHTASK manager/);
            for (const command of ['/today', '/tasks', '/programs']) {
                assert.doesNotMatch(await ask(people.director.tg, command, group), /🔒|Не вдалося перевірити доступ/, command);
            }
            assert.match(await ask(STRANGER, '/stats', group), REFUSED);
            const { rows: [stock] } = await f.db.query("INSERT INTO warehouse_stock (name) VALUES ('Synthetic second') RETURNING id");
            const { rows: [order] } = await f.db.query("INSERT INTO auto_order_requests (business_context, stock_id, quantity, current_stock, min_stock, status) VALUES ('event_genix', $1, 5, 1, 2, 'pending') RETURNING id", [stock.id]);
            const status = async () => (await f.db.query('SELECT status FROM auto_order_requests WHERE id = $1', [order.id])).rows[0].status;
            assert.match(await press(STRANGER, `order_approve:${order.id}`, group), /лише для працівників/);
            assert.match(await press(people.director.tg, `order_approve:${order.id}`, OTHER_GROUP), /лише для працівників/);
            assert.equal(await status(), 'pending');
            await press(people.director.tg, `order_approve:${order.id}`, group);
            assert.equal(await status(), 'ordered');
        });
    }
});

test('an old task button works by the permanent number, not by the name', async () => {
    const { manager, closed } = people;
    const add = async (owner, title) => (await f.db.query(
        `INSERT INTO tasks (title, status, date, assigned_to, owner_user_id, business_context, visibility, task_mode)
         VALUES ($1, 'todo', $2, $3, $4, 'event_genix', 'team', 'work') RETURNING id`, [title, kyivToday(), owner.username, owner.id])).rows[0].id;
    const id = await add(manager, 'SYNTHTASK button');
    await f.db.query("UPDATE users SET telegram_username = 'synthetic_button' WHERE id = $1", [manager.id]);
    const namesake = { id: 990102, username: 'synthetic_button' };
    for (const from of [namesake, STRANGER, people.animator.tg]) {
        for (const data of [`task_ack:${id}`, `task_confirm:${id}`, `task_done:${id}`]) {
            assert.match(await press(from, data, PARK_GROUP), /до іншого виконавця/, data);
        }
    }
    assert.equal(await taskStatus(id), 'todo');
    // The name was given up, the number stays.
    await press({ ...manager.tg, username: 'synthetic_renamed' }, `task_done:${id}`, SECOND_GROUPS[0]);
    assert.equal(await taskStatus(id), 'done');

    const early = await add(manager, 'SYNTHTASK early');
    await f.db.query('UPDATE users SET telegram_chat_id = NULL WHERE id = $1', [manager.id]);
    assert.match(await press({ id: manager.tg.id, username: 'synthetic_button' }, `task_done:${early}`), /до іншого виконавця/);
    assert.equal(await taskStatus(early), 'todo', 'the name does not count without a number either');
    await f.db.query('UPDATE users SET telegram_chat_id = $1, telegram_username = NULL WHERE id = $2', [manager.tg.id, manager.id]);

    const off = await add(closed, 'SYNTHTASK closed');
    assert.match(await press(closed.tg, `task_done:${off}`, PARK_GROUP), /до іншого виконавця/);
    assert.equal(await taskStatus(off), 'todo');
});

test('a Telegram name opens nothing and records no number', async t => {
    const { director, foreign, manager } = people;
    const numberOf = async id => (await f.db.query('SELECT telegram_chat_id::text AS number FROM users WHERE id = $1', [id])).rows[0].number;
    await f.db.query("UPDATE users SET telegram_username = 'synthetic_taken' WHERE id = $1", [manager.id]);
    assert.match(await ask({ id: 990101, username: 'synthetic_taken' }, '/alltasks'), REFUSED);
    // The account of the director holds a name without a number.
    await f.db.query("UPDATE users SET telegram_chat_id = NULL, telegram_username = 'synthetic_free' WHERE id = $1", [director.id]);
    const senders = {
        'a person without an account': { id: 990103, username: 'synthetic_free' },
        'a linked person of the other company': { ...foreign.tg, username: 'synthetic_free' },
        'the name in other letters': { id: 990104, username: 'Synthetic_Free' }
    };
    for (const [name, from] of Object.entries(senders)) {
        await t.test(name, async () => {
            const start = await ask(from, '/start');
            if (from.id !== foreign.tg.id) assert.doesNotMatch(start, /Акаунт з'єднано/);
            for (const group of [null, PARK_GROUP]) {
                for (const command of ['/stats', '/price SYNTHBOT 5', `/done ${taskIds.director}`]) {
                    assert.match(await ask(from, command, group), REFUSED, command);
                }
                if (!group) assert.doesNotMatch(await ask(from, '/tasks'), /SYNTHTASK director/);
            }
            assert.match(await press(from, `task_done:${taskIds.director}`), /до іншого виконавця/);
            assert.equal(await numberOf(director.id), null, 'the number of the sender is not recorded');
        });
    }
    assert.equal(await numberOf(foreign.id), String(foreign.tg.id));
    assert.notEqual(await price(), 5);
    assert.equal(await taskStatus(taskIds.director), 'todo');
    await f.db.query('UPDATE users SET telegram_username = NULL WHERE id = ANY($1::int[])', [[director.id, manager.id]]);
});

test('the own events in the group of Park follow the number in the staff card, not the name', async () => {
    const { rows: [card] } = await f.db.query(
        "INSERT INTO staff (name, department, position, telegram_id, telegram_username) VALUES ('Synthetic Card', 'animators', 'Synthetic', '990105', 'synthetic_card') RETURNING id");
    await f.db.query("UPDATE bookings SET line_id = $1 WHERE id = 'BK-SYNTHBOT'", [String(card.id)]);
    assert.match(await ask({ id: 990105, username: 'synthetic_other' }, '/today', PARK_GROUP), /SYNTHBOOKING/);
    assert.doesNotMatch(await ask({ id: 990106, username: 'synthetic_card' }, '/today', PARK_GROUP), /SYNTHBOOKING/);
    await f.db.query("UPDATE bookings SET line_id = 'synthetic-line' WHERE id = 'BK-SYNTHBOT'");
    await f.db.query('DELETE FROM staff WHERE id = $1', [card.id]);
});

test('an account confirmed in the CRM profile is known by its number', async () => {
    await f.db.query('UPDATE users SET telegram_chat_id = NULL, telegram_username = NULL WHERE id = $1', [people.director.id]);
    await f.db.query('INSERT INTO telegram_crm_bindings (user_id, pilot_enabled, telegram_user_id, verified_at) VALUES ($1, true, $2, NOW())', [people.director.id, people.director.tg.id]);
    assert.match(await ask(people.director.tg, '/stats'), /Дохід/, 'an account confirmed in the CRM profile');
    await f.db.query('UPDATE users SET telegram_chat_id = $1 WHERE id = $2', [people.director.tg.id, people.director.id]);
});

test('work buttons need the matching right', async () => {
    const { rows: [input] } = await f.db.query("INSERT INTO staff_training_inputs (staff_id, staff_name, content, week_number, year, status) VALUES ($1, 'Synthetic', 'Synthetic answer', 10, 2027, 'pending') RETURNING id", [people.animator.staffId]);
    const { rows: [stock] } = await f.db.query("INSERT INTO warehouse_stock (name) VALUES ('Synthetic stock') RETURNING id");
    const { rows: [order] } = await f.db.query("INSERT INTO auto_order_requests (business_context, stock_id, quantity, current_stock, min_stock, status) VALUES ('event_genix', $1, 5, 1, 2, 'pending') RETURNING id", [stock.id]);
    const status = async (table, id) => (await f.db.query(`SELECT status FROM ${table} WHERE id = $1`, [id])).rows[0].status;
    for (const [from, group] of [[STRANGER, null], [STRANGER, PARK_GROUP], [people.closed.tg, PARK_GROUP], [people.foreign.tg, null], [people.animator.tg, PARK_GROUP]]) {
        for (const data of [`training_approve_${input.id}`, `training_reject_${input.id}`, `order_approve:${order.id}`, `order_reject:${order.id}`, 'wh_intake_confirm:1', 'wh_intake_cancel:1']) {
            assert.match(await press(from, data, group), /лише для працівників/, data);
        }
    }
    assert.equal(await status('staff_training_inputs', input.id), 'pending');
    assert.equal(await status('auto_order_requests', order.id), 'pending');
    assert.doesNotMatch(await press(people.director.tg, `training_approve_${input.id}`), /лише для працівників/);
    await press(people.director.tg, `order_approve:${order.id}`, PARK_GROUP);
    assert.equal(await status('auto_order_requests', order.id), 'ordered');

    const moods = async () => Number((await f.db.query('SELECT COUNT(*) FROM team_pulse')).rows[0].count);
    const before = await moods();
    await press(STRANGER, 'pulse:1');
    assert.equal(await moods(), before);
    await press(STRANGER, 'pulse:4', PARK_GROUP);
    assert.equal(await moods(), before + 1);
});

test('a contractor answers only from the own chat', async () => {
    const { rows: [contractor] } = await f.db.query("INSERT INTO contractors (name, telegram_chat_id) VALUES ('Synthetic contractor', 770001) RETURNING id");
    const { rows: [notice] } = await f.db.query("INSERT INTO contractor_notifications (contractor_id, booking_id, status) VALUES ($1, 'BK-SYNTHBOT', 'sent') RETURNING id", [contractor.id]);
    const status = async () => (await f.db.query('SELECT status FROM contractor_notifications WHERE id = $1', [notice.id])).rows[0].status;
    await press(STRANGER, `ctr_reject:BK-SYNTHBOT:${contractor.id}`);
    assert.equal(await status(), 'sent');
    await press({ id: 770001 }, `ctr_accept:BK-SYNTHBOT:${contractor.id}`);
    assert.equal(await status(), 'accepted');
});

test('commands and buttons of guests work as before', async () => {
    assert.match(await ask(STRANGER, '/start'), /Привіт/);
    assert.doesNotMatch(await ask(STRANGER, '/start'), /Акаунт з'єднано/);
    assert.match(await ask(people.director.tg, '/start'), /Акаунт з'єднано/);
    assert.match(await ask(STRANGER, '/menu'), /Доступні команди/);
    for (const command of ['/cert SYNTH-NONE', '/start cert_SYNTH-NONE']) assert.match(await ask(STRANGER, command), /не знайдено/);
    assert.match(await ask(STRANGER, '/start ctr_none'), /Посилання недійсне/);
    assert.match(await press(STRANGER, 'review:BK-SYNTHBOT:5'), /Дякуємо/);
    assert.match(await press({ ...STRANGER, id: 990102 }, 'nps:BK-SYNTHBOT:9'), /Дякуємо/);
    const leads = async () => Number((await f.db.query('SELECT COUNT(*) FROM leads')).rows[0].count);
    const before = await leads();
    await ask(STRANGER, 'Synthetic question about a party');
    await new Promise(resolve => setTimeout(resolve, 500));
    assert.equal(await leads(), before + 1);
});

test('the company card changes the name in the answers, not the access', async () => {
    const card = require('../../services/companyCard');
    const { rows: before } = await f.db.query('SELECT key, value FROM settings WHERE key = $1', [card.COMPANY_KEY]);
    assert.match(await ask(people.foreign.tg, '/today'), /лише людям Парку Закревського Періоду/);
    await f.db.query('INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value',
        [card.COMPANY_KEY, card.newCompanyCardValue('Synthetic <Agency>')]);
    try {
        await card.loadCompanyCard(f.db);
        assert.match(await ask(people.director.tg, '/start'), /бот компанії «Synthetic &lt;Agency&gt;»[\s\S]*Акаунт з'єднано/);
        assert.match(await ask(people.foreign.tg, '/today'), /^🔒.*компанії «Synthetic &lt;Agency&gt;»/);
        assert.match(await ask(STRANGER, '/stats'), REFUSED);
        assert.match(await ask(people.director.tg, '/stats'), /Дохід/);
    } finally {
        await f.db.query('DELETE FROM settings WHERE key = $1', [card.COMPANY_KEY]);
        for (const row of before) await f.db.query('INSERT INTO settings (key, value) VALUES ($1, $2)', [row.key, row.value]);
        await card.loadCompanyCard(f.db);
    }
});
