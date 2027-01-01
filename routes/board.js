/**
 * routes/board.js — Floating Command Panel API (v20.2.0)
 * KPI stats + quick notes CRUD
 */
const router = require('express').Router();
const { pool } = require('../db');
const { canUseAction } = require('../middleware/auth');
const { includesParkRecords } = require('../middleware/businessScopeGuard');
const { createLogger } = require('../utils/logger');
const { notRoundTestSql } = require('../services/locationRoundTestMode');
const { getKyivDate, getKyivDateStr } = require('../services/booking');
const { getVisibleBookingScope } = require('../services/bookingVisibility');
const { businessBookingSql } = require('../services/financeQaReadScope');
const {
    resolveBusinessScope,
    requireBusinessScope,
    pushBusinessScopeCondition
} = require('../services/businessContext');

const { noteTextSql, loadNoteChannelIds, isChannelNote, loadBoardNoteAudience, loadOwnNote, emitChannelNoteEvent } = require('../services/channelNotes');

const log = createLogger('Board');

// GET /api/board/stats — today's KPI for command panel
router.get('/stats', async (req, res) => {
    try {
        const businessScope = resolveBusinessScope(req);
        if (!requireBusinessScope(req, res, businessScope)) return;
        const today = getKyivDateStr();
        const yesterdayDate = getKyivDate();
        yesterdayDate.setDate(yesterdayDate.getDate() - 1);
        const yesterday = `${yesterdayDate.getFullYear()}-${String(yesterdayDate.getMonth() + 1).padStart(2, '0')}-${String(yesterdayDate.getDate()).padStart(2, '0')}`;
        const canViewRevenue = canUseAction(req.user, 'view_revenue');
        const bookingParams = [today];
        const bookingBusinessCondition = pushBusinessScopeCondition(bookingParams, businessScope, 'b');
        const bookingScope = getVisibleBookingScope(req.user, bookingParams, 'b');
        const revenueParams = [today];
        const revenueBusinessCondition = pushBusinessScopeCondition(revenueParams, businessScope, 'b');
        const revenueScope = getVisibleBookingScope(req.user, revenueParams, 'b');
        const staffParams = [today, yesterday];
        const staffBusinessCondition = pushBusinessScopeCondition(staffParams, businessScope, 'ss');
        const taskParams = [today];
        const taskBusinessCondition = pushBusinessScopeCondition(taskParams, businessScope, 't');

        const results = await Promise.allSettled([
            // 0: Bookings today
            pool.query(
                `SELECT COUNT(*)::int as total,
                    COUNT(*) FILTER (WHERE b.status = 'confirmed')::int as confirmed,
                    COUNT(*) FILTER (WHERE b.status = 'preliminary')::int as preliminary
                 FROM bookings b WHERE ${businessBookingSql('b')} AND b.date = $1 AND b.linked_to IS NULL AND b.status != 'cancelled'
                 AND ${bookingBusinessCondition}
                 ${bookingScope.sql}`, bookingParams
            ),
            // 1: Staff on shift today
            pool.query(
                `SELECT COUNT(DISTINCT ss.staff_id)::int as count
                 FROM staff_schedule ss
                 WHERE ss.date IN ($1::date, $2::date) AND ss.status IN ('working', 'remote')
                   AND ${staffBusinessCondition}
                   AND EXISTS (
                       SELECT 1
                       FROM hr_shifts hs
                       JOIN hr_shift_segments hss ON hss.hr_shift_id = hs.id
                       WHERE hs.staff_id = ss.staff_id
                         AND hs.shift_date = ss.date::date
                         AND (
                             (ss.date = $1::date
                              AND hss.planned_end > hss.planned_start
                              AND (CURRENT_TIMESTAMP AT TIME ZONE 'Europe/Kyiv')::time >= hss.planned_start
                              AND (CURRENT_TIMESTAMP AT TIME ZONE 'Europe/Kyiv')::time < hss.planned_end)
                             OR
                             (ss.date = $1::date
                              AND hss.planned_end <= hss.planned_start
                              AND (CURRENT_TIMESTAMP AT TIME ZONE 'Europe/Kyiv')::time >= hss.planned_start)
                             OR
                             (ss.date = $2::date
                              AND hss.planned_end <= hss.planned_start
                              AND (CURRENT_TIMESTAMP AT TIME ZONE 'Europe/Kyiv')::time < hss.planned_end)
                         )
                   )`, staffParams
            ),
            // 2: Tasks progress
            pool.query(
                `SELECT
                    COUNT(*) FILTER (WHERE t.status = 'done' AND t.completed_at::date = CURRENT_DATE)::int as done_today,
                    COUNT(*) FILTER (WHERE t.status != 'done')::int as remaining,
                    COUNT(*)::int as total
                 FROM tasks t
                 WHERE (t.date = $1 OR (t.deadline IS NOT NULL AND t.deadline::date = CURRENT_DATE) OR t.date IS NULL)
                   AND ${taskBusinessCondition} AND ${notRoundTestSql('t')}`, taskParams
            ),
            // 3: Revenue today (only with view_revenue capability)
            canViewRevenue ?
                pool.query(
                    `SELECT COALESCE(SUM(b.price), 0)::float8 as revenue FROM bookings b
                     WHERE ${businessBookingSql('b')} AND b.date = $1 AND b.linked_to IS NULL AND b.status != 'cancelled'
                     AND ${revenueBusinessCondition}
                     ${revenueScope.sql}`, revenueParams
                ) : Promise.resolve({ rows: [{ revenue: null }] })
        ]);

        const get = (idx) => results[idx].status === 'fulfilled' ? results[idx].value.rows[0] : {};

        const bk = get(0);
        const staff = get(1);
        const tasks = get(2);
        const rev = get(3);

        const payload = {
            bookings: bk.total || 0,
            confirmed: bk.confirmed || 0,
            preliminary: bk.preliminary || 0,
            staffOnShift: staff.count || 0,
            tasksDone: tasks.done_today || 0,
            tasksRemaining: tasks.remaining || 0,
            tasksTotal: tasks.total || 0,
            date: today,
            businessScope: {
                mode: businessScope.mode,
                activeContext: businessScope.activeContext,
                selectedContexts: businessScope.selectedContexts,
                readOnly: businessScope.readOnly
            }
        };
        if (canViewRevenue) payload.revenue = rev.revenue;
        res.json(payload);
    } catch (err) {
        log.error('Board stats error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// GET /api/board/notes — user's notes + shared notes; a channel note only for its channel's members
router.get('/notes', async (req, res) => {
    try {
        const board = await loadBoardNoteAudience(pool, req);
        const result = await pool.query(
            `SELECT qn.id, ${noteTextSql('qn')} AS text, qn.is_shared, qn.created_at, u.name as author
             FROM quick_notes qn LEFT JOIN users u ON qn.user_id = u.id
             WHERE CASE WHEN qn.is_shared = true AND qn.channel_id IS NOT NULL THEN qn.channel_id = ANY($2::integer[])
                   ELSE qn.user_id = $1 OR (qn.is_shared = true AND $3::boolean
                       AND (qn.user_id = ANY($4::integer[])) IS NOT TRUE) END
             ORDER BY qn.created_at DESC LIMIT 20`,
            [req.user.id, await loadNoteChannelIds(pool, req), board.open, board.foreignAuthors]
        );
        res.json(result.rows);
    } catch (err) {
        log.error('Get notes error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// POST /api/board/notes — create note
router.post('/notes', async (req, res) => {
    try {
        const { text, isShared } = req.body;
        if (!text || text.length > 200) {
            return res.status(400).json({ error: 'Текст замітки (макс. 200 символів)' });
        }

        // Shared notes only for manager+
        const SHARED_ROLES = ['creator', 'director', 'vice_director', 'senior_manager', 'manager'];
        const canShare = SHARED_ROLES.includes(req.user.role);
        const shared = canShare && includesParkRecords(req);

        const result = await pool.query(
            'INSERT INTO quick_notes (user_id, text, is_shared) VALUES ($1, $2, $3) RETURNING id, text, is_shared, created_at',
            [req.user.id, text.trim(), shared ? !!isShared : false]
        );
        res.json(result.rows[0]);
    } catch (err) {
        log.error('Create note error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// DELETE /api/board/notes/:id — delete own note
router.delete('/notes/:id', async (req, res) => {
    try {
        const { id } = req.params;
        const note = await pool.query('SELECT user_id, channel_id, is_shared FROM quick_notes WHERE id = $1', [parseInt(id)]);
        if (note.rows.length === 0) return res.status(404).json({ error: 'Замітку не знайдено' });
        // A note kept in a chat belongs to its author; the board's wider delete is for board notes.
        if (note.rows[0].channel_id && !await loadOwnNote(pool, req, id)) {
            return res.status(404).json({ error: 'Замітку не знайдено' });
        }

        // Another person's note must be one the board shows to this reader.
        if (note.rows[0].user_id !== req.user.id) {
            const board = await loadBoardNoteAudience(pool, req);
            if (!board.open || board.foreignAuthors.includes(Number(note.rows[0].user_id))) {
                return res.status(404).json({ error: 'Замітку не знайдено' });
            }
        }

        // Only note owner or creator/director can delete
        const ADMIN_ROLES = ['creator', 'director'];
        if (note.rows[0].user_id !== req.user.id && !ADMIN_ROLES.includes(req.user.role)) {
            return res.status(403).json({ error: 'Можна видаляти тільки свої замітки' });
        }

        await pool.query('DELETE FROM quick_notes WHERE id = $1', [parseInt(id)]);
        if (isChannelNote(note.rows[0])) emitChannelNoteEvent(note.rows[0].channel_id, parseInt(id), 'deleted');
        res.json({ success: true });
    } catch (err) {
        log.error('Delete note error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// PATCH /api/board/notes/:id — update note text
router.patch('/notes/:id', async (req, res) => {
    try {
        const { id } = req.params;
        const { text } = req.body;
        if (!text || text.length > 200) {
            return res.status(400).json({ error: 'Текст замітки (макс. 200 символів)' });
        }

        const note = await pool.query('SELECT user_id, channel_id, is_shared FROM quick_notes WHERE id = $1', [parseInt(id)]);
        if (note.rows.length === 0) return res.status(404).json({ error: 'Замітку не знайдено' });
        if (note.rows[0].channel_id && !await loadOwnNote(pool, req, id)) {
            return res.status(404).json({ error: 'Замітку не знайдено' });
        }
        if (note.rows[0].user_id !== req.user.id) {
            return res.status(403).json({ error: 'Можна редагувати тільки свої замітки' });
        }

        const result = await pool.query(
            'UPDATE quick_notes SET text = $1, full_text = NULL, updated_at = NOW() WHERE id = $2 RETURNING id, text, is_shared, created_at',
            [text.trim(), parseInt(id)]
        );
        if (isChannelNote(note.rows[0])) emitChannelNoteEvent(note.rows[0].channel_id, parseInt(id), 'updated');
        res.json(result.rows[0]);
    } catch (err) {
        log.error('Update note error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

module.exports = router;
