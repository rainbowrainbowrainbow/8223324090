/**
 * routes/birthday-calls.js: call queue before a child's birthday.
 * Mounted inside routes/customers.js after the sign-in and "Клієнти" page checks.
 */
const router = require('express').Router();
const { pool } = require('../db');
const { requireAction, canUseAction } = require('../middleware/auth');
const { createLogger } = require('../utils/logger');
const { logAdminAction } = require('../services/adminAudit');
const { businessContextFromRequest, requireBusinessContext, resolveBusinessScope, requireBusinessScope,
    requireWritableBusinessScope } = require('../services/businessContext');
const { listCustomerChildren, replaceCustomerChildren, assertNoNewFutureBirthday, validateChildBirthday,
    CustomerChildrenError } = require('../services/customerChildren');
const { syncBirthdayTagsForCustomer } = require('../services/customerBirthdayTags');
const { BookingChildrenError, normalizeBookingChildren, answerBookingChildren,
    loadBookingChildrenQuestion } = require('../services/bookingChildren');
const calls = require('../services/birthdayCalls');

const log = createLogger('BirthdayCalls');
const MANAGE_ACTION = 'settings.advanced.manage';

function handler(work, { write = false } = {}) {
    return async (req, res) => {
        const scope = resolveBusinessScope(req);
        if (!requireBusinessScope(req, res, scope)) return;
        if (write && !requireWritableBusinessScope(req, res, scope)) return;
        const businessContext = businessContextFromRequest(req);
        if (!requireBusinessContext(req, res, businessContext)) return;
        if (scope.mode !== 'single' || businessContext !== calls.BIRTHDAY_CALLS_CONTEXT) {
            return res.status(404).json({ error: 'Дзвінки до дня народження працюють лише в Парку.', code: 'BIRTHDAY_CALLS_UNAVAILABLE' });
        }
        try {
            const settings = await calls.loadBirthdayCallSettings(pool);
            await work({ req, res, businessContext, settings });
        } catch (error) {
            if (error instanceof calls.BirthdayCallError || error instanceof BookingChildrenError || error instanceof CustomerChildrenError) {
                return res.status(error.status || 400).json({ error: error.message, code: error.code });
            }
            log.error('Birthday calls request failed', error);
            res.status(500).json({ error: 'Не вдалося виконати. Спробуйте ще раз.' });
        }
    };
}

async function transaction(work) {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const result = await work(client);
        await client.query('COMMIT');
        return result;
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
    }
}

function requireEnabled(settings) {
    if (!settings.enabled) throw new calls.BirthdayCallError('Дзвінки ще не ввімкнено.', 409, 'BIRTHDAY_CALLS_DISABLED');
}

function positiveId(value, message) {
    const id = Number(value);
    if (!Number.isSafeInteger(id) || id <= 0 || id > 2147483647) throw new calls.BirthdayCallError(message);
    return id;
}

const actorOf = req => ({ id: req.user?.id || null, name: req.user?.name || req.user?.username || null });

async function queuePayload(req, businessContext, settings) {
    const canManage = canUseAction(req.user, MANAGE_ACTION);
    const base = { enabled: settings.enabled, leadDays: settings.leadDays, leadDaysRange: calls.LEAD_DAYS_RANGE, canManage };
    if (settings.enabled) return { ...base, ...await calls.getBirthdayCallQueue(pool, { businessContext, leadDays: settings.leadDays }) };
    return canManage ? { ...base, preview: await calls.previewBirthdayCalls(pool, { businessContext, leadDays: settings.leadDays }) } : base;
}

// Is there anything to show: decides whether the "Дзвінки" tab exists for this person.
router.get('/state', handler(async ({ req, res, settings }) => {
    res.json({ enabled: settings.enabled, canManage: canUseAction(req.user, MANAGE_ACTION) });
}));

router.get('/', handler(async ({ req, res, businessContext, settings }) => {
    res.json(await queuePayload(req, businessContext, settings));
}));

router.get('/results', handler(async ({ req, res, businessContext }) => {
    res.json(await calls.getBirthdayCallResults(pool, { businessContext, from: String(req.query.from || ''), to: String(req.query.to || '') }));
}));

// How many families a chosen number of days brings, before it is saved.
router.get('/preview', requireAction(MANAGE_ACTION), handler(async ({ req, res, businessContext, settings }) => {
    const days = Number(req.query.leadDays);
    const leadDays = Number.isInteger(days) && days >= calls.LEAD_DAYS_RANGE.min && days <= calls.LEAD_DAYS_RANGE.max ? days : settings.leadDays;
    res.json({ leadDays, ...await calls.previewBirthdayCalls(pool, { businessContext, leadDays }) });
}));

router.put('/settings', requireAction(MANAGE_ACTION), handler(async ({ req, res, businessContext, settings }) => {
    const saved = await calls.saveBirthdayCallSettings(pool, { enabled: req.body?.enabled, leadDays: Number(req.body?.leadDays) });
    await logAdminAction('birthday_calls_settings', 'settings', {
        username: req.user?.username, target: 'birthday_calls', details: { before: settings, after: saved }, ip: req.ip, requestId: req.requestId
    });
    if (saved.enabled) await calls.recordQueueEntries(pool, { businessContext, leadDays: saved.leadDays });
    res.json(await queuePayload(req, businessContext, saved));
}, { write: true }));

router.post('/answers', handler(async ({ req, res, businessContext, settings }) => {
    requireEnabled(settings);
    const customerId = positiveId(req.body?.customerId, 'Клієнта не знайдено.');
    await transaction(client => calls.recordBirthdayCall(client, {
        businessContext, leadDays: settings.leadDays, customerId, answers: req.body?.answers,
        neverCall: req.body?.neverCall === true, actor: actorOf(req)
    }));
    res.json(await queuePayload(req, businessContext, settings));
}, { write: true }));

// "Дозволити дзвінки": the family changed its mind.
router.post('/allow', handler(async ({ req, res, businessContext, settings }) => {
    const customerId = positiveId(req.body?.customerId, 'Клієнта не знайдено.');
    await calls.allowBirthdayCalls(pool, { businessContext, customerId });
    res.json(await queuePayload(req, businessContext, settings));
}, { write: true }));

// "Чиє свято?" in the booking form. Silent while the calls are off.
router.get('/party', handler(async ({ req, res, businessContext, settings }) => {
    if (!settings.enabled) return res.json({ enabled: false });
    const customerId = positiveId(req.query.customerId, 'Клієнта не знайдено.');
    const question = await loadBookingChildrenQuestion(pool, { customerId, bookingId: String(req.query.bookingId || '') || null, businessContext });
    res.json({ enabled: true, ...question });
}));

// The answer, from the booking form or from the queue. The booking itself is not changed.
router.put('/party', handler(async ({ req, res, businessContext, settings }) => {
    requireEnabled(settings);
    const choice = normalizeBookingChildren(req.body?.partyFor);
    if (!choice) throw new calls.BirthdayCallError('Вкажіть, чиє це свято.');
    await transaction(client => answerBookingChildren(client, {
        bookingId: req.body?.bookingId, businessContext, choice, userId: req.user?.id || null
    }));
    res.json(req.body?.queue === true ? await queuePayload(req, businessContext, settings) : { success: true });
}, { write: true }));

// A missing birthday, typed right under the queue. It is a card edit of one child.
router.post('/birthday', handler(async ({ req, res, businessContext, settings }) => {
    requireEnabled(settings);
    const customerId = positiveId(req.body?.customerId, 'Клієнта не знайдено.');
    const childId = positiveId(req.body?.childId, 'Дитину не знайдено.');
    const birthday = validateChildBirthday(req.body?.birthday, 'birthday');
    if (!birthday) throw new calls.BirthdayCallError('Вкажіть дату народження.');
    await assertNoNewFutureBirthday([{ birthday }]);
    await transaction(async client => {
        const { rows: [customer] } = await client.query(
            `SELECT id FROM customers WHERE id = $1 AND COALESCE(business_context, 'event_genix') = $2 AND archived_at IS NULL FOR NO KEY UPDATE`,
            [customerId, businessContext]
        );
        const children = customer ? (await listCustomerChildren(customerId, businessContext, { client })).filter(child => !child.superseded) : [];
        const child = children.find(item => Number(item.id) === childId);
        if (!child) throw new calls.BirthdayCallError('Дитину не знайдено.', 404, 'CHILD_NOT_FOUND');
        if (child.birthday) throw new calls.BirthdayCallError('Дату вже вказано. Оновіть сторінку.', 409, 'BIRTHDAY_CALL_CHANGED');
        await replaceCustomerChildren(customerId, children.map(item => (item === child ? { ...item, birthday } : item)), businessContext, {
            sourceKind: 'customer_api', source: 'birthday_calls.birthday', copyRule: 'explicit_children_payload', replaceAllForCustomer: true
        }, { client });
    });
    // The date is saved; birthday tags also have their own daily sync.
    await syncBirthdayTagsForCustomer(pool, customerId, { userId: req.user?.id || null })
        .catch(error => log.warn(`Birthday tags were not refreshed: ${error.message}`));
    res.json(await queuePayload(req, businessContext, settings));
}, { write: true }));

module.exports = router;
