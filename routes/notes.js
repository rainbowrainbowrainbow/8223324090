/**
 * routes/notes.js — User notes (sticky notes) API
 * v22.4.0
 */
const router = require('express').Router();
const { pool } = require('../db');
const { requireAction } = require('../middleware/auth');
const { includesParkRecords, requireParkRecords } = require('../middleware/businessScopeGuard');
const { createLogger } = require('../utils/logger');
const {
    NOTE_HEAD_MAX, noteTextSql, normalizeNoteText, canUseNoteChannel, loadNoteChannelIds,
    isChannelNote, loadBoardNoteAudience, loadOwnNote, shapeNote, emitChannelNoteEvent
} = require('../services/channelNotes');
const { positiveId } = require('../services/parkChatAccess');
const { assignableOwnerById, shiftOwnerFields } = require('../services/shiftTaskOwner');
const log = createLogger('Notes');
function getTaskEngine() { return require('../services/taskEngine'); }

const NOT_FOUND = { error: 'Не знайдено' };
const CHANNEL_DENIED = { error: 'Нотатки доступні лише учасникам цього чату.', code: 'note_channel_forbidden' };
const BOARD_DENIED = { error: 'Спільні нотатки доступні лише в ПАРК.', code: 'park_records_only' };
const CHANNEL_NOTES_LIMIT = 300;

function serverError(res, label, err) {
    log.error(label, err);
    res.status(500).json({ error: 'Internal server error' });
}

// GET /api/notes — own notes, board notes and notes of channels the reader can open.
// GET /api/notes?channelId=ID — the notes panel of one chat: its channel notes plus
// the private notes the reader keeps in that chat.
router.get('/', requireAction('notes.use'), async (req, res) => {
    try {
        const userId = req.user.id || req.user.userId;
        if (req.query.channelId !== undefined) {
            const channelId = positiveId(req.query.channelId);
            if (!channelId) return res.status(400).json({ error: 'Invalid channel ID' });
            if (!await canUseNoteChannel(pool, req, channelId)) return res.status(403).json(CHANNEL_DENIED);
            const result = await pool.query(
                `SELECT qn.*, ${noteTextSql('qn')} AS note_text, COALESCE(u.name, u.username) AS author_name
                 FROM quick_notes qn LEFT JOIN users u ON u.id = qn.user_id
                 WHERE qn.channel_id = $2 AND (qn.is_shared = true OR qn.user_id = $1)
                 ORDER BY qn.pinned DESC, qn.created_at DESC, qn.id DESC LIMIT ${CHANNEL_NOTES_LIMIT}`,
                [userId, channelId]
            );
            return res.json(result.rows.map(row => shapeNote(row, userId)));
        }
        const userRole = req.user.role || '';
        const board = await loadBoardNoteAudience(pool, req);
        const result = await pool.query(
            `SELECT qn.*, ${noteTextSql('qn')} AS note_text, COALESCE(u.name, u.username) AS author_name
             FROM quick_notes qn LEFT JOIN users u ON u.id = qn.user_id
             WHERE CASE WHEN qn.channel_id IS NULL
                     THEN qn.user_id = $1 OR ($4::boolean AND (qn.user_id = ANY($5::integer[])) IS NOT TRUE
                        AND (qn.is_shared = true
                            OR (qn.visible_to_depts IS NOT NULL AND $2 = ANY(qn.visible_to_depts))))
                   WHEN qn.is_shared = true THEN qn.channel_id = ANY($3::integer[])
                   ELSE qn.user_id = $1 END
             ORDER BY qn.pinned DESC, qn.updated_at DESC LIMIT 100`,
            [userId, userRole, await loadNoteChannelIds(pool, req), board.open, board.foreignAuthors]
        );
        res.json(result.rows.map(row => shapeNote(row, userId)));
    } catch (err) {
        serverError(res, 'Get notes error', err);
    }
});

// POST /api/notes
router.post('/', requireAction('notes.use'), async (req, res) => {
    const { title, content, is_shared, visible_to_depts, channel_id } = req.body;
    const note = normalizeNoteText(content || title || '');
    if (note.error) return res.status(400).json(note);
    try {
        const hasChannel = channel_id !== undefined && channel_id !== null && channel_id !== '';
        const channelId = hasChannel ? positiveId(channel_id) : null;
        if (hasChannel && !channelId) return res.status(400).json({ error: 'Invalid channel ID' });
        if (channelId && !await canUseNoteChannel(pool, req, channelId)) return res.status(403).json(CHANNEL_DENIED);
        if (!channelId && (is_shared || visible_to_depts?.length) && !includesParkRecords(req)) {
            return res.status(403).json(BOARD_DENIED);
        }
        const userId = req.user.id || req.user.userId;
        const result = await pool.query(
            `INSERT INTO quick_notes (user_id, text, full_text, is_shared, visible_to_depts, channel_id)
             VALUES ($1, left($2::text, ${NOTE_HEAD_MAX}),
                CASE WHEN char_length($2::text) > ${NOTE_HEAD_MAX} THEN $2::text END, $3, $4, $5) RETURNING *`,
            // A channel note has one audience, its channel; departments stay a board-note field.
            [userId, note.text, !!is_shared, channelId ? null : (visible_to_depts || null), channelId]
        );
        const row = result.rows[0];
        if (isChannelNote(row)) emitChannelNoteEvent(channelId, row.id, 'created');
        res.json(shapeNote({ ...row, note_text: note.text }, userId));
    } catch (err) {
        serverError(res, 'Create note error', err);
    }
});

// PUT /api/notes/:id — the author changes text, title, color or the private/channel audience
router.put('/:id', requireAction('notes.use'), async (req, res) => {
    const { title, content, color, is_shared } = req.body;
    const note = content === undefined || content === null ? { text: null } : normalizeNoteText(content);
    if (note.error) return res.status(400).json(note);
    if (title && String(title).length > 200) return res.status(400).json({ error: 'Назва нотатки: максимум 200 символів.' });
    if (color && String(color).length > 20) return res.status(400).json({ error: 'Invalid color' });
    try {
        const current = await loadOwnNote(pool, req, req.params.id);
        if (!current) return res.status(404).json(NOT_FOUND);
        // The audience of a board note is not decided here.
        const shared = typeof is_shared === 'boolean' && current.channel_id ? is_shared : null;
        if (shared === true && !await canUseNoteChannel(pool, req, current.channel_id)) {
            return res.status(403).json(CHANNEL_DENIED);
        }
        const result = await pool.query(
            `UPDATE quick_notes SET title = COALESCE($1, title), color = COALESCE($2, color),
                text = CASE WHEN $3::text IS NULL THEN text ELSE left($3::text, ${NOTE_HEAD_MAX}) END,
                full_text = CASE WHEN $3::text IS NULL THEN full_text
                    WHEN char_length($3::text) > ${NOTE_HEAD_MAX} THEN $3::text END,
                is_shared = COALESCE($4::boolean, is_shared), updated_at = NOW()
             WHERE id = $5 AND user_id = $6 RETURNING *, ${noteTextSql('quick_notes')} AS note_text`,
            [title ?? null, color ?? null, note.text, shared, current.id, req.user.id]
        );
        const row = result.rows[0];
        if (!row) return res.status(404).json(NOT_FOUND);
        if (isChannelNote(row)) emitChannelNoteEvent(row.channel_id, row.id, isChannelNote(current) ? 'updated' : 'created');
        else if (isChannelNote(current)) emitChannelNoteEvent(current.channel_id, current.id, 'deleted');
        res.json({ success: true, note: shapeNote(row, req.user.id) });
    } catch (err) {
        serverError(res, 'Update note error', err);
    }
});

// DELETE /api/notes/:id
router.delete('/:id', requireAction('notes.use'), async (req, res) => {
    try {
        const current = await loadOwnNote(pool, req, req.params.id);
        if (!current) return res.status(404).json(NOT_FOUND);
        const result = await pool.query(
            'DELETE FROM quick_notes WHERE id = $1 AND user_id = $2 RETURNING id, channel_id, is_shared',
            [current.id, req.user.id]
        );
        const row = result.rows[0];
        if (!row) return res.status(404).json(NOT_FOUND);
        if (isChannelNote(row)) emitChannelNoteEvent(row.channel_id, row.id, 'deleted');
        res.json({ success: true });
    } catch (err) {
        serverError(res, 'Delete note error', err);
    }
});

// PUT /api/notes/:id/pin
router.put('/:id/pin', requireAction('notes.use'), async (req, res) => {
    try {
        const current = await loadOwnNote(pool, req, req.params.id);
        if (!current) return res.status(404).json(NOT_FOUND);
        const result = await pool.query(
            'UPDATE quick_notes SET pinned = NOT COALESCE(pinned, false), updated_at = NOW() WHERE id = $1 AND user_id = $2 RETURNING *',
            [current.id, req.user.id]
        );
        const row = result.rows[0];
        if (!row) return res.status(404).json(NOT_FOUND);
        if (isChannelNote(row)) emitChannelNoteEvent(row.channel_id, row.id, 'updated');
        res.json({ success: true, pinned: row.pinned });
    } catch (err) {
        serverError(res, 'Pin note error', err);
    }
});

// ============================================================
// MEETING NOTES WITH AUTO-TASKS (v25.4.0)
// ============================================================

// POST /api/notes/meeting — create meeting note
router.use(['/meeting', '/meetings'], requireParkRecords());

router.post('/meeting', requireAction('notes.use'), async (req, res) => {
    try {
        const { title, summary, content, meetingDate, durationMinutes, participants, channelId, actionItems } = req.body;
        if (!title || !meetingDate) {
            return res.status(400).json({ error: 'title та meetingDate обов\'язкові' });
        }
        const userId = req.user.id || req.user.userId;

        const meetingResult = await pool.query(
            `INSERT INTO meeting_notes (title, summary, content, meeting_date, duration_minutes, participants, created_by, channel_id)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
            [title, summary || null, content || null, meetingDate, durationMinutes || null,
             participants || '{}', userId, channelId || null]
        );
        const meeting = meetingResult.rows[0];

        // Create action items if provided
        // v38.4.0: Batch INSERT instead of N+1 loop
        let items = [];
        if (Array.isArray(actionItems) && actionItems.length > 0) {
            const values = actionItems.map((_, i) => `($${i*4+1}, $${i*4+2}, $${i*4+3}, $${i*4+4})`).join(',');
            const params = actionItems.flatMap(item => [meeting.id, item.description, item.assignedTo || null, item.dueDate || null]);
            const itemResult = await pool.query(
                `INSERT INTO meeting_action_items (meeting_id, description, assigned_to, due_date) VALUES ${values} RETURNING *`,
                params
            );
            items = itemResult.rows;
        }

        res.json({ success: true, meeting, actionItems: items });
    } catch (err) {
        log.error('Create meeting note error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// GET /api/notes/meetings — list meetings
router.get('/meetings', requireAction('notes.use'), async (req, res) => {
    try {
        const result = await pool.query(`
            SELECT m.*, u.name AS created_by_name,
                   (SELECT COUNT(*) FROM meeting_action_items WHERE meeting_id = m.id) AS action_items_count,
                   (SELECT COUNT(*) FROM meeting_action_items WHERE meeting_id = m.id AND status = 'done') AS completed_items_count
            FROM meeting_notes m
            LEFT JOIN users u ON u.id = m.created_by
            ORDER BY m.meeting_date DESC
            LIMIT 50
        `);
        res.json({ success: true, meetings: result.rows });
    } catch (err) {
        log.error('Get meetings error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// GET /api/notes/meeting/:id — meeting details with action items
router.get('/meeting/:id', requireAction('notes.use'), async (req, res) => {
    try {
        const meeting = await pool.query('SELECT * FROM meeting_notes WHERE id = $1', [req.params.id]);
        if (meeting.rows.length === 0) return res.status(404).json({ error: 'Зустріч не знайдено' });

        const items = await pool.query(
            `SELECT ai.*, u.name AS assigned_name
             FROM meeting_action_items ai
             LEFT JOIN users u ON u.id = ai.assigned_to
             WHERE ai.meeting_id = $1 ORDER BY ai.id`,
            [req.params.id]
        );
        res.json({ meeting: meeting.rows[0], actionItems: items.rows });
    } catch (err) {
        log.error('Get meeting error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// POST /api/notes/meeting/:id/create-tasks — create tasks from action items
router.post('/meeting/:id/create-tasks', requireAction('notes.use'), async (req, res) => {
    let client;
    const afterCommit = [];
    try {
        client = await pool.connect();
        await client.query('BEGIN');
        const items = await client.query(`SELECT a.*, to_char(a.due_date, 'YYYY-MM-DD') AS due_day FROM meeting_action_items a
            WHERE a.meeting_id=$1 AND a.task_id IS NULL ORDER BY a.id FOR UPDATE OF a`, [req.params.id]);
        const claims = await client.query(`SELECT source_id,state FROM staff_substitutions WHERE business_context='event_genix'
            AND source_type='meeting_action' AND source_id=ANY($1::text[]) AND state<>'cancelled'`,
        [items.rows.map(item => String(item.id))]);
        if (claims.rows.some(claim => claim.state === 'active')) {
            throw Object.assign(new Error('Доручення має погоджену підміну.'), { statusCode:409 });
        }
        const completedActions = new Set(claims.rows.map(claim => claim.source_id));
        const meeting = await client.query('SELECT title FROM meeting_notes WHERE id = $1', [req.params.id]);
        const meetingTitle = meeting.rows[0]?.title || 'Зустріч';
        const authorId = req.user.id || req.user.userId || null;
        let created = 0;

        for (const item of items.rows) {
            if (completedActions.has(String(item.id))) continue;
            // The assignee owns the task; the author keeps it only when that account cannot take tasks.
            const assignee = await assignableOwnerById(client, { userId: item.assigned_to });
            const taskResult = await getTaskEngine().createTask({
                title: `[${meetingTitle}] ${item.description}`,
                description: [
                    `Задача зі зустрічі: ${meetingTitle}`,
                    item.assigned_to && !assignee
                        ? 'Призначена людина не має активного облікового запису, тому задача лишилась в автора.' : null
                ].filter(Boolean).join('\n'),
                ...(assignee ? shiftOwnerFields(assignee) : { owner_user_id: authorId }),
                created_by_user_id: authorId,
                date: item.due_day || undefined,
                category: 'operational',
                source_type: 'meeting_action',
                source_id: String(item.id),
                created_by: req.user.username || req.user.name || 'meeting_notes',
                duplicateMode: 'skip'
            }, { pool:client, afterCommit });
            await client.query(
                'UPDATE meeting_action_items SET task_id = $1, status = $2 WHERE id = $3',
                [taskResult.id, taskResult.duplicateSkipped ? 'linked_existing' : 'created', item.id]
            );
            created++;
        }

        await client.query('COMMIT');
        for (const notify of afterCommit) queueMicrotask(notify);
        res.json({ success: true, created });
    } catch (err) {
        if (client) await client.query('ROLLBACK').catch(() => {});
        if (err.statusCode === 409 || err.constraint === 'staff_substitution_meeting_active_guard') {
            return res.status(409).json({ error:'Доручення має погоджену підміну.', code:'SUBSTITUTION_SOURCE_FROZEN' });
        }
        log.error('Create tasks from meeting error', err);
        res.status(500).json({ error: 'Internal server error' });
    } finally { client?.release(); }
});

module.exports = router;
