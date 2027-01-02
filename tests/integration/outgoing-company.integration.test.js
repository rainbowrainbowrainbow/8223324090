'use strict';

process.env.TELEGRAM_WORK = 'on';

process.env.TELEGRAM_BOT_TOKEN = 'synthetic-test-only';
const test = require('node:test');
const assert = require('node:assert/strict');
const https = require('node:https');
const { EventEmitter } = require('node:events');
const { AsyncLocalStorage } = require('node:async_hooks');
const { DAY, createTwoCompanies } = require('../helpers/two-companies');

const OLD_COMPANIES = ['dar', 'maysternya_doli', 'crm'];
let syntheticGroupSequence = 0;
const nextSyntheticGroup = () => String(--syntheticGroupSequence);
let syntheticRecipientSequence = 0;
const nextSyntheticRecipient = () => ++syntheticRecipientSequence;

const PARK_GROUP = nextSyntheticGroup();
const SECOND_GROUP = nextSyntheticGroup();
const OWN_GROUP = nextSyntheticGroup();
const UNKNOWN_GROUP = nextSyntheticGroup();
const MOVED_COMPANY_GROUP = nextSyntheticGroup();
const REJECTED_MIGRATION_GROUP = nextSyntheticGroup();
const CONTRACTOR_RECIPIENT = nextSyntheticRecipient();
const PRIVATE_RECIPIENT = nextSyntheticRecipient();
const sent = [];
const blocked = new Set();
const moved = new Map();
let f, telegram, request;

function answerTelegram(options, done) {
    assert.equal(options.hostname, 'api.telegram.org', 'Unexpected HTTPS request in Telegram fixture');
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
        const chat = sent.at(-1)?.chat;
        const ok = !blocked.has(chat) && !moved.has(chat);
        response.emit('data', JSON.stringify(moved.has(chat) ? { ok, error_code: 400, description: 'group chat was upgraded to a supergroup chat',
            parameters: { migrate_to_chat_id: Number(moved.get(chat)) } } : ok ? { ok, result: { message_id: sent.length, chat: { id: Number(chat) } } } : { ok, error_code: 403, description: 'bot was kicked' }));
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
async function noticeReadsBeforeTheMove(db, key, old) {
    const { pool } = require('../../db');
    const notice = new AsyncLocalStorage();
    const query = pool.query;
    let hasRead, reads = 0;
    const read = new Promise(resolve => { hasRead = resolve; });
    const send = text => notice.run(text, () => telegram.sendTelegramMessage(PARK_GROUP, text, { company: 'dar', standardNotice: true }));
    const numberSaved = async () => {
        for (let i = 0; i < 200; i += 1) {
            if ((await db.query('SELECT value FROM settings WHERE key = $1', [key])).rows[0].value !== old) return;
            await new Promise(resolve => setTimeout(resolve, 10));
        }
        throw new Error('the new number was not saved');
    };
    pool.query = async function (sql, values) {
        const groups = notice.getStore() === 'second' && Array.isArray(values?.[0]) && values[0].includes(key);
        const later = groups ? reads++ > 0 : false;
        if (later) await numberSaved();
        const result = await query.call(this, sql, values);
        if (groups && !later) hasRead();
        return result;
    };
    try {
        const second = send('second');
        await read;
        return await Promise.all([send('first'), second]);
    } finally {
        pool.query = query;
    }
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
    f.contractor = (await f.db.query("INSERT INTO contractors (name, telegram_chat_id, is_active) VALUES ('Synthetic contractor', $1, true) RETURNING id", [CONTRACTOR_RECIPIENT])).rows[0].id;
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
    assert.deepEqual(own(sent), [PARK_GROUP, String(CONTRACTOR_RECIPIENT)].sort());
    await f.db.query("DELETE FROM automation_rules WHERE name = 'Synthetic stored'");
});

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
    global.setInterval = (...args) => interval(...args).unref();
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
            assert.equal((await chatsOf(() => send(PRIVATE_RECIPIENT, { company: 'dar' }))).chats.length, 1, 'a personal chat');
            assert.equal((await chatsOf(() => send(PRIVATE_RECIPIENT, { company: 'dar', recipientCompany: 'event_genix' }))).chats.length, 0);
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

test('the own group of a company takes its standard notices', async t => {
    const { api, db, parkDirector, parkManager, foreignDirector, bothDirector } = f;
    const DAR_GROUP = nextSyntheticGroup();
    const TOPIC_GROUP = nextSyntheticGroup();
    const NOT_WRITABLE = nextSyntheticGroup();
    for (const chat of [PARK_GROUP, SECOND_GROUP, DAR_GROUP, TOPIC_GROUP, NOT_WRITABLE]) {
        await db.query("INSERT INTO telegram_known_chats (chat_id, title, type) VALUES ($1, 'Synthetic', 'supergroup') ON CONFLICT DO NOTHING", [chat]);
    }
    await db.query("INSERT INTO telegram_known_threads (chat_id, thread_id, title) VALUES ($1, 9, 'Synthetic topic')", [TOPIC_GROUP]);
    await db.query("INSERT INTO settings (key, value) VALUES ('telegram_thread_id', '77') ON CONFLICT (key) DO UPDATE SET value = '77'");
    blocked.add(NOT_WRITABLE);
    const url = '/api/afisha/announcements/company-groups/';
    const refused = (company, target, actor = parkDirector, scope = 'event_genix') => api(actor, 'PUT', url + company, { target }, scope);
    const { setCompanyGroup } = require('../../services/outgoingCompany');
    const choose = (company, target) => setCompanyGroup(require('../../db').pool, company, target)
        .then(() => ({ status: 200 }), error => ({ status: error.statusCode, message: error.message }));
    const stored = async company => (await db.query('SELECT value FROM settings WHERE key = $1', [`telegram_directory_company_${company}`])).rows[0]?.value || '';
    const notify = (company, type = 'create') => chatsOf(() => telegram.notifyTelegram(type, booking(company), { username: 'synthetic', businessContext: company }));
    const messageId = async () => (await db.query("SELECT telegram_message_id FROM bookings WHERE id = 'BK-OUT-dar'")).rows[0].telegram_message_id;

    await t.test('only the settings of Park choose it, and only a free group where the bot may write', async () => {
        for (const [actor, scope] of [[foreignDirector, 'dar'], [bothDirector, 'dar'], [foreignDirector, 'event_genix'], [parkManager, 'event_genix']]) {
            assert.equal((await refused('dar', `${DAR_GROUP}:`, actor, scope)).status, 403, `${actor.role} ${scope}`);
        }
        for (const target of [`${PARK_GROUP}:`, `${SECOND_GROUP}:`, `${UNKNOWN_GROUP}:`, `${DAR_GROUP}:5`, 'text', `${NOT_WRITABLE}:`]) {
            assert.equal((await choose('dar', target)).status, 400, target);
            assert.equal((await refused('dar', target)).status, 400, target);
        }
        for (const company of ['event_genix', 'synthetic_new', 'constructor']) assert.equal((await refused(company, `${DAR_GROUP}:`)).status, 400, company);
        assert.equal(await stored('dar'), '');
        assert.deepEqual((await notify('dar')).chats, [PARK_GROUP], 'nothing is lost before a group is chosen');
    });

    await t.test('every standard notice goes there, those of the others stay', async () => {
        assert.ok(await messageId());
        const { chats, result } = await chatsOf(() => choose('dar', `${DAR_GROUP}:`));
        assert.equal(result.status, 200, result.message);
        assert.deepEqual(chats, [DAR_GROUP], 'a first message shows that the group works');
        for (const type of ['create', 'edit', 'status_change', 'delete']) {
            assert.deepEqual((await notify('dar', type)).chats, [DAR_GROUP], type);
            assert.equal(JSON.parse(sent[0].body).message_thread_id, undefined, 'the topic of Park is not used');
            assert.equal(await messageId(), null);
        }
        const standard = { company: 'dar', standardNotice: true };
        assert.deepEqual((await chatsOf(() => telegram.sendTelegramMessage(PARK_GROUP, 'Synthetic', standard))).chats, [DAR_GROUP]);
        assert.deepEqual((await chatsOf(() => telegram.sendTelegramMessage(PRIVATE_RECIPIENT, 'Synthetic', standard))).chats, [String(PRIVATE_RECIPIENT)], 'a personal chat stays');
        for (const company of ['event_genix', 'maysternya_doli', 'crm']) assert.deepEqual((await notify(company)).chats, [PARK_GROUP], company);
        await db.query("INSERT INTO settings (key, value) VALUES ('notification_digest_mode', '1hour')");
        assert.deepEqual((await notify('dar')).chats, [DAR_GROUP], 'not in the digest of Park');
        await db.query("DELETE FROM settings WHERE key = 'notification_digest_mode'");
    });

    await t.test('events: the own group instead of the group, the chat and the print queue of Park', async () => {
        const { processEventRules } = require('../../services/eventBus');
        await db.query("INSERT INTO print_templates (code, name, is_active) VALUES ('synthetic-group', 'Synthetic', true)");
        await db.query("INSERT INTO rule_definitions (code, name, trigger_event, actions) VALUES ('synthetic-own', 'Synthetic', 'synthetic.own', $1)",
            [JSON.stringify([{ type: 'send_telegram', template: 'Synthetic' }, { type: 'create_print_job', template_code: 'synthetic-group' }])]);
        const jobs = async () => (await db.query("SELECT count(*)::int AS total FROM print_jobs WHERE printed_by = 'rule_engine'")).rows[0].total;
        for (const [company, chat, added] of [['dar', DAR_GROUP, 0], ['crm', PARK_GROUP, 1]]) {
            const before = await jobs();
            const { chats } = await chatsOf(async () => {
                const { rows: [event] } = await db.query(`INSERT INTO event_queue (event_type, payload, idempotency_key)
                    VALUES ('synthetic.own', $1, $2) RETURNING *`, [JSON.stringify({ business_context: company }), `synthetic-own-${company}`]);
                await processEventRules(event);
            });
            assert.deepEqual(chats, [chat], company);
            assert.equal(await jobs(), before + added, company);
        }
        await db.query("DELETE FROM rule_definitions WHERE code = 'synthetic-own'");
    });

    await t.test('the group belongs to the company: Park and the others do not write there', async () => {
        for (const company of ['event_genix', 'crm']) {
            const { chats, result } = await chatsOf(() => telegram.sendTelegramMessage(DAR_GROUP, 'Synthetic', { company }));
            assert.deepEqual([chats, result.reason], [[], 'other_company'], company);
        }
        assert.deepEqual((await chatsOf(() => telegram.sendTelegramMessage(PARK_GROUP, 'Synthetic', { company: 'dar' }))).chats, []);
        assert.equal((await choose('crm', `${DAR_GROUP}:`)).status, 400);
        const route = await api(parkDirector, 'PUT', '/api/afisha/announcements/telegram-routes/digest', { target: `${DAR_GROUP}:` }, 'event_genix');
        assert.equal(route.status, 400);
    });

    await t.test('a topic, the list for the settings and the way back', async () => {
        assert.equal((await choose('crm', `${TOPIC_GROUP}:9`)).status, 200);
        assert.deepEqual((await notify('crm')).chats, [TOPIC_GROUP]);
        assert.equal(JSON.parse(sent[0].body).message_thread_id, 9);
        const groups = async (actor, scope) => (await api(actor, 'GET', '/api/afisha/announcements/recipients', undefined, scope)).data.companyGroups;
        assert.deepEqual((await groups(parkDirector, 'event_genix')).map(item => [item.company, item.target]),
            [['dar', `${DAR_GROUP}:`], ['maysternya_doli', null], ['crm', `${TOPIC_GROUP}:9`]]);
        assert.deepEqual(await groups(foreignDirector, 'dar'), []);
        for (const company of ['dar', 'crm']) {
            assert.equal((await choose(company, null)).status, 200);
            assert.deepEqual((await notify(company)).chats, [PARK_GROUP], company);
        }
    });

    await t.test('a new number of the group is taken over and the notice is not lost', async () => {
        const OLD = nextSyntheticGroup();
        const NEW = MOVED_COMPANY_GROUP;
        await db.query("INSERT INTO telegram_known_chats (chat_id, title, type) VALUES ($1, 'Synthetic moved', 'group')", [OLD]);
        assert.equal((await choose('dar', `${OLD}:`)).status, 200);
        moved.set(OLD, NEW);
        assert.deepEqual((await notify('dar')).chats, [OLD, NEW]);
        assert.equal(await stored('dar'), `${NEW}:`);
        assert.equal((await db.query('SELECT title FROM telegram_known_chats WHERE chat_id = $1', [NEW])).rows[0].title, 'Synthetic moved');
        assert.deepEqual((await notify('dar')).chats, [NEW], 'the next notice goes straight there');
        await db.query("UPDATE settings SET value = $1 WHERE key = 'telegram_directory_company_dar'", [`${OLD}:`]);
        const both = await chatsOf(() => Promise.all([1, 2].map(() => telegram.sendTelegramMessage(PARK_GROUP, 'Synthetic', { company: 'dar', standardNotice: true }))));
        assert.equal(both.chats.filter(chat => chat === NEW).length, 2);
        await db.query("UPDATE settings SET value = $1 WHERE key = 'telegram_directory_company_dar'", [`${OLD}:`]);
        const exact = await chatsOf(() => noticeReadsBeforeTheMove(db, 'telegram_directory_company_dar', `${OLD}:`));
        assert.deepEqual(exact.result.map(answer => answer?.ok), [true, true], JSON.stringify(exact.result));
        assert.deepEqual(['first', 'second'].map(text => sent.filter(item => item.chat === NEW && JSON.parse(item.body).text === text).length), [1, 1]);
        assert.deepEqual([...new Set(exact.chats)].sort(), [NEW, OLD].sort(), 'nothing goes to another group');
        const again = await choose('crm', `${OLD}:`);
        assert.equal(again.status, 400);
        assert.match(again.message, /змінив номер/);

        assert.equal((await choose('crm', `${TOPIC_GROUP}:9`)).status, 200);
        for (const taken of [PARK_GROUP, NEW]) {
            moved.set(TOPIC_GROUP, taken);
            assert.equal((await notify('crm')).chats.includes(taken), false, taken);
            assert.equal(await stored('crm'), `${TOPIC_GROUP}:9`);
        }
        moved.set(PARK_GROUP, REJECTED_MIGRATION_GROUP);
        assert.equal((await chatsOf(() => telegram.sendTelegramMessage(PARK_GROUP, 'Synthetic', { company: 'event_genix', retries: 1 }))).chats.includes(REJECTED_MIGRATION_GROUP), false);
        moved.clear();
        await choose('crm', null);
    });

    await t.test('the group of a company cannot become a group of Park in the settings', async () => {
        for (const key of ['telegram_chat_id', 'auto_report_chat_id', 'backup_chat_id']) {
            const { rows: [before] } = await db.query('SELECT value FROM settings WHERE key = $1', [key]);
            const answer = await api(parkDirector, 'POST', '/api/settings', { key, value: MOVED_COMPANY_GROUP }, 'event_genix');
            assert.equal(answer.status, 400, `${key} ${JSON.stringify(answer.data)}`);
            assert.match(answer.data.error, /іншої компанії/);
            assert.equal((await db.query('SELECT value FROM settings WHERE key = $1', [key])).rows[0]?.value, before?.value);
        }
        assert.equal((await api(parkDirector, 'POST', '/api/settings', { key: 'telegram_chat_id', value: PARK_GROUP }, 'event_genix')).status, 200);
    });

    await t.test('while the groups cannot be read, a notice of a company never reaches Park', async t => {
        const { pool } = require('../../db');
        const query = pool.query;
        const key = 'telegram_directory_company_dar';
        const { processEventRules } = require('../../services/eventBus');
        const { processRetryQueue, __retryQueueTestHooks: { reset: resetRetryQueue, getSnapshot: retryQueue } } = telegram;
        let failures = 0;
        const breakReading = (times = Infinity) => {
            failures = 0;
            pool.query = function (sql, values) {
                if (Array.isArray(values?.[0]) && values[0].includes(key) && failures < times) {
                    failures += 1;
                    return Promise.reject(Object.assign(new Error('synthetic failure'), { code: '57P01' }));
                }
                return query.call(this, sql, values);
            };
        };
        const repair = () => { pool.query = query; };
        const standard = { company: 'dar', standardNotice: true };
        const text = (chat, options) => chatsOf(() => telegram.sendTelegramMessage(chat, 'Synthetic', options));
        const DAR = MOVED_COMPANY_GROUP;
        await db.query('UPDATE settings SET value = $1 WHERE key = $2', [`${DAR}:`, key]);
        await db.query("INSERT INTO rule_definitions (code, name, trigger_event, actions) VALUES ('synthetic-down', 'Synthetic', 'synthetic.down', $1)",
            [JSON.stringify([{ type: 'send_telegram', template: 'Synthetic' }, { type: 'create_print_job', template_code: 'synthetic-group' }])]);
        const jobs = async () => (await db.query("SELECT count(*)::int AS total FROM print_jobs WHERE printed_by = 'rule_engine'")).rows[0].total;
        const { rows: [event] } = await db.query(`INSERT INTO event_queue (event_type, payload, idempotency_key)
            VALUES ('synthetic.down', '{"business_context":"dar"}', 'synthetic-down') RETURNING *`);
        const before = await jobs();
        const epoch = require('../../services/telegramWork').telegramQueueEpoch();
        assert.match(epoch, /^[0-9a-f-]{36}$/);
        const { rows: previous } = await db.query("SELECT id FROM telegram_booking_retries WHERE queue_company='dar'");
        const newRetries = async () => (await db.query(`SELECT id, queue_epoch, outcome, claimed_at, chat_id
            FROM telegram_booking_retries WHERE queue_company='dar' AND NOT (id = ANY($1::uuid[]))`,
        [previous.map(row => row.id)])).rows;
        let granted = false;
        t.after(async () => {
            resetRetryQueue();
            if (granted) {
                await db.query(`UPDATE telegram_queue_grants SET revoked_at=clock_timestamp()
                    WHERE company='dar' AND generation=$1 AND revoked_at IS NULL`, [epoch]);
            }
        });
        let held;
        resetRetryQueue();
        try {
            breakReading();
            assert.deepEqual((await notify('dar')).chats, []);
            const rows = await newRetries();
            assert.equal(rows.length, 1);
            [held] = rows;
            assert.deepEqual([held.queue_epoch, held.outcome, held.claimed_at, held.chat_id], [null, null, null, null]);
            assert.equal(retryQueue().length, 0);

            await db.query(`INSERT INTO telegram_queue_grants (company, generation, decision_ref, drained_at)
                VALUES ('dar', $1, 'synthetic company retry', clock_timestamp())`, [epoch]);
            granted = true;
            await settle();

            for (const type of ['create', 'edit', 'status_change', 'delete']) assert.deepEqual((await notify('dar', type)).chats, [], type);
            const waiting = retryQueue();
            assert.equal(waiting.length, 4);
            assert.ok(waiting.every(item => item.epoch === epoch && item.businessContext === 'dar'));
            const persisted = (await newRetries()).filter(row => row.id !== held.id);
            assert.deepEqual(new Set(persisted.map(row => row.id)), new Set(waiting.map(item => item.id)));
            assert.ok(persisted.every(row => row.queue_epoch === epoch && !row.outcome && !row.claimed_at));
            const refusedText = await text(PARK_GROUP, standard);
            assert.deepEqual([refusedText.chats, refusedText.result.ok, refusedText.result.retryable], [[], false, true]);
            const picture = await chatsOf(() => telegram.sendTelegramPhoto(PARK_GROUP, Buffer.from('synthetic'), 'Synthetic', { company: 'dar' }));
            assert.deepEqual([picture.chats, picture.result.ok], [[], false]);
            await db.query("INSERT INTO settings (key, value) VALUES ('notification_digest_mode', '1hour')");
            assert.deepEqual((await notify('dar')).chats, []);
            assert.equal((await db.query('SELECT count(*)::int AS total FROM notification_queue')).rows[0].total, 0, 'the digest of Park');
            await db.query("DELETE FROM settings WHERE key = 'notification_digest_mode'");
            assert.deepEqual((await chatsOf(() => processEventRules(event).catch(() => null))).chats, []);
            assert.equal(await jobs(), before, 'the print queue of Park');
            await assert.rejects(require('../../services/outgoingCompany').setCompanyGroup(pool, 'crm', `${DAR}:`), { statusCode: 503 });
            assert.deepEqual((await notify('event_genix')).chats, [PARK_GROUP]);
            assert.deepEqual((await text(SECOND_GROUP, { company: 'event_genix' })).chats, [SECOND_GROUP]);
            assert.deepEqual((await text(PRIVATE_RECIPIENT, standard)).chats, [String(PRIVATE_RECIPIENT)]);
            assert.ok(failures > 0);

            breakReading(1);
            assert.deepEqual((await text(PARK_GROUP, standard)).chats, [DAR], 'one failure is read again');
        } finally {
            repair();
        }
        const waiting = retryQueue().length;
        assert.ok(waiting >= 4);
        const later = await chatsOf(() => processRetryQueue({ now: Date.now() + 60 * 1000 }));
        assert.deepEqual([later.chats, later.result.succeeded], [Array(waiting).fill(DAR), waiting]);
        assert.equal(retryQueue().length, 0);
        const retained = await newRetries();
        assert.deepEqual(retained.find(row => row.id === held.id), held);
        assert.equal(retained.filter(row => row.queue_epoch === epoch && row.outcome === 'sent').length, waiting);
        assert.equal(await messageId(), null, 'the number of a message in another group is not stored');
        assert.deepEqual((await notify('dar')).chats, [DAR]);
        assert.deepEqual((await chatsOf(() => processEventRules(event))).chats, [DAR], 'the event runs again');
        assert.equal(await jobs(), before);
        await db.query("DELETE FROM rule_definitions WHERE code = 'synthetic-down'");
    });

    await t.test('a group that became a group of Park is not used for a company', async () => {
        await db.query("UPDATE settings SET value = $1 WHERE key = 'telegram_directory_company_dar'", [`${SECOND_GROUP}:`]);
        assert.deepEqual((await notify('dar')).chats, [PARK_GROUP]);
    });
});
