/**
 * routes/sales.js — Sales Techniques API (v20.5.0)
 * Call scripts, reviews, free slots, upsell suggestions, price-per-child
 */
const router = require('express').Router();
const { pool } = require('../db');
const { requireAction, authenticateToken } = require('../middleware/auth');
const { requireParkRecords } = require('../middleware/businessScopeGuard');
const { pushBusinessScopeCondition, resolveBusinessScope } = require('../services/businessContext');
const { getVisibleBookingScope } = require('../services/bookingVisibility');
const { createLogger } = require('../utils/logger');

const log = createLogger('Sales');
const requireSalesRevenue = requireAction('view_revenue');
const requireBookingEdit = requireAction('edit_booking');

// GET /api/sales/call-script — active call script
// v39.8: Security — require authentication
router.use(authenticateToken);
router.use(requireParkRecords());
router.get('/call-script', async (req, res) => {
    try {
        const result = await pool.query(
            'SELECT * FROM call_scripts WHERE is_active = true ORDER BY id LIMIT 1'
        );
        res.json({ script: result.rows[0] || null });
    } catch (err) {
        log.error('call-script error', err);
        res.status(500).json({ error: 'Помилка завантаження скрипту' });
    }
});

// GET /api/sales/upsells — upsell catalog
router.get('/upsells', async (req, res) => {
    try {
        const result = await pool.query(
            'SELECT * FROM upsell_catalog WHERE is_active = true ORDER BY sort_order'
        );
        res.json({ upsells: result.rows });
    } catch (err) {
        log.error('upsells error', err);
        res.status(500).json({ error: 'Помилка завантаження' });
    }
});

// POST /api/sales/booking-upsells — add upsells to a booking
router.post('/booking-upsells', requireBookingEdit, requireSalesRevenue, async (req, res) => {
    const { booking_id, upsells } = req.body;
    if (!booking_id || !Array.isArray(upsells)) {
        return res.status(400).json({ error: 'Потрібен booking_id та масив upsells' });
    }

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const bookingParams = [booking_id];
        const bookingScope = getVisibleBookingScope(req.user, bookingParams, 'b');
        const visibleBooking = await client.query(
            `SELECT b.id
             FROM bookings b
             WHERE b.id = $1 AND ${pushBusinessScopeCondition(bookingParams, resolveBusinessScope(req), 'b')}
               ${bookingScope.sql}
             LIMIT 1`,
            bookingParams
        );
        if (visibleBooking.rows.length === 0) {
            await client.query('ROLLBACK');
            return res.status(404).json({ error: 'Бронювання не знайдено' });
        }

        for (const u of upsells) {
            if (!u.name) continue;
            await client.query(
                'INSERT INTO booking_upsells (booking_id, upsell_name, price) VALUES ($1, $2, $3)',
                [booking_id, u.name, u.price || 0]
            );
        }

        await client.query('COMMIT');
        res.json({ success: true });
    } catch (err) {
        await client.query('ROLLBACK');
        log.error('booking-upsells error', err);
        res.status(500).json({ error: 'Помилка збереження' });
    } finally {
        client.release();
    }
});

// GET /api/sales/booking-upsells/:bookingId — get upsells for a booking
router.get('/booking-upsells/:bookingId', requireSalesRevenue, async (req, res) => {
    try {
        const params = [req.params.bookingId];
        const bookingScope = getVisibleBookingScope(req.user, params, 'b');
        const result = await pool.query(
            `SELECT bu.*
             FROM booking_upsells bu
             JOIN bookings b ON b.id = bu.booking_id
             WHERE bu.booking_id = $1 AND ${pushBusinessScopeCondition(params, resolveBusinessScope(req), 'b')}
               ${bookingScope.sql}
             ORDER BY bu.added_at`,
            params
        );
        res.json({ upsells: result.rows });
    } catch (err) {
        log.error('get booking-upsells error', err);
        res.status(500).json({ error: 'Помилка' });
    }
});

// GET /api/sales/program-reviews/:programName — recent bookings of a program.
// Booking notes and customer names are internal and never leave the server here (Т9-06).
router.get('/program-reviews/:programName', async (req, res) => {
    try {
        const limit = Math.min(Math.max(1, parseInt(req.query.limit, 10) || 3), 20);
        const programName = decodeURIComponent(req.params.programName);

        const params = [programName, limit];
        const result = await pool.query(
            `SELECT b.program_name, b.date, b.kids_count
             FROM bookings b
             WHERE b.program_name = $1
               AND b.status IN ('confirmed', 'completed')
               AND ${pushBusinessScopeCondition(params, resolveBusinessScope(req), 'b')}
             ORDER BY b.date DESC
             LIMIT $2`,
            params
        );

        res.json({
            reviews: result.rows.map(({ program_name, date, kids_count }) => ({ program_name, date, kids_count }))
        });
    } catch (err) {
        log.error('program-reviews error', err);
        res.status(500).json({ error: 'Помилка' });
    }
});

// GET /api/sales/free-slots — free weekend dates in a month
router.get('/free-slots', async (req, res) => {
    try {
        const now = new Date();
        const month = parseInt(req.query.month) || (now.getMonth() + 1);
        const year = parseInt(req.query.year) || now.getFullYear();

        // Find all Saturdays and Sundays in the month
        const weekends = [];
        const date = new Date(year, month - 1, 1);
        while (date.getMonth() === month - 1) {
            const day = date.getDay();
            if (day === 0 || day === 6) {
                const dateStr = `${year}-${String(month).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
                weekends.push(dateStr);
            }
            date.setDate(date.getDate() + 1);
        }

        // Check which weekends have bookings
        const params = [weekends];
        const bookedResult = await pool.query(
            `SELECT DISTINCT date FROM bookings
             WHERE date = ANY($1) AND status NOT IN ('cancelled', 'deleted')
               AND ${pushBusinessScopeCondition(params, resolveBusinessScope(req))}`,
            params
        );
        const bookedDates = new Set(bookedResult.rows.map(r => r.date));

        const freeDates = weekends.filter(d => !bookedDates.has(d));

        res.json({
            month, year,
            totalWeekends: weekends.length,
            freeWeekends: freeDates.length,
            freeDates,
            bookedDates: [...bookedDates]
        });
    } catch (err) {
        log.error('free-slots error', err);
        res.status(500).json({ error: 'Помилка' });
    }
});

// GET /api/sales/price-per-child — calculate price breakdown
router.get('/price-per-child', async (req, res) => {
    try {
        const price = parseInt(req.query.price) || 0;
        const kids = parseInt(req.query.kids) || 1;

        const perChild = Math.round(price / Math.max(1, kids));

        res.json({ price, kids, perChild });
    } catch (err) {
        res.status(500).json({ error: 'Помилка' });
    }
});

module.exports = router;
