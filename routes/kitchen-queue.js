'use strict';

const express = require('express');
const { pool } = require('../db');
const { validateDate, validateId } = require('../services/booking');
const { canAccessBusinessContext, businessScopeModeFromRequest } = require('../services/businessContext');
const { timelineContextFromRequest } = require('../services/timelineContext');
const { resolveCapability } = require('../services/accountAccessPolicy');
const { canEditBooking } = require('../services/bookingVisibility');
const { insertHistory } = require('../services/historyLog');
const { createLogger } = require('../utils/logger');
const { canMarkReady, loadReadyMarks, moveReadyMark, servingKey, setServingReady } = require('../services/chatCards/kitchenReady');
const { CONTEXT, TIME_PATTERN, canRescheduleKitchenServing,
    projectKitchenQueue, rescheduleKitchenServing } = require('../services/kitchenQueue');

const router = express.Router();
const log = createLogger('KitchenQueue');
const ACTIVE_PARK_BOOKING = `COALESCE(business_context, 'event_genix') = $1
    AND LOWER(COALESCE(NULLIF(BTRIM(status), ''), 'confirmed')) = 'confirmed'`;
const VERSION = "to_char(updated_at, 'YYYY-MM-DD HH24:MI:SS.US')";

router.use((req, res, next) => {
    if (businessScopeModeFromRequest(req) !== 'single' || timelineContextFromRequest(req) !== CONTEXT
        || !canAccessBusinessContext(req.user, CONTEXT)
        || !resolveCapability(req.user, '/kitchen-queue', { type: 'page' }).allowed) {
        return res.status(403).json({ error: 'Черга видачі недоступна для цього акаунта.' });
    }
    res.set('Cache-Control', 'no-store');
    next();
});

router.get('/', async (req, res) => {
    const { date } = req.query;
    if (typeof date !== 'string' || !validateDate(date)) return res.status(400).json({ error: 'Оберіть дату видачі.' });
    try {
        const values = [CONTEXT, date];
        const pilotScope = req.frontlinePilot ? ' AND id=ANY($3::text[])' : '';
        if (req.frontlinePilot) values.push(req.frontlinePilot.bookings);
        const { rows } = await pool.query(`SELECT id, room, extra_data, ${VERSION} AS version
            FROM bookings WHERE ${ACTIVE_PARK_BOOKING} AND date = $2 AND extra_data IS NOT NULL${pilotScope}`, values);
        const canEdit = canRescheduleKitchenServing(req.user)
            && resolveCapability(req.user, 'edit_booking', { type: 'action' }).allowed;
        // Kitchen users need serving information, not booking identifiers or versions.
        const projected = projectKitchenQueue(rows);
        const marks = projected.length ? await loadReadyMarks(pool, rows.map(row => row.id)) : new Map();
        const servings = projected.map(({ bookingId, version, ...serving }) => {
            const key = servingKey(bookingId, serving.time);
            const shown = { ...serving, key, readyAt: marks.get(key) || null };
            return canEdit ? { ...shown, bookingId, version } : shown;
        });
        return res.json({ date, canEdit, canMarkReady: canMarkReady(req.user), servings });
    } catch (error) {
        log.error('Queue read failed', error);
        return res.status(500).json({ error: 'Не вдалося завантажити чергу.' });
    }
});

// «Готово»: the same state as in the chat. The kitchen names a serving by its key, not by the booking.
router.put('/ready', async (req, res) => {
    const { date, key, ready } = req.body || {};
    if (typeof date !== 'string' || !validateDate(date) || typeof key !== 'string') return res.status(400).json({ error: 'Видачу не знайдено. Оновіть чергу.' });
    try {
        const { rows } = await pool.query(`SELECT * FROM bookings WHERE ${ACTIVE_PARK_BOOKING} AND date = $2 AND extra_data IS NOT NULL`, [CONTEXT, date]);
        const bookings = req.frontlinePilot ? rows.filter(row => req.frontlinePilot.bookings.includes(row.id)) : rows;
        const result = await setServingReady(pool, { user: req.user, bookings, key, ready });
        return res.status(result.status).json(result.error ? { error: result.error } : { ready: result.ready });
    } catch (error) {
        log.error('Ready mark failed', error);
        return res.status(500).json({ error: 'Не вдалося зберегти. Спробуйте ще раз.' });
    }
});

router.patch('/:bookingId', async (req, res) => {
    if (!canRescheduleKitchenServing(req.user)
        || !resolveCapability(req.user, 'edit_booking', { type: 'action' }).allowed) {
        return res.status(403).json({ error: 'Час видачі може змінити лише менеджер.' });
    }
    const { bookingId } = req.params;
    const { from, to, version } = req.body || {};
    if (!validateId(bookingId) || typeof from !== 'string' || typeof to !== 'string'
        || !TIME_PATTERN.test(from) || !TIME_PATTERN.test(to) || from === to
        || typeof version !== 'string' || !version || version.length > 40) {
        return res.status(400).json({ error: 'Вкажіть новий час видачі.' });
    }
    let client;
    try {
        client = await pool.connect();
        await client.query('BEGIN');
        const { rows: [row] } = await client.query(
            `SELECT *, ${VERSION} AS version FROM bookings WHERE ${ACTIVE_PARK_BOOKING} AND id = $2 FOR UPDATE`,
            [CONTEXT, bookingId]
        );
        if (!row || !canEditBooking(req.user, row)) {
            await client.query('ROLLBACK');
            return res.status(404).json({ error: 'Видачу не знайдено.' });
        }
        const next = row.version === version ? rescheduleKitchenServing(row.extra_data, from, to) : null;
        if (!next) {
            await client.query('ROLLBACK');
            return res.status(409).json({ error: 'Видача вже змінилась. Оновіть чергу.' });
        }
        await client.query('UPDATE bookings SET extra_data = $1, updated_at = clock_timestamp() WHERE id = $2',
            [JSON.stringify(next), bookingId]);
        await moveReadyMark(client, bookingId, from, to);
        await insertHistory(client, {
            businessContext: CONTEXT, action: 'kitchen_serving_rescheduled', username: req.user.username,
            data: { bookingId, from, to }
        });
        await client.query('COMMIT');
        return res.json({ success: true });
    } catch (error) {
        await client?.query('ROLLBACK').catch(() => {});
        log.error('Reschedule failed', error);
        return res.status(500).json({ error: 'Не вдалося змінити час видачі.' });
    } finally {
        client?.release();
    }
});

module.exports = router;
