'use strict';

// Real app and database, Telegram answered at the network border. A message leaves only when the company it
// comes from owns the group: docs/access-decisions/ACCESS-2026-12-29-company-data-isolation.md

process.env.TELEGRAM_BOT_TOKEN = '100000001:synthetic-park-bot';
const test = require('node:test');
const assert = require('node:assert/strict');
const https = require('node:https');
const { EventEmitter } = require('node:events');
const { DAY, createTwoCompanies } = require('../helpers/two-companies');

const OLD_COMPANIES = ['dar', 'maysternya_doli', 'crm'];
const PARK_GROUP = '-100800001';
const SECOND_GROUP = '-100800002';
const OWN_GROUP = '-100800003';
const sent = [];
let f, telegram, request;

// Everything the services write to api.telegram.org, whatever sender they use.
function answerTelegram(options, done) {
    if (options.hostname !== 'api.telegram.org') return request(options, done);
    const chunks = [];
    const call = new EventEmitter();
    call.destroy = () => {};
    call.write = chunk => chunks.push(Buffer.from(chunk));
    call.end = () => {
        const body = Buffer.concat(chunks).toString();
        const method = options.path.split('/').at(-1);
        if (/^(send|edit)/.test(method)) {
            const chat = /^{/.test(body) ? String(JSON.parse(body).chat_id) : /name="chat_id"\r\n\r\n(.*)/.exec(body)[1].trim();
            sent.push({ method, chat, body });
        }
        const response = new EventEmitter();
        done(response);
        response.emit('data', JSON.stringify({ ok: true, result: { message_id: sent.length } }));
        response.emit('end');
    };
    return call;
}
const settle = () => new Promise(resolve => setTimeout(resolve, 300));
async function chatsOf(action) {
    sent.length = 0;
    const result = await action();
    await settle();
    return { chats: sent.map(item => item.chat), result };
}
const booking = company => ({ id: `BK-OUT-${company}`, date: DAY, time: '12:00', status: 'confirmed', programName: 'Synthetic',
    label: 'Synthetic', room: 'Synthetic room', businessContext: company, business_context: company, createdBy: 'synthetic', category: 'synthetic' });

test.before(async () => {
    f = await createTwoCompanies();
    const setting = (key, value) => f.db.query('INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value', [key, value]);
    await setting('telegram_chat_id', PARK_GROUP);
    await setting('telegram_directory_approval', `${SECOND_GROUP}:7`);
    for (const company of ['event_genix', 'dar']) {
        await f.db.query(`INSERT INTO bookings (id, date, time, status, room, room_resource_id, duration, program_name, line_id, business_context)
            VALUES ($1, $2, '12:00', 'confirmed', 'Synthetic room', 'synthetic-out', 60, 'Synthetic', 'synthetic-line', $3)`, [`BK-OUT-${company}`, DAY, company]);
    }
    f.contractor = (await f.db.query("INSERT INTO contractors (name, telegram_chat_id, is_active) VALUES ('Synthetic contractor', 920001, true) RETURNING id")).rows[0].id;
    request = https.request;
    https.request = answerTelegram;
    telegram = require('../../services/telegram');
});
test.after(async () => {
    if (request) https.request = request;
    await require('../../db').pool.end();
    await f?.db.end();
});

test('rules of bookings that write to Park are saved only in Park', async t => {
    const { api, db, foreignDirector, bothDirector, parkDirector } = f;
    const rule = action => ({ name: 'Synthetic rule', trigger_condition: { product_ids: ['synthetic'] }, actions: [action] });
    const group = { type: 'telegram_group', template: 'Synthetic text' };
    const count = async () => (await db.query('SELECT count(*)::int AS total FROM automation_rules')).rows[0].total;
    for (const action of [group, { type: 'notify_contractor', contractor_id: f.contractor, template: 'Synthetic text' }]) {
        await t.test(action.type, async () => {
            const before = await count();
            for (const actor of [foreignDirector, bothDirector]) {
                assert.equal((await api(actor, 'POST', '/api/automation-rules', rule(action), 'dar')).data.code, 'park_records_only', actor.role);
            }
            assert.equal(await count(), before);
            const own = await api(foreignDirector, 'POST', '/api/automation-rules', rule({ type: 'create_task', title: 'Synthetic' }), 'dar');
            assert.equal(own.status, 200, JSON.stringify(own.data));
            const change = await api(foreignDirector, 'PUT', `/api/automation-rules/${own.data.rule.id}`, rule(action), 'dar');
            assert.equal(change.data.code, 'park_records_only');
            assert.equal((await api(parkDirector, 'POST', '/api/automation-rules', rule(action))).status, 200);
            await db.query("DELETE FROM automation_rules WHERE name = 'Synthetic rule'");
        });
    }
});

test('a rule stored before writes only for its own company', async () => {
    const { processBookingAutomation } = require('../../services/bookingAutomation');
    const actions = [{ type: 'telegram_group', template: 'Synthetic text' }, { type: 'notify_contractor', contractor_id: f.contractor, template: 'Synthetic text' }];
    for (const company of ['event_genix', 'dar']) {
        await f.db.query(`INSERT INTO automation_rules (name, trigger_type, trigger_condition, actions, days_before, business_context, is_active)
            VALUES ('Synthetic stored', 'booking_create', '{"categories":["synthetic"]}', $1, 0, $2, true)`, [JSON.stringify(actions), company]);
    }
    const run = company => chatsOf(() => processBookingAutomation(booking(company)));
    const own = body => body.filter(item => item.body.includes('Synthetic text')).map(item => item.chat).sort();
    await run('dar');
    assert.deepEqual(own(sent), []);
    await run('event_genix');
    assert.deepEqual(own(sent), [PARK_GROUP, '920001'].sort());
    await f.db.query("DELETE FROM automation_rules WHERE name = 'Synthetic stored'");
});

// Until the owner decides where they go, the standard notices of the CRM about the older companies stay in the common group.
test('standard notices of bookings and their digest go where they went, a new company gets nothing', async () => {
    const notify = company => chatsOf(() => telegram.notifyTelegram('create', booking(company), { username: 'synthetic', businessContext: company }));
    for (const company of ['event_genix', ...OLD_COMPANIES]) assert.deepEqual((await notify(company)).chats, [PARK_GROUP], company);
    const send = options => chatsOf(() => telegram.sendTelegramMessage(PARK_GROUP, 'Synthetic', options));
    assert.deepEqual((await send({ company: 'synthetic_new', standardNotice: true })).chats, []);
    for (const company of OLD_COMPANIES) {
        assert.deepEqual((await send({ company, standardNotice: true })).chats, [PARK_GROUP], company);
        assert.deepEqual((await send({ company })).chats, [], `${company}: a free text`);
    }

    await f.db.query("INSERT INTO settings (key, value) VALUES ('notification_digest_mode', '1hour') ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value");
    const { queueNotification } = require('../../services/notificationDigest');
    assert.equal(await queueNotification('Synthetic', 'BK-OUT-dar', 'create', 'synthetic_new'), null);
    const interval = global.setInterval;
    global.setInterval = (...args) => interval(...args).unref(); // the digest timer must not keep the test alive
    try {
        assert.deepEqual((await notify('dar')).chats, []);
    } finally {
        global.setInterval = interval;
    }
    assert.deepEqual((await f.db.query('SELECT booking_id FROM notification_queue')).rows, [{ booking_id: 'BK-OUT-dar' }]);
    await f.db.query('DELETE FROM notification_queue');
    await f.db.query("DELETE FROM settings WHERE key = 'notification_digest_mode'");
});

test('a common rule keeps its notices, an own rule and a new company do not reach Park', async t => {
    const { processEventRules } = require('../../services/eventBus');
    const actions = [{ type: 'send_telegram', template: 'Synthetic event' }, { type: 'send_telegram', chat_id: ` ${PARK_GROUP}`, template: 'Synthetic event' },
        { type: 'send_telegram', chat_id: SECOND_GROUP, template: 'Synthetic event' }, { type: 'escalate', message: 'Synthetic event' }];
    const run = payload => chatsOf(async () => {
        const { rows: [event] } = await f.db.query(`INSERT INTO event_queue (event_type, payload, idempotency_key)
            VALUES ('synthetic.out', $1, 'synthetic-out-' || random()) RETURNING *`, [JSON.stringify(payload)]);
        await processEventRules(event);
    });
    const { rows: [customer] } = await f.db.query("INSERT INTO customers (name, business_context) VALUES ('Synthetic', 'synthetic_new') RETURNING id");
    const store = (owner, conditions = {}, list = actions) => f.db.query(`INSERT INTO rule_definitions (code, name, trigger_event, actions, conditions, business_context)
        VALUES ('synthetic-out', 'Synthetic', 'synthetic.out', $1, $2, $3)`, [JSON.stringify(list), JSON.stringify(conditions), owner]);
    const clear = () => f.db.query("DELETE FROM rule_definitions WHERE code = 'synthetic-out'");
    await t.test('common rule', async () => {
        await store(null);
        for (const payload of [{ business_context: 'event_genix' }, {}, ...OLD_COMPANIES.map(company => ({ business_context: company }))]) {
            assert.equal((await run(payload)).chats.length, 4, JSON.stringify(payload));
        }
        assert.deepEqual((await run({ business_context: 'synthetic_new' })).chats, []);
        assert.deepEqual((await run({ customer_id: customer.id, business_context: 'dar' })).chats, [], 'the record decides, not the mark');
        await clear();
    });
    await t.test('own rule', async () => {
        for (const company of OLD_COMPANIES) {
            for (const args of [[company], [null, { business_context: company }], [null, {}, actions.map(action => ({ ...action, businessContext: company }))]]) {
                await store(...args);
                assert.deepEqual((await run({ business_context: company })).chats, [], company);
                await clear();
            }
        }
    });
    await t.test('own rule of bookings', async () => {
        await f.db.query(`INSERT INTO rule_definitions (code, name, trigger_event, actions, business_context)
            VALUES ('synthetic-out', 'Synthetic', 'booking.synthetic', $1, 'dar')`, [JSON.stringify(actions)]);
        const { chats } = await chatsOf(async () => {
            const { rows: [event] } = await f.db.query(`INSERT INTO event_queue (event_type, payload, idempotency_key)
                VALUES ('booking.synthetic', '{"booking_id":"BK-OUT-dar"}', 'synthetic-own') RETURNING *`);
            assert.equal(await processEventRules(event), 1);
        });
        assert.deepEqual(chats, []);
        await clear();
    });
});

test('every common sender refuses a group of another company', async t => {
    const picture = Buffer.from('synthetic');
    const senders = {
        text: (chat, options) => telegram.sendTelegramMessage(chat, 'Synthetic', options),
        request: (chat, options) => telegram.telegramRequest('sendMessage', { chat_id: chat, text: 'Synthetic' }, options),
        edit: (chat, options) => telegram.telegramRequest('editMessageText', { chat_id: chat, message_id: 1, text: 'Synthetic' }, options),
        photo: (chat, options) => telegram.sendTelegramPhoto(chat, picture, 'Synthetic', options)
    };
    for (const [name, send] of Object.entries(senders)) {
        await t.test(name, async () => {
            for (const chat of [PARK_GROUP, ` ${PARK_GROUP}`, SECOND_GROUP, OWN_GROUP, '@synthetic_channel']) {
                for (const options of [{ company: 'dar' }, {}]) {
                    const { chats, result } = await chatsOf(() => send(chat, options));
                    assert.deepEqual([chats, result.reason], [[], 'other_company'], `${chat} ${JSON.stringify(options)}`);
                }
                assert.equal((await chatsOf(() => send(chat, { company: 'event_genix' }))).chats.length, 1, chat);
            }
            assert.equal((await chatsOf(() => send(930001, { company: 'dar' }))).chats.length, 1, 'a personal chat');
            assert.equal((await chatsOf(() => send(930001, { company: 'dar', recipientCompany: 'event_genix' }))).chats.length, 0);
        });
    }
    await t.test('sound', async () => {
        const result = await telegram.sendTelegramAudio({ chat_id: PARK_GROUP }, { buffer: picture }, { company: 'dar' });
        assert.equal(result.reason, 'other_company');
    });
});

test('a company with an own bot writes to its own groups, not to those of Park', async () => {
    const { refuseOtherCompany } = require('../../services/outgoingCompany');
    const refused = async (chatId, company) => Boolean(await refuseOtherCompany({ company, chatId, botCompany: 'dar' }));
    assert.equal(await refused(OWN_GROUP, 'dar'), false);
    assert.equal(await refused(OWN_GROUP, 'event_genix'), true);
    for (const chat of [PARK_GROUP, SECOND_GROUP, ` ${SECOND_GROUP} `]) assert.equal(await refused(chat, 'dar'), true, chat);
});
